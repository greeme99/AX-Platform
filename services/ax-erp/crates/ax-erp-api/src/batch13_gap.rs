// Batch 13 Gap Closure (MCTA Channel Monthly Health, QA01I/P Source Matrix, ME51N/ME31K PR/PO Approval & Contract Health)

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
        .route("/sales/channel-health", get(get_channel_health))
        .route("/quality/inspection-source-matrix", get(get_inspection_source_matrix))
        .route("/procurement/pr-po-health", get(get_pr_po_health))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_channel_health(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT COALESCE(TO_CHAR(COALESCE(so.ordered_at, so.created_at) AT TIME ZONE 'UTC', 'YYYY-MM'), 'UNKNOWN') AS ym,
               COUNT(DISTINCT so.id) AS order_cnt,
               COALESCE(SUM(sol.quantity * sol.unit_price), 0)::float8 AS rev
        FROM erp.sales_orders so
        LEFT JOIN erp.sales_order_lines sol ON sol.sales_order_id = so.id
        WHERE so.company_code = $1
        GROUP BY ym
        ORDER BY ym ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (quote_cnt, accepted_cnt): (i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE status = 'ACCEPTED')
        FROM erp.sales_quotes
        WHERE company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let conversion_pct = if quote_cnt > 0 {
        round2((accepted_cnt as f64 / quote_cnt as f64) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "quoteCount": quote_cnt,
        "acceptedQuoteCount": accepted_cnt,
        "quoteConversionPct": conversion_pct,
        "byMonth": rows.into_iter().map(|r| json!({
            "periodKey": r.0,
            "orderCount": r.1,
            "revenue": round2(r.2),
        })).collect::<Vec<_>>(),
    })))
}

async fn get_inspection_source_matrix(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, String, i64, i64, f64)> = sqlx::query_as(
        r#"
        SELECT inspection_type,
               source,
               COUNT(*) AS total_cnt,
               COUNT(*) FILTER (WHERE verdict = 'PASS') AS pass_cnt,
               COALESCE(SUM(defect_qty), 0)::float8 AS defect_qty
        FROM erp.quality_inspections
        GROUP BY inspection_type, source
        ORDER BY inspection_type ASC, source ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let cells: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let fpy = if r.2 > 0 {
                round2((r.3 as f64 / r.2 as f64) * 100.0)
            } else {
                0.0
            };
            json!({
                "inspectionType": r.0,
                "source": r.1,
                "total": r.2,
                "pass": r.3,
                "fpyPct": fpy,
                "defectQty": round2(r.4),
            })
        })
        .collect();

    Ok(Json(json!({ "cells": cells })))
}

async fn get_pr_po_health(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let pr_by_status: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*) FROM erp.purchase_requests WHERE company_code = $1 GROUP BY status ORDER BY status ASC",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let po_by_approval: Vec<(String, i64)> = sqlx::query_as(
        "SELECT COALESCE(approval_status, 'NONE'), COUNT(*) FROM erp.purchase_orders WHERE company_code = $1 GROUP BY COALESCE(approval_status, 'NONE') ORDER BY 1 ASC",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (contract_total, contract_active): (i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE valid_from <= CURRENT_DATE AND valid_to >= CURRENT_DATE)
        FROM erp.contract_price_windows
        WHERE company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "contractWindowTotal": contract_total,
        "contractWindowActive": contract_active,
        "prByStatus": pr_by_status.into_iter().map(|r| json!({ "status": r.0, "count": r.1 })).collect::<Vec<_>>(),
        "poByApproval": po_by_approval.into_iter().map(|r| json!({ "approvalStatus": r.0, "count": r.1 })).collect::<Vec<_>>(),
    })))
}
