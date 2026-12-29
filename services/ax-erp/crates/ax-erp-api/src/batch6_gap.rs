// Batch 6 Gap Closure (VF03 Tax Compliance Analytics, FI-018 Costing Summary, OX02 Multi-Entity Matrix)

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
        .route("/finance/tax-analytics", get(get_tax_analytics))
        .route("/costing/summary", get(get_costing_summary))
        .route("/org/entity-matrix", get(get_entity_matrix))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_tax_analytics(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(String, i64, i64, f64, f64, f64)> = sqlx::query_as(
        r#"
        SELECT country_code,
               COUNT(*) AS total_codes,
               COUNT(*) FILTER (WHERE is_active) AS active_codes,
               COALESCE(AVG(rate_pct), 0)::float8 AS avg_rate,
               COALESCE(MIN(rate_pct), 0)::float8 AS min_rate,
               COALESCE(MAX(rate_pct), 0)::float8 AS max_rate
        FROM erp.tax_code_mappings
        WHERE company_code = $1
        GROUP BY country_code
        ORDER BY country_code ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (inv_count, inv_total): (i64, f64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(total_amount), 0)::float8 FROM erp.invoices WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (so_count, po_count): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*) FROM erp.sales_orders WHERE company_code = $1),
            (SELECT COUNT(*) FROM erp.purchase_orders WHERE company_code = $1)
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "countryCode": r.0,
                "totalCodes": r.1,
                "activeCodes": r.2,
                "avgRatePct": round2(r.3),
                "minRatePct": round2(r.4),
                "maxRatePct": round2(r.5),
            })
        })
        .collect();

    Ok(Json(json!({
        "companyCode": cc,
        "invoiceCount": inv_count,
        "invoiceTotal": round2(inv_total),
        "salesOrderCount": so_count,
        "purchaseOrderCount": po_count,
        "byCountry": items,
    })))
}

async fn get_costing_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (run_count, total_mat, total_lab, total_oh, total_cost): (i64, f64, f64, f64, f64) =
        sqlx::query_as(
            r#"
            SELECT COUNT(*),
                   COALESCE(SUM(total_material_cost), 0)::float8,
                   COALESCE(SUM(total_labor_cost), 0)::float8,
                   COALESCE(SUM(total_overhead_cost), 0)::float8,
                   COALESCE(SUM(total_cost), 0)::float8
            FROM erp.cost_runs
            WHERE company_code = $1
            "#,
        )
        .bind(&cc)
        .fetch_one(&state.pool)
        .await?;

    let (var_count, price_var, usage_var, total_var): (i64, f64, f64, f64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COALESCE(SUM(price_variance), 0)::float8,
               COALESCE(SUM(usage_variance), 0)::float8,
               COALESCE(SUM(total_variance), 0)::float8
        FROM erp.cost_variances
        WHERE company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (std_count, ack_count): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*) FROM erp.cost_std WHERE company_code = $1),
            (SELECT COUNT(*) FROM erp.cost_anomaly_acks WHERE company_code = $1)
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let alloc_rows: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT allocation_basis, COUNT(*), COALESCE(SUM(pool_overhead), 0)::float8
        FROM erp.cost_allocations
        WHERE company_code = $1
        GROUP BY allocation_basis
        ORDER BY allocation_basis ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let by_basis: Vec<Value> = alloc_rows
        .into_iter()
        .map(|r| json!({ "basis": r.0, "count": r.1, "poolOverhead": round2(r.2) }))
        .collect();

    Ok(Json(json!({
        "companyCode": cc,
        "runCount": run_count,
        "stdCostCount": std_count,
        "ackCount": ack_count,
        "totalMaterialCost": round2(total_mat),
        "totalLaborCost": round2(total_lab),
        "totalOverheadCost": round2(total_oh),
        "totalCost": round2(total_cost),
        "varianceCount": var_count,
        "priceVariance": round2(price_var),
        "usageVariance": round2(usage_var),
        "totalVariance": round2(total_var),
        "unackedVarianceCount": (var_count - ack_count).max(0),
        "byAllocationBasis": by_basis,
    })))
}

async fn get_entity_matrix(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let companies: Vec<(String, String, String, String, String)> = sqlx::query_as(
        r#"
        SELECT company_code, company_name, country_code, currency, status
        FROM mdm.companies
        ORDER BY company_code ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let plants: Vec<(String, String, String, String)> = sqlx::query_as(
        r#"
        SELECT company_code, plant_code, plant_name, status
        FROM mdm.plants
        ORDER BY company_code ASC, plant_code ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let (ic_pair_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.intercompany_pairs")
        .fetch_one(&state.pool)
        .await?;

    let counts: Vec<(String, i64, i64, i64, i64)> = sqlx::query_as(
        r#"
        SELECT c.company_code,
               (SELECT COUNT(*) FROM erp.sales_orders so WHERE so.company_code = c.company_code) AS so_cnt,
               (SELECT COUNT(*) FROM erp.purchase_orders po WHERE po.company_code = c.company_code) AS po_cnt,
               (SELECT COUNT(*) FROM erp.journal_entries je WHERE je.company_code = c.company_code) AS je_cnt,
               (SELECT COUNT(*) FROM erp.warehouse_references wr WHERE wr.company_code = c.company_code) AS wh_cnt
        FROM (
            SELECT DISTINCT company_code FROM mdm.companies
            UNION
            SELECT DISTINCT company_code FROM erp.sales_orders
            UNION
            SELECT DISTINCT company_code FROM erp.purchase_orders
            UNION
            SELECT DISTINCT company_code FROM erp.journal_entries
        ) c
        ORDER BY c.company_code ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let entity_items: Vec<Value> = counts
        .into_iter()
        .map(|r| {
            let meta = companies.iter().find(|c| c.0 == r.0);
            let plant_list: Vec<Value> = plants
                .iter()
                .filter(|p| p.0 == r.0)
                .map(|p| json!({ "plantCode": p.1, "plantName": p.2, "status": p.3 }))
                .collect();
            json!({
                "companyCode": r.0,
                "companyName": meta.map(|m| m.1.clone()).unwrap_or_else(|| format!("{} (ERP)", r.0)),
                "countryCode": meta.map(|m| m.2.clone()).unwrap_or_else(|| "-".to_string()),
                "currency": meta.map(|m| m.3.clone()).unwrap_or_else(|| "KRW".to_string()),
                "status": meta.map(|m| m.4.clone()).unwrap_or_else(|| "ACTIVE".to_string()),
                "plantCount": plant_list.len(),
                "plants": plant_list,
                "salesOrderCount": r.1,
                "purchaseOrderCount": r.2,
                "journalEntryCount": r.3,
                "warehouseCount": r.4,
            })
        })
        .collect();

    Ok(Json(json!({
        "companyCount": entity_items.len(),
        "totalPlantCount": plants.len(),
        "intercompanyPairCount": ic_pair_count,
        "entities": entity_items,
    })))
}
