// Ops Wave 10: Integrity Check Escalations & Scrap Alert Cause Notes

use axum::{
    extract::{Extension, Path, Query, State},
    routing::{get, post},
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
        .route(
            "/system/integrity-checks/escalations",
            get(list_integrity_escalations),
        )
        .route(
            "/production/scrap-alerts/:order_id/note",
            post(upsert_scrap_alert_note),
        )
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EscalationQuery {
    company_code: Option<String>,
    older_than_hours: Option<i64>,
}

async fn list_integrity_escalations(
    State(state): State<AppState>,
    Query(q): Query<EscalationQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let hours = q.older_than_hours.unwrap_or(24).clamp(0, 720);

    let rows: Vec<(Uuid, String, String, String, DateTime<Utc>, f64)> = sqlx::query_as(
        r#"
        SELECT id, company_code, plant_code, overall_status, checked_at,
               ROUND(EXTRACT(EPOCH FROM (now() - checked_at)) / 3600.0, 1)::float8 AS age_hours
        FROM erp.integrity_check_runs
        WHERE ($1::text IS NULL OR company_code = $1)
          AND overall_status IN ('WARN', 'ERROR')
          AND resolved_at IS NULL
          AND checked_at <= now() - make_interval(hours => $2::int)
        ORDER BY checked_at ASC
        LIMIT 50
        "#,
    )
    .bind(cc)
    .bind(hours as i32)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0,
                "companyCode": r.1,
                "plantCode": r.2,
                "overallStatus": r.3,
                "checkedAt": r.4,
                "ageHours": r.5,
            })
        })
        .collect();

    Ok(Json(json!({
        "olderThanHours": hours,
        "escalationCount": items.len(),
        "items": items,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteInput {
    company_code: Option<String>,
    cause_note: String,
}

async fn upsert_scrap_alert_note(
    State(state): State<AppState>,
    Path(order_id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<NoteInput>,
) -> Result<Json<Value>, AppError> {
    let note = input.cause_note.trim();
    if note.is_empty() {
        return Err(AppError::bad_request("causeNote는 필수입니다"));
    }
    let cc = input
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());

    let (updated_at,): (DateTime<Utc>,) = sqlx::query_as(
        r#"
        INSERT INTO erp.scrap_alert_notes (production_order_id, company_code, cause_note, updated_by, updated_at)
        VALUES ($1, $2, $3, $4, now())
        ON CONFLICT (production_order_id)
        DO UPDATE SET cause_note = EXCLUDED.cause_note,
                      updated_by = EXCLUDED.updated_by,
                      updated_at = now()
        RETURNING updated_at
        "#,
    )
    .bind(order_id)
    .bind(cc)
    .bind(note)
    .bind(actor_sub)
    .fetch_one(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        cc,
        "P01",
        "scrap_alert_notes",
        &order_id.to_string(),
        "SCRAP_NOTE_SAVED",
        None,
        Some(json!({ "causeNote": note })),
        actor_sub,
    )
    .await;

    Ok(Json(json!({
        "productionOrderId": order_id,
        "companyCode": cc,
        "causeNote": note,
        "updatedBy": actor_sub,
        "updatedAt": updated_at,
    })))
}
