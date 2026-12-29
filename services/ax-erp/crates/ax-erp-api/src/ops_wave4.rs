// Ops Wave 4: Integrity Check Resolution, 6-Month KPI Snapshot Trend & Unified Bell Ops Alerts

use axum::{
    extract::{Extension, Path, Query, State},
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
        .route("/system/integrity-checks/:id/resolve", post(resolve_integrity_check))
        .route("/finance/kpi-snapshots/trend", get(get_kpi_trend))
        .route("/system/ops-alerts", get(get_ops_alerts))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveInput {
    resolution_note: Option<String>,
}

async fn resolve_integrity_check(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<ResolveInput>,
) -> Result<Json<Value>, AppError> {
    let note = input
        .resolution_note
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());

    let row: Option<(String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        UPDATE erp.integrity_check_runs
        SET resolved_at = now(),
            resolved_by = $1,
            resolution_note = COALESCE($2, resolution_note)
        WHERE id = $3
        RETURNING company_code, plant_code, resolved_at
        "#,
    )
    .bind(actor_sub)
    .bind(note)
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;

    let Some((company_code, plant_code, resolved_at)) = row else {
        return Err(AppError::not_found("정합성 점검 이력을 찾을 수 없습니다"));
    };

    write_audit_log(
        &state.pool,
        &company_code,
        &plant_code,
        "integrity_check_runs",
        &id.to_string(),
        "INTEGRITY_CHECK_RESOLVED",
        None,
        Some(json!({ "resolutionNote": note })),
        actor_sub,
    )
    .await;

    Ok(Json(json!({
        "id": id,
        "resolvedBy": actor_sub,
        "resolvedAt": resolved_at,
        "resolutionNote": note,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrendQuery {
    company_code: Option<String>,
    months: Option<i64>,
}

async fn get_kpi_trend(
    State(state): State<AppState>,
    Query(q): Query<TrendQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");
    let months = q.months.unwrap_or(6).clamp(1, 24);

    let mut rows: Vec<(String, Decimal, Decimal, Decimal, Decimal, i32)> = sqlx::query_as(
        r#"
        SELECT period_key, open_ar_amount, open_ap_amount, inventory_qty, total_cost, outbox_dlq_count
        FROM erp.monthly_kpi_snapshots
        WHERE company_code = $1
        ORDER BY period_key DESC
        LIMIT $2
        "#,
    )
    .bind(cc)
    .bind(months)
    .fetch_all(&state.pool)
    .await?;
    rows.reverse();

    let count = rows.len();
    let mut sum_ar = Decimal::ZERO;
    let mut sum_ap = Decimal::ZERO;
    let mut sum_cost = Decimal::ZERO;
    let mut max_val = Decimal::ZERO;
    for r in &rows {
        sum_ar += r.1;
        sum_ap += r.2;
        sum_cost += r.4;
        if r.1 > max_val {
            max_val = r.1;
        }
        if r.2 > max_val {
            max_val = r.2;
        }
        if r.4 > max_val {
            max_val = r.4;
        }
    }
    let denom = if count > 0 {
        Decimal::from(count as i64)
    } else {
        Decimal::ONE
    };

    let series: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "periodKey": r.0,
                "openArAmount": r.1,
                "openApAmount": r.2,
                "inventoryQty": r.3,
                "totalCost": r.4,
                "outboxDlqCount": r.5,
            })
        })
        .collect();

    Ok(Json(json!({
        "companyCode": cc,
        "months": months,
        "pointCount": count,
        "maxValue": max_val,
        "avgOpenAr": (sum_ar / denom).round_dp(2),
        "avgOpenAp": (sum_ap / denom).round_dp(2),
        "avgTotalCost": (sum_cost / denom).round_dp(2),
        "series": series,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

async fn get_ops_alerts(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");

    let (outbox_dlq,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.outbox WHERE archived_at IS NOT NULL")
            .fetch_one(&state.pool)
            .await?;

    let (pending_reopen,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.period_reopen_requests WHERE company_code = $1 AND status = 'PENDING'",
    )
    .bind(cc)
    .fetch_one(&state.pool)
    .await?;

    let (unresolved_checks,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*) FROM erp.integrity_check_runs
        WHERE company_code = $1
          AND overall_status IN ('WARN', 'ERROR')
          AND resolved_at IS NULL
        "#,
    )
    .bind(cc)
    .fetch_one(&state.pool)
    .await?;

    let total_count = outbox_dlq + pending_reopen + unresolved_checks;
    Ok(Json(json!({
        "companyCode": cc,
        "outboxDlq": outbox_dlq,
        "pendingReopen": pending_reopen,
        "unresolvedChecks": unresolved_checks,
        "totalCount": total_count,
    })))
}
