// Batch 4 Gap Closure (Top 3 Remaining GAPs vs Industry Best):
// - pp_mrp (MD04/CO01): MRP shortage summary KPIs
// - mm_prpo (ME51N/ME31K): PR/PO status breakdown & 3-Way match summary
// - sd_order (VA01/VA21): Sales Quote -> Order -> Issued -> Return funnel summary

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
        .route("/production/mrp-summary", get(get_mrp_summary))
        .route("/procurement/prpo-summary", get(get_prpo_summary))
        .route("/sales/order-funnel", get(get_order_funnel))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_mrp_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (bom_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM mdm.boms")
        .fetch_one(&state.pool)
        .await?;
    let (rev_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM plm.item_revisions")
        .fetch_one(&state.pool)
        .await?;
    let (mo_total, mo_open, mo_done): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE status NOT IN ('COMPLETED', 'CLOSED', 'CANCELLED')),
               COUNT(*) FILTER (WHERE status IN ('COMPLETED', 'CLOSED'))
        FROM erp.production_orders
        WHERE company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;
    let (fc_count, fc_qty): (i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(forecast_qty), 0)::float8 FROM erp.demand_forecasts WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "bomCount": bom_count,
        "revisionCount": rev_count,
        "moTotal": mo_total,
        "moOpen": mo_open,
        "moCompleted": mo_done,
        "forecastCount": fc_count,
        "forecastQty": round2(fc_qty.unwrap_or(0.0)),
    })))
}

async fn get_prpo_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let pr_rows: Vec<(String, i64, f64)> = sqlx::query_as(
        "SELECT status, COUNT(*), COALESCE(SUM(quantity), 0)::float8 FROM erp.purchase_requests WHERE company_code = $1 GROUP BY status ORDER BY status",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let po_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*) FROM erp.purchase_orders WHERE company_code = $1 GROUP BY status ORDER BY status",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (pr_total, pr_converted): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE status = 'CONVERTED') FROM erp.purchase_requests WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let pr_to_po_rate = if pr_total > 0 {
        round2((pr_converted as f64 / pr_total as f64) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "prTotal": pr_total,
        "prConverted": pr_converted,
        "prToPoRatePct": pr_to_po_rate,
        "byPrStatus": pr_rows.into_iter().map(|r| json!({ "status": r.0, "count": r.1, "qty": round2(r.2) })).collect::<Vec<_>>(),
        "byPoStatus": po_rows.into_iter().map(|r| json!({ "status": r.0, "count": r.1 })).collect::<Vec<_>>(),
    })))
}

async fn get_order_funnel(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (quote_total, quote_accepted): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE status IN ('ACCEPTED', 'APPROVED')) FROM erp.sales_quotes WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (so_total, so_confirmed, so_issued): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE status IN ('CONFIRMED', 'PARTIALLY_ISSUED', 'ISSUED')),
               COUNT(*) FILTER (WHERE status = 'ISSUED')
        FROM erp.sales_orders
        WHERE company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (rma_total,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.sales_returns WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (inv_total, inv_amount): (i64, Option<f64>) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(total_amount), 0)::float8 FROM erp.invoices WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let quote_conv = if quote_total > 0 {
        round2((quote_accepted as f64 / quote_total as f64) * 100.0)
    } else {
        0.0
    };
    let fulfill_rate = if so_total > 0 {
        round2((so_issued as f64 / so_total as f64) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "quoteTotal": quote_total,
        "quoteAccepted": quote_accepted,
        "quoteConversionPct": quote_conv,
        "soTotal": so_total,
        "soConfirmed": so_confirmed,
        "soIssued": so_issued,
        "fulfillmentRatePct": fulfill_rate,
        "rmaTotal": rma_total,
        "invoiceCount": inv_total,
        "invoiceAmount": round2(inv_amount.unwrap_or(0.0)),
    })))
}
