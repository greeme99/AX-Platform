// Batch 15 Gap Closure (PP Production Results Yield Summary, FI Closing Checklist & Posting Rules, SY Code Rules & Inbox Summary)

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
        .route("/production/results-summary", get(get_production_results_summary))
        .route("/finance/closing-rules-summary", get(get_closing_rules_summary))
        .route("/system/codification-inbox-summary", get(get_codification_inbox_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_production_results_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (result_count, total_good, total_scrap): (i64, f64, f64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COALESCE(SUM(good_qty), 0)::float8,
               COALESCE(SUM(scrap_qty), 0)::float8
        FROM erp.production_results
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let by_source: Vec<(String, i64, f64, f64)> = sqlx::query_as(
        r#"
        SELECT COALESCE(source, 'MANUAL'),
               COUNT(*),
               COALESCE(SUM(good_qty), 0)::float8,
               COALESCE(SUM(scrap_qty), 0)::float8
        FROM erp.production_results
        GROUP BY 1
        ORDER BY 2 DESC, 1 ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let total_output = total_good + total_scrap;
    let yield_pct = if total_output > 0.0 {
        round2((total_good / total_output) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "resultCount": result_count,
        "totalGoodQty": round2(total_good),
        "totalScrapQty": round2(total_scrap),
        "yieldPct": yield_pct,
        "bySource": by_source.into_iter().map(|r| json!({
            "source": r.0, "count": r.1, "goodQty": round2(r.2), "scrapQty": round2(r.3)
        })).collect::<Vec<_>>(),
    })))
}

async fn get_closing_rules_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let checklist_by_status: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(status, 'PENDING'), COUNT(*) FROM erp.closing_checklist_items WHERE company_code = $1 GROUP BY 1 ORDER BY 1 ASC",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (posting_rule_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.posting_rules")
        .fetch_one(&state.pool)
        .await?;

    let (gl_account_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.gl_accounts")
        .fetch_one(&state.pool)
        .await?;

    let total_items: i64 = checklist_by_status.iter().map(|r| r.1).sum();
    let done_items: i64 = checklist_by_status
        .iter()
        .filter(|r| r.0 == "DONE")
        .map(|r| r.1)
        .sum();
    let completion_pct = if total_items > 0 {
        round2((done_items as f64 / total_items as f64) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "checklistTotal": total_items,
        "checklistDone": done_items,
        "completionPct": completion_pct,
        "postingRuleCount": posting_rule_count,
        "glAccountCount": gl_account_count,
        "checklistByStatus": checklist_by_status.into_iter().map(|r| json!({
            "status": r.0, "count": r.1
        })).collect::<Vec<_>>(),
    })))
}

async fn get_codification_inbox_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (code_rule_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.code_rules")
        .fetch_one(&state.pool)
        .await?;

    let (inbox_total,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.inbox_events")
        .fetch_one(&state.pool)
        .await?;

    let top_inbox_types: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(type, 'UNKNOWN'), COUNT(*) FROM erp.inbox_events GROUP BY 1 ORDER BY 2 DESC, 1 ASC LIMIT 5",
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "codeRuleCount": code_rule_count,
        "inboxTotal": inbox_total,
        "topInboxTypes": top_inbox_types.into_iter().map(|r| json!({
            "type": r.0, "count": r.1
        })).collect::<Vec<_>>(),
    })))
}
