// Batch 9 Gap Closure (MD61 S&OP Period Summary, ME2O Subcontract Summary, UD01 UDI Regulatory Summary)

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
        .route("/scm/sop-summary", get(get_sop_summary))
        .route("/production/subcontract-summary", get(get_subcontract_summary))
        .route("/quality/udi-summary", get(get_udi_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_sop_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(String, i64, f64, f64, i64)> = sqlx::query_as(
        r#"
        SELECT period_key,
               COUNT(*) AS row_cnt,
               COALESCE(SUM(forecast_qty), 0)::float8 AS total_fc,
               COALESCE(SUM(COALESCE(actual_qty, 0)), 0)::float8 AS total_act,
               COUNT(*) FILTER (WHERE actual_qty IS NOT NULL) AS actual_cnt
        FROM erp.demand_forecasts
        WHERE company_code = $1
        GROUP BY period_key
        ORDER BY period_key ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let mut total_fc = 0.0;
    let mut total_act = 0.0;
    let mut total_rows = 0i64;
    let by_period: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            total_rows += r.1;
            total_fc += r.2;
            total_act += r.3;
            let gap = round2(r.3 - r.2);
            let bias_pct = if r.2 > 0.0 && r.4 > 0 {
                round2(((r.3 - r.2) / r.2) * 100.0)
            } else {
                0.0
            };
            json!({
                "periodKey": r.0,
                "count": r.1,
                "forecastQty": round2(r.2),
                "actualQty": round2(r.3),
                "actualReportedCount": r.4,
                "gapQty": gap,
                "biasPct": bias_pct,
            })
        })
        .collect();

    Ok(Json(json!({
        "companyCode": cc,
        "totalRows": total_rows,
        "totalForecastQty": round2(total_fc),
        "totalActualQty": round2(total_act),
        "byPeriod": by_period,
    })))
}

async fn get_subcontract_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let by_type: Vec<(String, i64, f64, f64)> = sqlx::query_as(
        r#"
        SELECT supply_type,
               COUNT(*),
               COALESCE(SUM(qty), 0)::float8,
               COALESCE(SUM(processing_fee), 0)::float8
        FROM erp.subcontract_orders
        WHERE company_code = $1
        GROUP BY supply_type
        ORDER BY supply_type ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let by_status: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT status, COUNT(*), COALESCE(SUM(processing_fee), 0)::float8
        FROM erp.subcontract_orders
        WHERE company_code = $1
        GROUP BY status
        ORDER BY status ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let total_orders: i64 = by_type.iter().map(|r| r.1).sum();
    let total_qty: f64 = by_type.iter().map(|r| r.2).sum();
    let total_fee: f64 = by_type.iter().map(|r| r.3).sum();

    Ok(Json(json!({
        "companyCode": cc,
        "totalOrders": total_orders,
        "totalQty": round2(total_qty),
        "totalProcessingFee": round2(total_fee),
        "bySupplyType": by_type.into_iter().map(|r| json!({
            "supplyType": r.0, "count": r.1, "qty": round2(r.2), "processingFee": round2(r.3)
        })).collect::<Vec<_>>(),
        "byStatus": by_status.into_iter().map(|r| json!({
            "status": r.0, "count": r.1, "processingFee": round2(r.2)
        })).collect::<Vec<_>>(),
    })))
}

async fn get_udi_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let by_auth: Vec<(String, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT authority,
               COUNT(*),
               COUNT(*) FILTER (WHERE expires_at IS NOT NULL AND expires_at < NOW()),
               COUNT(*) FILTER (WHERE expires_at IS NOT NULL AND expires_at >= NOW() AND expires_at <= NOW() + INTERVAL '90 days')
        FROM erp.udi_records
        WHERE company_code = $1
        GROUP BY authority
        ORDER BY authority ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (label_print_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.udi_label_prints")
        .fetch_one(&state.pool)
        .await?;

    let total_records: i64 = by_auth.iter().map(|r| r.1).sum();
    let expired_count: i64 = by_auth.iter().map(|r| r.2).sum();
    let expiring_90d_count: i64 = by_auth.iter().map(|r| r.3).sum();

    Ok(Json(json!({
        "companyCode": cc,
        "totalRecords": total_records,
        "expiredCount": expired_count,
        "expiring90dCount": expiring_90d_count,
        "labelPrintCount": label_print_count,
        "byAuthority": by_auth.into_iter().map(|r| json!({
            "authority": r.0, "count": r.1, "expiredCount": r.2, "expiring90dCount": r.3
        })).collect::<Vec<_>>(),
    })))
}
