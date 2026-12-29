// Batch 14 Gap Closure (QM02 CAPA Summary, PLM/PP ECO Summary, LE-005 RMA & Shipment Instruction Summary)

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
        .route("/quality/capa-summary", get(get_capa_summary))
        .route("/plm/eco-summary", get(get_eco_summary))
        .route("/logistics/rma-shipment-summary", get(get_rma_shipment_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_capa_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let by_status: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(status, 'OPEN'), COUNT(*) FROM erp.capa_actions GROUP BY 1 ORDER BY 1 ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let by_type: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(capa_type, 'CORRECTIVE'), COUNT(*) FROM erp.capa_actions GROUP BY 1 ORDER BY 1 ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let (overdue_count,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.capa_actions WHERE closed_at IS NULL AND due_at IS NOT NULL AND due_at < NOW()",
    )
    .fetch_one(&state.pool)
    .await?;

    let total: i64 = by_status.iter().map(|r| r.1).sum();

    Ok(Json(json!({
        "totalCapas": total,
        "overdueCount": overdue_count,
        "byStatus": by_status.into_iter().map(|r| json!({ "status": r.0, "count": r.1 })).collect::<Vec<_>>(),
        "byType": by_type.into_iter().map(|r| json!({ "capaType": r.0, "count": r.1 })).collect::<Vec<_>>(),
    })))
}

async fn get_eco_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let by_status: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(status, 'DRAFT'), COUNT(*) FROM erp.eco_requests GROUP BY 1 ORDER BY 1 ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let by_change_type: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(change_type, 'UPDATE'), COUNT(*) FROM erp.eco_requests GROUP BY 1 ORDER BY 1 ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let total: i64 = by_status.iter().map(|r| r.1).sum();

    Ok(Json(json!({
        "totalEcos": total,
        "byStatus": by_status.into_iter().map(|r| json!({ "status": r.0, "count": r.1 })).collect::<Vec<_>>(),
        "byChangeType": by_change_type.into_iter().map(|r| json!({ "changeType": r.0, "count": r.1 })).collect::<Vec<_>>(),
    })))
}

async fn get_rma_shipment_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rma_by_status: Vec<(String, i64, f64)> = sqlx::query_as(
        "SELECT COALESCE(status, 'REQUESTED'), COUNT(*), COALESCE(SUM(quantity), 0)::float8 FROM erp.sales_returns WHERE company_code = $1 GROUP BY 1 ORDER BY 1 ASC",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let si_by_status: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(status, 'ISSUED'), COUNT(*) FROM erp.shipment_instructions GROUP BY 1 ORDER BY 1 ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let total_rma: i64 = rma_by_status.iter().map(|r| r.1).sum();
    let total_rma_qty: f64 = rma_by_status.iter().map(|r| r.2).sum();
    let total_si: i64 = si_by_status.iter().map(|r| r.1).sum();

    Ok(Json(json!({
        "companyCode": cc,
        "totalReturns": total_rma,
        "totalReturnQty": round2(total_rma_qty),
        "totalShipmentInstructions": total_si,
        "returnsByStatus": rma_by_status.into_iter().map(|r| json!({
            "status": r.0, "count": r.1, "qty": round2(r.2)
        })).collect::<Vec<_>>(),
        "shipmentsByStatus": si_by_status.into_iter().map(|r| json!({
            "status": r.0, "count": r.1
        })).collect::<Vec<_>>(),
    })))
}
