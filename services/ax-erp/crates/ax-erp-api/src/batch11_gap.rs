// Batch 11 Gap Closure (VL10B Transfer Lane Summary, CO01 Production Order Status, VA01/VA21 Sales Status Summary)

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
        .route("/logistics/transfer-lane-summary", get(get_transfer_lane_summary))
        .route("/production/order-status-summary", get(get_production_order_status_summary))
        .route("/sales/order-status-summary", get(get_sales_order_status_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_transfer_lane_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let lanes: Vec<(String, String, i64, f64, i64)> = sqlx::query_as(
        r#"
        SELECT from_plant_code,
               to_plant_code,
               COUNT(*),
               COALESCE(SUM(qty), 0)::float8,
               COUNT(*) FILTER (WHERE status = 'IN_TRANSIT')
        FROM erp.transfer_orders
        WHERE company_code = $1
        GROUP BY from_plant_code, to_plant_code
        ORDER BY COUNT(*) DESC, from_plant_code ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (ic_count, ic_qty, ic_value): (i64, f64, f64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COALESCE(SUM(qty), 0)::float8,
               COALESCE(SUM(qty * unit_price), 0)::float8
        FROM erp.intercompany_pairs
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let total_orders: i64 = lanes.iter().map(|r| r.2).sum();
    let total_qty: f64 = lanes.iter().map(|r| r.3).sum();
    let in_transit: i64 = lanes.iter().map(|r| r.4).sum();

    Ok(Json(json!({
        "companyCode": cc,
        "totalOrders": total_orders,
        "totalQty": round2(total_qty),
        "inTransitCount": in_transit,
        "intercompanyPairCount": ic_count,
        "intercompanyQty": round2(ic_qty),
        "intercompanyValue": round2(ic_value),
        "lanes": lanes.into_iter().map(|r| json!({
            "fromPlant": r.0,
            "toPlant": r.1,
            "orderCount": r.2,
            "totalQty": round2(r.3),
            "inTransitCount": r.4,
        })).collect::<Vec<_>>(),
    })))
}

async fn get_production_order_status_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(String, i64, f64, f64, f64)> = sqlx::query_as(
        r#"
        SELECT status,
               COUNT(*),
               COALESCE(SUM(planned_qty), 0)::float8,
               COALESCE(SUM(completed_qty), 0)::float8,
               COALESCE(SUM(scrap_qty), 0)::float8
        FROM erp.production_orders
        WHERE company_code = $1
        GROUP BY status
        ORDER BY status ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let total_orders: i64 = rows.iter().map(|r| r.1).sum();
    let total_planned: f64 = rows.iter().map(|r| r.2).sum();
    let total_completed: f64 = rows.iter().map(|r| r.3).sum();
    let total_scrap: f64 = rows.iter().map(|r| r.4).sum();
    let completion_pct = if total_planned > 0.0 {
        round2((total_completed / total_planned) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "totalOrders": total_orders,
        "totalPlannedQty": round2(total_planned),
        "totalCompletedQty": round2(total_completed),
        "totalScrapQty": round2(total_scrap),
        "completionPct": completion_pct,
        "byStatus": rows.into_iter().map(|r| json!({
            "status": r.0,
            "count": r.1,
            "plannedQty": round2(r.2),
            "completedQty": round2(r.3),
            "scrapQty": round2(r.4),
        })).collect::<Vec<_>>(),
    })))
}

async fn get_sales_order_status_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let so_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*) FROM erp.sales_orders WHERE company_code = $1 GROUP BY status ORDER BY status ASC",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let quote_rows: Vec<(String, i64, f64)> = sqlx::query_as(
        "SELECT status, COUNT(*), COALESCE(SUM(total_amount), 0)::float8 FROM erp.sales_quotes WHERE company_code = $1 GROUP BY status ORDER BY status ASC",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let total_so: i64 = so_rows.iter().map(|r| r.1).sum();
    let total_quotes: i64 = quote_rows.iter().map(|r| r.1).sum();

    Ok(Json(json!({
        "companyCode": cc,
        "totalSalesOrders": total_so,
        "totalQuotes": total_quotes,
        "salesOrdersByStatus": so_rows.into_iter().map(|r| json!({ "status": r.0, "count": r.1 })).collect::<Vec<_>>(),
        "quotesByStatus": quote_rows.into_iter().map(|r| json!({ "status": r.0, "count": r.1, "totalAmount": round2(r.2) })).collect::<Vec<_>>(),
    })))
}
