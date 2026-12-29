// Wave AG (SAP S/4HANA): Period Carry-Forward Verification Report
// Wave AH (Younglimwon K-System Ace): Cost Close Reconciliation Verify
// Wave AJ (Bizentro UniERP): Sensitive Master Data Access Logs

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/finance/carry-forward-check", get(carry_forward_check))
        .route("/costing/close-verify", get(cost_close_verify))
        .route("/system/access-logs", get(list_access_logs).post(create_access_log))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyPeriodQuery {
    company_code: Option<String>,
    period_key: Option<String>,
}

async fn carry_forward_check(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("AX");
    let pk = q.period_key.unwrap_or_else(|| Utc::now().format("%Y-%m").to_string());

    let (total_debit, total_credit): (Decimal, Decimal) = sqlx::query_as(
        "SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0) FROM erp.journal_entry_lines",
    )
    .fetch_one(&state.pool)
    .await?;

    let (open_ar_count, open_ar_amount): (i64, Decimal) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(amount), 0) FROM erp.ar_entries WHERE status = 'OPEN'",
    )
    .fetch_one(&state.pool)
    .await?;

    let (open_ap_count, open_ap_amount): (i64, Decimal) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(amount), 0) FROM erp.ap_entries WHERE status = 'OPEN'",
    )
    .fetch_one(&state.pool)
    .await?;

    let (closed_cnt,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.fiscal_period_closes WHERE company_code = $1 AND period_key = $2",
    )
    .bind(cc)
    .bind(&pk)
    .fetch_one(&state.pool)
    .await?;

    let diff = (total_debit - total_credit).round_dp(2);
    let balanced = diff == Decimal::ZERO;

    Ok(Json(json!({
        "companyCode": cc,
        "periodKey": pk,
        "totalDebit": total_debit.round_dp(2),
        "totalCredit": total_credit.round_dp(2),
        "balanceDiff": diff,
        "balanced": balanced,
        "openArCount": open_ar_count,
        "openArAmount": open_ar_amount.round_dp(2),
        "openApCount": open_ap_count,
        "openApAmount": open_ap_amount.round_dp(2),
        "periodClosed": closed_cnt > 0,
        "readyToCarryForward": balanced,
    })))
}

async fn cost_close_verify(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let pk = q.period_key.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let (total_cost, run_count): (Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(total_cost), 0), COUNT(*) FROM erp.cost_runs WHERE ($1::text IS NULL OR company_code = $1) AND ($2::text IS NULL OR period_key = $2)",
    )
    .bind(cc)
    .bind(pk)
    .fetch_one(&state.pool)
    .await?;

    let (total_pool_oh, alloc_count): (Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(pool_overhead), 0), COUNT(*) FROM erp.cost_allocations WHERE ($1::text IS NULL OR company_code = $1) AND ($2::text IS NULL OR period_key = $2)",
    )
    .bind(cc)
    .bind(pk)
    .fetch_one(&state.pool)
    .await?;

    let (price_var, usage_var, total_var): (Decimal, Decimal, Decimal) = sqlx::query_as(
        "SELECT COALESCE(SUM(price_variance), 0), COALESCE(SUM(usage_variance), 0), COALESCE(SUM(total_variance), 0) FROM erp.cost_variances WHERE ($1::text IS NULL OR company_code = $1) AND ($2::text IS NULL OR period_key = $2)",
    )
    .bind(cc)
    .bind(pk)
    .fetch_one(&state.pool)
    .await?;

    let var_diff = (total_var - (price_var + usage_var)).round_dp(2);

    Ok(Json(json!({
        "companyCode": cc.unwrap_or("ALL"),
        "periodKey": pk.unwrap_or("ALL"),
        "costRunCount": run_count,
        "totalCost": total_cost.round_dp(2),
        "allocationCount": alloc_count,
        "totalPoolOverhead": total_pool_oh.round_dp(2),
        "priceVariance": price_var.round_dp(2),
        "usageVariance": usage_var.round_dp(2),
        "totalVariance": total_var.round_dp(2),
        "varianceReconcileDiff": var_diff,
        "reconciled": var_diff == Decimal::ZERO,
    })))
}

async fn list_access_logs(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, String, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, resource_type, resource_key, access_action, actor_sub, accessed_at
        FROM erp.master_access_logs
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY accessed_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "resourceType": r.2,
            "resourceKey": r.3, "accessAction": r.4, "actor": r.5, "accessedAt": r.6,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAccessLogDto {
    company_code: Option<String>,
    resource_type: String,
    resource_key: String,
    access_action: Option<String>,
}

async fn create_access_log(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateAccessLogDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let action = dto.access_action.unwrap_or_else(|| "VIEW".to_string()).trim().to_ascii_uppercase();
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.clone()).unwrap_or_else(|| "system".to_string());
    let id = Uuid::now_v7();

    sqlx::query(
        r#"
        INSERT INTO erp.master_access_logs
            (id, company_code, resource_type, resource_key, access_action, actor_sub)
        VALUES ($1,$2,$3,$4,$5,$6)
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(dto.resource_type.trim())
    .bind(dto.resource_key.trim())
    .bind(&action)
    .bind(&actor_sub)
    .execute(&state.pool)
    .await?;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "companyCode": cc,
            "resourceType": dto.resource_type.trim(),
            "resourceKey": dto.resource_key.trim(),
            "accessAction": action,
            "actor": actor_sub,
        })),
    ))
}
