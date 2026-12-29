// Batch 8 Gap Closure (VK11 Price Policy Health, MCE1 Procurement Spend Summary, SM30/SY-007 Ops Readiness Summary)

use axum::{
    extract::{Query, State},
    routing::get,
    Json, Router,
};
use erp_core::AppError;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/sales/price-policy-summary", get(get_price_policy_summary))
        .route("/procurement/spend-summary", get(get_procurement_spend_summary))
        .route("/ops/readiness-summary", get(get_ops_readiness_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_price_policy_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (total_policies, active_policies, customer_specific, expiring_30d): (i64, i64, i64, i64) =
        sqlx::query_as(
            r#"
            SELECT COUNT(*),
                   COUNT(*) FILTER (WHERE valid_from <= CURRENT_DATE AND (valid_to IS NULL OR valid_to >= CURRENT_DATE)),
                   COUNT(*) FILTER (WHERE customer_id IS NOT NULL),
                   COUNT(*) FILTER (WHERE valid_to IS NOT NULL AND valid_to >= CURRENT_DATE AND valid_to <= CURRENT_DATE + INTERVAL '30 days')
            FROM erp.price_policies
            WHERE company_code = $1
            "#,
        )
        .bind(&cc)
        .fetch_one(&state.pool)
        .await?;

    let (tier_count, active_tier_count, max_discount_pct): (i64, i64, f64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE t.is_active),
               COALESCE(MAX(t.discount_pct), 0)::float8
        FROM erp.price_condition_tiers t
        JOIN erp.price_policies p ON p.id = t.price_policy_id
        WHERE p.company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let by_currency: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT currency, COUNT(*), COALESCE(AVG(unit_price), 0)::float8
        FROM erp.price_policies
        WHERE company_code = $1
        GROUP BY currency
        ORDER BY COUNT(*) DESC, currency ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "totalPolicies": total_policies,
        "activePolicies": active_policies,
        "customerSpecificCount": customer_specific,
        "expiring30dCount": expiring_30d,
        "tierCount": tier_count,
        "activeTierCount": active_tier_count,
        "maxDiscountPct": round2(max_discount_pct),
        "byCurrency": by_currency.into_iter().map(|r| json!({
            "currency": r.0, "count": r.1, "avgUnitPrice": round2(r.2)
        })).collect::<Vec<_>>(),
    })))
}

async fn get_procurement_spend_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (po_count, line_count, total_ordered_qty, total_received_qty, total_spend): (
        i64,
        i64,
        f64,
        f64,
        f64,
    ) = sqlx::query_as(
        r#"
        SELECT COUNT(DISTINCT po.id),
               COUNT(pol.id),
               COALESCE(SUM(pol.ordered_qty), 0)::float8,
               COALESCE(SUM(pol.received_qty), 0)::float8,
               COALESCE(SUM(pol.ordered_qty * pol.unit_price), 0)::float8
        FROM erp.purchase_orders po
        LEFT JOIN erp.purchase_order_lines pol ON pol.purchase_order_id = po.id
        WHERE po.company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (pr_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.purchase_requests WHERE company_code = $1")
            .bind(&cc)
            .fetch_one(&state.pool)
            .await?;

    let by_currency: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT po.currency,
               COUNT(DISTINCT po.id),
               COALESCE(SUM(pol.ordered_qty * pol.unit_price), 0)::float8
        FROM erp.purchase_orders po
        LEFT JOIN erp.purchase_order_lines pol ON pol.purchase_order_id = po.id
        WHERE po.company_code = $1
        GROUP BY po.currency
        ORDER BY COALESCE(SUM(pol.ordered_qty * pol.unit_price), 0) DESC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let receipt_rate_pct = if total_ordered_qty > 0.0 {
        round2((total_received_qty / total_ordered_qty) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "poCount": po_count,
        "prCount": pr_count,
        "lineCount": line_count,
        "totalSpend": round2(total_spend),
        "totalOrderedQty": round2(total_ordered_qty),
        "totalReceivedQty": round2(total_received_qty),
        "receiptRatePct": receipt_rate_pct,
        "byCurrency": by_currency.into_iter().map(|r| json!({
            "currency": r.0, "poCount": r.1, "spend": round2(r.2)
        })).collect::<Vec<_>>(),
    })))
}

async fn get_ops_readiness_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (outbox_total, outbox_published, outbox_pending, outbox_dlq): (i64, i64, i64, i64) =
        sqlx::query_as(
            r#"
            SELECT COUNT(*),
                   COUNT(*) FILTER (WHERE published_at IS NOT NULL),
                   COUNT(*) FILTER (WHERE published_at IS NULL AND archived_at IS NULL),
                   COUNT(*) FILTER (WHERE archived_at IS NOT NULL)
            FROM erp.outbox
            "#,
        )
        .fetch_one(&state.pool)
        .await?;

    let (audit_total, distinct_actions): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(DISTINCT action) FROM erp.audit_logs WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let latest_audit: Option<(String,)> = sqlx::query_as(
        "SELECT TO_CHAR(MAX(created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') FROM erp.audit_logs WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_optional(&state.pool)
    .await?
    .and_then(|r: (Option<String>,)| r.0.map(|s| (s,)));

    let is_healthy = outbox_dlq == 0 && outbox_pending < 100;

    Ok(Json(json!({
        "companyCode": cc,
        "isHealthy": is_healthy,
        "outboxTotal": outbox_total,
        "outboxPublished": outbox_published,
        "outboxPending": outbox_pending,
        "outboxDlq": outbox_dlq,
        "auditTotal": audit_total,
        "distinctAuditActions": distinct_actions,
        "latestAuditAtUtc": latest_audit.map(|r| r.0),
    })))
}
