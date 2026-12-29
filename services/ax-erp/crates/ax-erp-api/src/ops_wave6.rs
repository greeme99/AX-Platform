// Ops Wave 6: Bulk Outbox DLQ Retry/Discard & Cost Anomaly ACK

use axum::{
    extract::{Extension, Path, State},
    routing::post,
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::{auth::Actor, AppError};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/outbox-dlq/bulk-retry", post(bulk_retry_dlq))
        .route("/system/outbox-dlq/bulk-discard", post(bulk_discard_dlq))
        .route(
            "/finance/cost-anomalies/:id/ack",
            post(ack_cost_anomaly).delete(unack_cost_anomaly),
        )
}

#[derive(Debug, Deserialize)]
struct BulkIdsInput {
    ids: Vec<Uuid>,
}

async fn bulk_retry_dlq(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<BulkIdsInput>,
) -> Result<Json<Value>, AppError> {
    if input.ids.is_empty() {
        return Err(AppError::bad_request("재발행할 DLQ 이벤트 ID를 선택하세요"));
    }
    let res = sqlx::query(
        "UPDATE erp.outbox SET archived_at = NULL, attempts = 0 WHERE id = ANY($1) AND archived_at IS NOT NULL",
    )
    .bind(&input.ids)
    .execute(&state.pool)
    .await?;
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        "AX",
        "P01",
        "outbox",
        &format!("BULK_{}", input.ids.len()),
        "DLQ_BULK_RETRY",
        None,
        Some(json!({ "requested": input.ids.len(), "affected": res.rows_affected() })),
        actor_sub,
    )
    .await;
    Ok(Json(json!({
        "requested": input.ids.len(),
        "requeued": res.rows_affected(),
    })))
}

async fn bulk_discard_dlq(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<BulkIdsInput>,
) -> Result<Json<Value>, AppError> {
    if input.ids.is_empty() {
        return Err(AppError::bad_request("폐기할 DLQ 이벤트 ID를 선택하세요"));
    }
    let res = sqlx::query("DELETE FROM erp.outbox WHERE id = ANY($1) AND archived_at IS NOT NULL")
        .bind(&input.ids)
        .execute(&state.pool)
        .await?;
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        "AX",
        "P01",
        "outbox",
        &format!("BULK_{}", input.ids.len()),
        "DLQ_BULK_DISCARD",
        None,
        Some(json!({ "requested": input.ids.len(), "affected": res.rows_affected() })),
        actor_sub,
    )
    .await;
    Ok(Json(json!({
        "requested": input.ids.len(),
        "discarded": res.rows_affected(),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AckInput {
    company_code: Option<String>,
    ack_note: Option<String>,
}

async fn ack_cost_anomaly(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<AckInput>,
) -> Result<Json<Value>, AppError> {
    let cc = input
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");
    let note = input
        .ack_note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());

    let (acked_at,): (DateTime<Utc>,) = sqlx::query_as(
        r#"
        INSERT INTO erp.cost_anomaly_acks (variance_id, company_code, ack_note, acked_by, acked_at)
        VALUES ($1, $2, $3, $4, now())
        ON CONFLICT (variance_id)
        DO UPDATE SET ack_note = EXCLUDED.ack_note,
                      acked_by = EXCLUDED.acked_by,
                      acked_at = now()
        RETURNING acked_at
        "#,
    )
    .bind(id)
    .bind(cc)
    .bind(note)
    .bind(actor_sub)
    .fetch_one(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        cc,
        "P01",
        "cost_anomaly_acks",
        &id.to_string(),
        "COST_ANOMALY_ACK",
        None,
        Some(json!({ "ackNote": note })),
        actor_sub,
    )
    .await;

    Ok(Json(json!({
        "varianceId": id,
        "companyCode": cc,
        "ackNote": note,
        "ackedBy": actor_sub,
        "ackedAt": acked_at,
    })))
}

async fn unack_cost_anomaly(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
) -> Result<Json<Value>, AppError> {
    let res = sqlx::query("DELETE FROM erp.cost_anomaly_acks WHERE variance_id = $1")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("ACK 이력을 찾을 수 없습니다"));
    }
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        "AX",
        "P01",
        "cost_anomaly_acks",
        &id.to_string(),
        "COST_ANOMALY_UNACK",
        None,
        None,
        actor_sub,
    )
    .await;
    Ok(Json(json!({ "varianceId": id, "status": "UNACKED" })))
}
