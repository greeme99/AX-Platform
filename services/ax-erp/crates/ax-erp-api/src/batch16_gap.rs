// Batch 16 Benchmark Supremacy Controls:
// - FI-001 (SAP 9.8 target): GL Audit Readiness Score (balance + close checklist + posting rules + reversal rate)
// - VK11   (SAP 9.7 target): Pricing Conflict & Overlap Detector (SQL self-join over price_policies + tier monotonicity)
// - FI-018 (SAP 9.4 target): Cost Variance Alert Rules & Production Yield Correlation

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
        .route("/finance/gl-audit-readiness", get(get_gl_audit_readiness))
        .route("/sales/pricing-conflict-check", get(get_pricing_conflict_check))
        .route("/costing/variance-alert-rules", get(get_cost_variance_alert_rules))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_gl_audit_readiness(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (debit, credit): (f64, f64) = sqlx::query_as(
        r#"
        SELECT COALESCE(SUM(l.debit), 0)::float8,
               COALESCE(SUM(l.credit), 0)::float8
        FROM erp.journal_entry_lines l
        JOIN erp.journal_entries je ON je.id = l.journal_entry_id
        WHERE je.company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (je_count, rev_count): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE reverses_entry_id IS NOT NULL) FROM erp.journal_entries WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (chk_total, chk_done): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE status = 'DONE') FROM erp.closing_checklist_items WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (rule_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.posting_rules")
        .fetch_one(&state.pool)
        .await?;

    let (reopen_pending,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.period_reopen_requests WHERE company_code = $1 AND status = 'PENDING'",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let is_balanced = (debit - credit).abs() < 0.01;
    let reversal_rate_pct = if je_count > 0 {
        round2((rev_count as f64 / je_count as f64) * 100.0)
    } else {
        0.0
    };
    let checklist_pct = if chk_total > 0 {
        round2((chk_done as f64 / chk_total as f64) * 100.0)
    } else {
        0.0
    };

    // Transparent weighted governance score (max 100)
    let bal_pts = if is_balanced { 40.0 } else { 0.0 };
    let rule_pts = if rule_count >= 4 { 20.0 } else { rule_count as f64 * 5.0 };
    let reopen_pts = if reopen_pending == 0 { 15.0 } else { 0.0 };
    let chk_pts = (checklist_pct / 100.0) * 25.0;
    let readiness_score = round2(bal_pts + rule_pts + reopen_pts + chk_pts);

    Ok(Json(json!({
        "companyCode": cc,
        "isBalanced": is_balanced,
        "balanceDiff": round2(debit - credit),
        "journalEntryCount": je_count,
        "reversalRatePct": reversal_rate_pct,
        "checklistDone": chk_done,
        "checklistTotal": chk_total,
        "checklistCompletionPct": checklist_pct,
        "postingRuleCount": rule_count,
        "pendingReopenRequests": reopen_pending,
        "readinessScore": readiness_score,
    })))
}

async fn get_pricing_conflict_check(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (policy_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.price_policies WHERE company_code = $1")
            .bind(&cc)
            .fetch_one(&state.pool)
            .await?;

    let (overlap_count,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*)
        FROM erp.price_policies a
        JOIN erp.price_policies b
          ON a.id < b.id
         AND a.company_code = b.company_code
         AND a.item_id = b.item_id
         AND COALESCE(a.customer_id::text, '') = COALESCE(b.customer_id::text, '')
         AND a.currency = b.currency
         AND a.valid_from <= COALESCE(b.valid_to, DATE '9999-12-31')
         AND b.valid_from <= COALESCE(a.valid_to, DATE '9999-12-31')
        WHERE a.company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (non_monotonic_tiers,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*)
        FROM erp.price_condition_tiers a
        JOIN erp.price_condition_tiers b
          ON a.price_policy_id = b.price_policy_id
         AND a.is_active AND b.is_active
         AND a.min_qty < b.min_qty
         AND a.discount_pct > b.discount_pct
        JOIN erp.price_policies p ON p.id = a.price_policy_id
        WHERE p.company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let is_clean = overlap_count == 0 && non_monotonic_tiers == 0;

    Ok(Json(json!({
        "companyCode": cc,
        "policyCount": policy_count,
        "overlapCount": overlap_count,
        "nonMonotonicTierCount": non_monotonic_tiers,
        "isClean": is_clean,
    })))
}

async fn get_cost_variance_alert_rules(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (total_var_rows, high_var_rows): (i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE ABS(total_variance) > 100000)
        FROM erp.cost_variances
        WHERE company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (unacked_high,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*)
        FROM erp.cost_variances cv
        LEFT JOIN erp.cost_anomaly_acks ack ON ack.variance_id = cv.id
        WHERE cv.company_code = $1
          AND ABS(cv.total_variance) > 100000
          AND ack.variance_id IS NULL
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (good_qty, scrap_qty): (f64, f64) = sqlx::query_as(
        "SELECT COALESCE(SUM(good_qty), 0)::float8, COALESCE(SUM(scrap_qty), 0)::float8 FROM erp.production_results",
    )
    .fetch_one(&state.pool)
    .await?;

    let yield_pct = if (good_qty + scrap_qty) > 0.0 {
        round2((good_qty / (good_qty + scrap_qty)) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "thresholdAmount": 100000,
        "totalVarianceRows": total_var_rows,
        "highVarianceRows": high_var_rows,
        "unackedHighAlerts": unacked_high,
        "productionYieldPct": yield_pct,
        "scrapRatePct": if (good_qty + scrap_qty) > 0.0 { round2(100.0 - yield_pct) } else { 0.0 },
        "alertStatus": if unacked_high > 0 { "ATTENTION" } else { "CLEAR" },
    })))
}
