// Ops Wave 1: Individual Outbox DLQ Console (list/retry/discard) & Monthly KPI Snapshots (MoM)

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/outbox-dlq", get(list_dlq))
        .route("/system/outbox-dlq/:id/retry", post(retry_single_dlq))
        .route(
            "/system/outbox-dlq/:id",
            get(get_dlq_detail).delete(discard_single_dlq),
        )
        .route("/finance/kpi-snapshots", get(list_kpi_snapshots).post(capture_kpi_snapshot))
}

async fn list_dlq(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(Uuid, String, String, i32, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, type, source, attempts, archived_at
        FROM erp.outbox
        WHERE archived_at IS NOT NULL
        ORDER BY archived_at DESC
        LIMIT 50
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "type": r.1, "source": r.2, "attempts": r.3, "archivedAt": r.4,
        }))
        .collect::<Vec<_>>())))
}

async fn get_dlq_detail(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(Uuid, String, String, DateTime<Utc>, Value, i32, Option<DateTime<Utc>>)> =
        sqlx::query_as(
            r#"
            SELECT id, type, source, time, payload, attempts, archived_at
            FROM erp.outbox
            WHERE id = $1 AND archived_at IS NOT NULL
            "#,
        )
        .bind(id)
        .fetch_optional(&state.pool)
        .await?;
    let Some(r) = row else {
        return Err(AppError::not_found("DLQ 이벤트를 찾을 수 없습니다"));
    };
    Ok(Json(json!({
        "id": r.0,
        "type": r.1,
        "source": r.2,
        "time": r.3,
        "payload": r.4,
        "attempts": r.5,
        "archivedAt": r.6,
    })))
}

async fn retry_single_dlq(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
) -> Result<Json<Value>, AppError> {
    let res = sqlx::query(
        "UPDATE erp.outbox SET archived_at = NULL, attempts = 0 WHERE id = $1 AND archived_at IS NOT NULL",
    )
    .bind(id)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("DLQ 이벤트를 찾을 수 없습니다"));
    }
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(&state.pool, "AX", "P01", "outbox", &id.to_string(), "DLQ_RETRY_ONE", None, None, actor_sub).await;
    Ok(Json(json!({ "id": id, "status": "REQUEUED" })))
}

async fn discard_single_dlq(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
) -> Result<Json<Value>, AppError> {
    let res = sqlx::query("DELETE FROM erp.outbox WHERE id = $1 AND archived_at IS NOT NULL")
        .bind(id)
        .execute(&state.pool)
        .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("DLQ 이벤트를 찾을 수 없습니다"));
    }
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(&state.pool, "AX", "P01", "outbox", &id.to_string(), "DLQ_DISCARDED", None, None, actor_sub).await;
    Ok(Json(json!({ "id": id, "status": "DISCARDED" })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyPeriodQuery {
    company_code: Option<String>,
    period_key: Option<String>,
}

async fn list_kpi_snapshots(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Decimal, Decimal, Decimal, Decimal, i32, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, period_key, open_ar_amount, open_ap_amount,
               inventory_qty, total_cost, outbox_dlq_count, captured_by, captured_at
        FROM erp.monthly_kpi_snapshots
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY period_key DESC
        LIMIT 24
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    let mut items = Vec::new();
    for (idx, r) in rows.iter().enumerate() {
        let prev = rows.get(idx + 1);
        let ar_delta = prev.map(|p| (r.3 - p.3).round_dp(2)).unwrap_or(Decimal::ZERO);
        let ap_delta = prev.map(|p| (r.4 - p.4).round_dp(2)).unwrap_or(Decimal::ZERO);
        items.push(json!({
            "id": r.0, "companyCode": r.1, "periodKey": r.2,
            "openArAmount": r.3, "openApAmount": r.4,
            "inventoryQty": r.5, "totalCost": r.6, "outboxDlqCount": r.7,
            "arMomDelta": ar_delta, "apMomDelta": ap_delta,
            "capturedBy": r.8, "capturedAt": r.9,
        }));
    }

    Ok(Json(json!(items)))
}

async fn capture_kpi_snapshot(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CompanyPeriodQuery>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let pk = dto.period_key.unwrap_or_else(|| Utc::now().format("%Y-%m").to_string());
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.clone()).unwrap_or_else(|| "system".to_string());

    let (open_ar,): (Decimal,) = sqlx::query_as("SELECT COALESCE(SUM(amount), 0) FROM erp.ar_entries WHERE status = 'OPEN'")
        .fetch_one(&state.pool).await?;
    let (open_ap,): (Decimal,) = sqlx::query_as("SELECT COALESCE(SUM(amount), 0) FROM erp.ap_entries WHERE status = 'OPEN'")
        .fetch_one(&state.pool).await?;
    let (inv_qty,): (Decimal,) = sqlx::query_as("SELECT COALESCE(SUM(qty_on_hand), 0) FROM erp.inventory WHERE qty_on_hand > 0")
        .fetch_one(&state.pool).await?;
    let (total_cost,): (Decimal,) = sqlx::query_as("SELECT COALESCE(SUM(total_cost), 0) FROM erp.cost_runs WHERE company_code = $1 AND period_key = $2")
        .bind(&cc).bind(&pk).fetch_one(&state.pool).await?;
    let (dlq_cnt,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.outbox WHERE archived_at IS NOT NULL")
        .fetch_one(&state.pool).await?;

    let id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO erp.monthly_kpi_snapshots
            (id, company_code, period_key, open_ar_amount, open_ap_amount, inventory_qty, total_cost, outbox_dlq_count, captured_by, captured_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
        ON CONFLICT (company_code, period_key) DO UPDATE SET
            open_ar_amount = EXCLUDED.open_ar_amount,
            open_ap_amount = EXCLUDED.open_ap_amount,
            inventory_qty = EXCLUDED.inventory_qty,
            total_cost = EXCLUDED.total_cost,
            outbox_dlq_count = EXCLUDED.outbox_dlq_count,
            captured_by = EXCLUDED.captured_by,
            captured_at = NOW()
        "#,
    )
    .bind(id).bind(&cc).bind(&pk).bind(open_ar).bind(open_ap).bind(inv_qty).bind(total_cost).bind(dlq_cnt as i32).bind(&actor_sub)
    .execute(&state.pool).await?;

    write_audit_log(&state.pool, &cc, "P01", "monthly_kpi_snapshots", &pk, "CAPTURED", None, Some(json!({"openAr": open_ar, "openAp": open_ap, "invQty": inv_qty})), Some(&actor_sub)).await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "companyCode": cc, "periodKey": pk,
            "openArAmount": open_ar.round_dp(2),
            "openApAmount": open_ap.round_dp(2),
            "inventoryQty": inv_qty.round_dp(2),
            "totalCost": total_cost.round_dp(2),
            "outboxDlqCount": dlq_cnt,
        })),
    ))
}
