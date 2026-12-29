// Wave AS (SAP S/4HANA): Outbox DLQ Retry / Operational Recovery
// Wave AT (Younglimwon K-System Ace): Inventory Turnover & Days of Supply (DOS)
// Wave AV (Bizentro UniERP): Multi-entity Consolidated Audit Summary

use axum::{
    extract::{Extension, State},
    routing::{get, post},
    Json, Router,
};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde_json::{json, Value};

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/outbox-dlq-retry", post(outbox_dlq_retry))
        .route("/inventory/turnover-dos", get(turnover_dos))
        .route("/system/consolidated-audit", get(consolidated_audit))
}

async fn outbox_dlq_retry(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
) -> Result<Json<Value>, AppError> {
    let res = sqlx::query(
        r#"
        UPDATE erp.outbox
        SET archived_at = NULL, attempts = 0
        WHERE archived_at IS NOT NULL AND published_at IS NULL
        "#,
    )
    .execute(&state.pool)
    .await?;
    let requeued = res.rows_affected();

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    if requeued > 0 {
        write_audit_log(
            &state.pool, "AX", "P01", "outbox", "DLQ_BULK", "REQUEUED", None,
            Some(json!({"requeued": requeued})), actor_sub,
        ).await;
    }

    Ok(Json(json!({
        "requeued": requeued,
        "status": "OK",
    })))
}

async fn turnover_dos(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (on_hand_qty,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(qty_on_hand), 0) FROM erp.inventory WHERE qty_on_hand > 0",
    )
    .fetch_one(&state.pool)
    .await?;

    let (issued_30d,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(ABS(SUM(qty_delta)), 0) FROM erp.inventory_tx WHERE qty_delta < 0 AND created_at >= NOW() - INTERVAL '30 days'",
    )
    .fetch_one(&state.pool)
    .await?;

    let daily_usage = (issued_30d / Decimal::from(30)).round_dp(4);
    let annualized_out = issued_30d * Decimal::from(12);
    let turnover_ratio = if on_hand_qty > Decimal::ZERO {
        (annualized_out / on_hand_qty).round_dp(2)
    } else {
        Decimal::ZERO
    };
    let days_of_supply = if daily_usage > Decimal::ZERO {
        (on_hand_qty / daily_usage).round_dp(1)
    } else {
        Decimal::ZERO
    };

    Ok(Json(json!({
        "onHandQty": on_hand_qty.round_dp(2),
        "issued30d": issued_30d.round_dp(2),
        "dailyUsage": daily_usage.round_dp(2),
        "annualizedTurnoverRatio": turnover_ratio,
        "daysOfSupply": days_of_supply,
    })))
}

async fn consolidated_audit(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (audit_logs,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.audit_logs")
        .fetch_one(&state.pool)
        .await?;
    let (period_closes,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.fiscal_period_closes")
        .fetch_one(&state.pool)
        .await?;
    let (pending_cr,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.master_change_requests WHERE status = 'PENDING'",
    )
    .fetch_one(&state.pool)
    .await?;
    let (access_logs,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.master_access_logs")
        .fetch_one(&state.pool)
        .await?;
    let (dlq_count,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.outbox WHERE archived_at IS NOT NULL",
    )
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "auditLogs": audit_logs,
        "periodCloses": period_closes,
        "pendingChangeRequests": pending_cr,
        "masterAccessLogs": access_logs,
        "outboxDlqCount": dlq_count,
        "status": if dlq_count == 0 && pending_cr == 0 { "CLEAN" } else { "REVIEW" },
    })))
}
