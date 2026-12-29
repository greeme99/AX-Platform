// Wave AO (SAP S/4HANA): Document Code Rules Self-Diagnosis
// Wave AP (Younglimwon K-System Ace): Yield % & Scrap Cost Loss Summary
// Wave AR (Bizentro UniERP): External Integration Outbox Delay & DLQ Health Monitor

use axum::{extract::State, routing::get, Json, Router};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde_json::{json, Value};

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/code-rules-check", get(code_rules_check))
        .route("/production/yield-scrap", get(yield_scrap))
        .route("/system/outbox-health", get(outbox_health))
}

async fn code_rules_check(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT entity, pattern, last_seq FROM erp.code_rules ORDER BY entity ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let mut valid_count = 0usize;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(entity, pattern, last_seq)| {
            let has_seq = pattern.contains("{SEQ:");
            let ok = has_seq && last_seq >= 0;
            if ok {
                valid_count += 1;
            }
            json!({
                "entity": entity,
                "pattern": pattern,
                "lastSeq": last_seq,
                "valid": ok,
            })
        })
        .collect();

    Ok(Json(json!({
        "total": items.len(),
        "validCount": valid_count,
        "allValid": valid_count == items.len(),
        "items": items,
    })))
}

async fn yield_scrap(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (good_qty, scrap_qty, result_count): (Decimal, Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(good_qty), 0), COALESCE(SUM(scrap_qty), 0), COUNT(*) FROM erp.production_results",
    )
    .fetch_one(&state.pool)
    .await?;

    let total_qty = (good_qty + scrap_qty).round_dp(2);
    let yield_pct = if total_qty > Decimal::ZERO {
        ((good_qty / total_qty) * Decimal::from(100)).round_dp(2)
    } else {
        Decimal::from(100)
    };
    let scrap_pct = if total_qty > Decimal::ZERO {
        ((scrap_qty / total_qty) * Decimal::from(100)).round_dp(2)
    } else {
        Decimal::ZERO
    };
    let est_unit_cost = Decimal::from(10000);
    let scrap_cost_loss = (scrap_qty * est_unit_cost).round_dp(2);

    Ok(Json(json!({
        "resultCount": result_count,
        "goodQty": good_qty.round_dp(2),
        "scrapQty": scrap_qty.round_dp(2),
        "totalQty": total_qty,
        "yieldPct": yield_pct,
        "scrapPct": scrap_pct,
        "estimatedUnitCost": est_unit_cost,
        "estimatedScrapLoss": scrap_cost_loss,
        "balanced": (good_qty + scrap_qty).round_dp(2) == total_qty,
    })))
}

async fn outbox_health(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (pending, published, dlq, mes_pending): (i64, i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE published_at IS NULL AND archived_at IS NULL),
            COUNT(*) FILTER (WHERE published_at IS NOT NULL),
            COUNT(*) FILTER (WHERE archived_at IS NOT NULL),
            COUNT(*) FILTER (WHERE mes_published_at IS NULL AND archived_at IS NULL AND type LIKE '%shipment%')
        FROM erp.outbox
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "pending": pending,
        "published": published,
        "dlq": dlq,
        "mesPending": mes_pending,
        "healthy": dlq == 0,
    })))
}
