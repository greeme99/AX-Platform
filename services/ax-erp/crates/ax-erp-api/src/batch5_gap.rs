// Batch 5 Gap Closure (MCTA Channel Analytics, QA01I/P Inspection FPY Summary, AUT10 Trace Summary)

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
        .route("/sales/channel-analytics", get(get_channel_analytics))
        .route("/quality/inspection-summary", get(get_inspection_summary))
        .route("/trace/summary", get(get_trace_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_channel_analytics(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(String, i64, i64, f64)> = sqlx::query_as(
        r#"
        SELECT COALESCE(so.channel, 'B2B_CRM') AS channel,
               COUNT(DISTINCT so.id) AS order_count,
               COUNT(DISTINCT so.id) FILTER (WHERE so.status = 'ISSUED') AS issued_count,
               COALESCE(SUM(sol.quantity * sol.unit_price), 0)::float8 AS total_amount
        FROM erp.sales_orders so
        LEFT JOIN erp.sales_order_lines sol ON sol.sales_order_id = so.id
        WHERE so.company_code = $1
        GROUP BY COALESCE(so.channel, 'B2B_CRM')
        ORDER BY total_amount DESC, order_count DESC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let avg_amt = if r.1 > 0 { round2(r.3 / r.1 as f64) } else { 0.0 };
            json!({
                "channel": r.0,
                "orderCount": r.1,
                "issuedCount": r.2,
                "totalAmount": round2(r.3),
                "avgOrderAmount": avg_amt,
            })
        })
        .collect();

    Ok(Json(json!({ "companyCode": cc, "items": items })))
}

async fn get_inspection_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, i64, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT inspection_type,
               COUNT(*) AS total_cnt,
               COUNT(*) FILTER (WHERE verdict = 'PASS') AS pass_cnt,
               COUNT(*) FILTER (WHERE verdict = 'HOLD') AS hold_cnt,
               COUNT(*) FILTER (WHERE verdict = 'FAIL') AS fail_cnt
        FROM erp.quality_inspections
        GROUP BY inspection_type
        ORDER BY inspection_type ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let sources: Vec<(String, i64)> = sqlx::query_as(
        "SELECT source, COUNT(*) FROM erp.quality_inspections GROUP BY source ORDER BY COUNT(*) DESC",
    )
    .fetch_all(&state.pool)
    .await?;

    let mut total_all = 0i64;
    let mut pass_all = 0i64;

    let by_type: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            total_all += r.1;
            pass_all += r.2;
            let fpy = if r.1 > 0 { round2((r.2 as f64 / r.1 as f64) * 100.0) } else { 0.0 };
            json!({
                "inspectionType": r.0,
                "total": r.1,
                "pass": r.2,
                "hold": r.3,
                "fail": r.4,
                "fpyPct": fpy,
            })
        })
        .collect();

    let overall_fpy = if total_all > 0 {
        round2((pass_all as f64 / total_all as f64) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "totalInspections": total_all,
        "passCount": pass_all,
        "overallFpyPct": overall_fpy,
        "byType": by_type,
        "bySource": sources.into_iter().map(|s| json!({ "source": s.0, "count": s.1 })).collect::<Vec<_>>(),
    })))
}

async fn get_trace_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (lot_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.lots")
        .fetch_one(&state.pool)
        .await?;
    let (udi_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.udi_records WHERE company_code = $1")
            .bind(&cc)
            .fetch_one(&state.pool)
            .await?;
    let (audit_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.audit_logs WHERE company_code = $1")
            .bind(&cc)
            .fetch_one(&state.pool)
            .await?;
    let recent_lots: Vec<(String, String, f64)> = sqlx::query_as(
        "SELECT lot_no, warehouse_code, remaining_qty::float8 FROM erp.lots ORDER BY received_at DESC LIMIT 6",
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "lotCount": lot_count,
        "udiCount": udi_count,
        "auditCount": audit_count,
        "recentLots": recent_lots.into_iter().map(|r| json!({
            "lotNo": r.0, "warehouseCode": r.1, "remainingQty": round2(r.2)
        })).collect::<Vec<_>>(),
    })))
}
