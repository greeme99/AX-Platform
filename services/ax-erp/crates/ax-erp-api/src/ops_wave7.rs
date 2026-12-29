// Ops Wave 7: Period Reopen Cancel, Missing Std Cost Draft Seeder & Runtime Status Diagnostic

use axum::{
    extract::{Extension, Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/finance/period-reopen-requests/:id/cancel",
            post(cancel_reopen_request),
        )
        .route(
            "/finance/missing-std-costs/seed-drafts",
            post(seed_missing_std_cost_drafts),
        )
        .route("/system/runtime-status", get(get_runtime_status))
}

async fn cancel_reopen_request(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT company_code, period_key, status FROM erp.period_reopen_requests WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((company_code, period_key, cur_status)) = row else {
        return Err(AppError::not_found("재오픈 요청을 찾을 수 없습니다"));
    };
    if cur_status != "PENDING" {
        return Err(AppError::conflict(
            "Conflict",
            "PENDING 상태의 요청만 취소할 수 있습니다",
        ));
    }

    sqlx::query(
        "UPDATE erp.period_reopen_requests SET status = 'CANCELLED', decided_at = now() WHERE id = $1",
    )
    .bind(id)
    .execute(&state.pool)
    .await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        &company_code,
        "P01",
        "period_reopen_requests",
        &id.to_string(),
        "PERIOD_REOPEN_CANCELLED",
        None,
        Some(json!({ "periodKey": period_key })),
        actor_sub,
    )
    .await;

    Ok(Json(json!({
        "id": id,
        "companyCode": company_code,
        "periodKey": period_key,
        "status": "CANCELLED",
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeedDraftsInput {
    company_code: Option<String>,
    plant_code: Option<String>,
    period_key: Option<String>,
    base_cost: Option<Decimal>,
}

async fn seed_missing_std_cost_drafts(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<SeedDraftsInput>,
) -> Result<Json<Value>, AppError> {
    let cc = input
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");
    let pc = input
        .plant_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("P01");
    let pk = input
        .period_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("2026-12");
    let base_cost = input.base_cost.unwrap_or(Decimal::ZERO);
    if base_cost < Decimal::ZERO {
        return Err(AppError::bad_request("baseCost는 0 이상이어야 합니다"));
    }

    let missing_ids: Vec<(Uuid,)> = sqlx::query_as(
        r#"
        SELECT i.id
        FROM mdm.items i
        LEFT JOIN erp.cost_std cs
          ON cs.item_id = i.id
         AND cs.company_code = $1
         AND cs.plant_code = $2
         AND cs.period_key = $3
        WHERE i.deleted_at IS NULL
          AND (i.company_code = $1 OR $1 = 'AX')
          AND cs.id IS NULL
        LIMIT 200
        "#,
    )
    .bind(cc)
    .bind(pc)
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    let mut inserted = 0usize;
    for (item_id,) in missing_ids {
        let res = sqlx::query(
            r#"
            INSERT INTO erp.cost_std (id, company_code, plant_code, item_id, period_key, mat_cost, labor_cost, oh_cost, total_std_cost)
            VALUES ($1, $2, $3, $4, $5, $6, 0, 0, $6)
            ON CONFLICT (company_code, plant_code, item_id, period_key) DO NOTHING
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(cc)
        .bind(pc)
        .bind(item_id)
        .bind(pk)
        .bind(base_cost)
        .execute(&state.pool)
        .await?;
        if res.rows_affected() > 0 {
            inserted += 1;
        }
    }

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        cc,
        pc,
        "cost_std",
        &format!("SEED_{pk}"),
        "STD_COST_DRAFT_SEEDED",
        None,
        Some(json!({ "inserted": inserted, "baseCost": base_cost })),
        actor_sub,
    )
    .await;

    Ok(Json(json!({
        "companyCode": cc,
        "plantCode": pc,
        "periodKey": pk,
        "baseCost": base_cost,
        "inserted": inserted,
    })))
}

async fn get_runtime_status(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (tables,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'erp'",
    )
    .fetch_one(&state.pool)
    .await?;

    let (outbox_pending,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.outbox WHERE published_at IS NULL AND archived_at IS NULL",
    )
    .fetch_one(&state.pool)
    .await?;

    let (outbox_dlq,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.outbox WHERE archived_at IS NOT NULL")
            .fetch_one(&state.pool)
            .await?;

    Ok(Json(json!({
        "service": "ax-erp-api",
        "version": env!("CARGO_PKG_VERSION"),
        "dbConnected": true,
        "erpTableCount": tables,
        "outboxPending": outbox_pending,
        "outboxDlq": outbox_dlq,
        "checkedAt": Utc::now(),
    })))
}
