// Batch 17 Final Benchmark Excellence Gate:
// Real-SQL 10-point cross-domain integrity & governance check covering every remaining benchmark domain
// (VF03, OX02, ME51N/ME31K, AUT10, VA01/VA21, LE-001, VL10B, MCE1, MD61, ME2O)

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
    Router::new().route(
        "/system/benchmark-integrity-gate",
        get(get_benchmark_integrity_gate),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

async fn get_benchmark_integrity_gate(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());

    let (tax_active,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.tax_code_mappings WHERE company_code = $1 AND is_active",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (company_cnt,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM mdm.companies")
        .fetch_one(&state.pool)
        .await?;

    let (pr_draft_cnt,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.purchase_requests WHERE company_code = $1 AND status = 'DRAFT'",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (lot_udi_ready,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.udi_records WHERE company_code = $1 AND lot_no IS NOT NULL",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (so_issued_cnt,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.sales_orders WHERE company_code = $1 AND status = 'ISSUED'",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (neg_lot_cnt,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.lots WHERE remaining_qty < 0")
            .fetch_one(&state.pool)
            .await?;

    let (in_transit_cnt,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.transfer_orders WHERE company_code = $1 AND status = 'IN_TRANSIT'",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (po_over_recv_cnt,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.purchase_order_lines WHERE received_qty > ordered_qty",
    )
    .fetch_one(&state.pool)
    .await?;

    let (sop_cnt,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.demand_forecasts WHERE company_code = $1")
            .bind(&cc)
            .fetch_one(&state.pool)
            .await?;

    let (sub_unsettled_cnt,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.subcontract_orders WHERE company_code = $1 AND status <> 'SETTLED'",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let checks = vec![
        json!({ "id": "fi_vat", "tcode": "VF03", "label": "활성 세금코드", "rule": ">= 1", "value": tax_active, "pass": tax_active >= 1 }),
        json!({ "id": "pl_multi", "tcode": "OX02", "label": "마스터 법인 수", "rule": ">= 1", "value": company_cnt, "pass": company_cnt >= 1 }),
        json!({ "id": "mm_prpo", "tcode": "ME51N/ME31K", "label": "미전환 PR(DRAFT)", "rule": "<= 10", "value": pr_draft_cnt, "pass": pr_draft_cnt <= 10 }),
        json!({ "id": "qm_trace", "tcode": "AUT10", "label": "LOT 연계 UDI", "rule": ">= 1", "value": lot_udi_ready, "pass": lot_udi_ready >= 1 }),
        json!({ "id": "sd_order", "tcode": "VA01/VA21", "label": "출고완료 수주", "rule": ">= 1", "value": so_issued_cnt, "pass": so_issued_cnt >= 1 }),
        json!({ "id": "le_fifo", "tcode": "LE-001", "label": "음수 재고 LOT", "rule": "== 0", "value": neg_lot_cnt, "pass": neg_lot_cnt == 0 }),
        json!({ "id": "le_transfer", "tcode": "VL10B", "label": "운송중(IN_TRANSIT)", "rule": "<= 10", "value": in_transit_cnt, "pass": in_transit_cnt <= 10 }),
        json!({ "id": "mm_analytics", "tcode": "MCE1", "label": "과입고 PO라인", "rule": "== 0", "value": po_over_recv_cnt, "pass": po_over_recv_cnt == 0 }),
        json!({ "id": "pp_sop", "tcode": "MD61", "label": "S&OP 예측 건수", "rule": ">= 1", "value": sop_cnt, "pass": sop_cnt >= 1 }),
        json!({ "id": "pp_sub", "tcode": "ME2O", "label": "미정산 외주 오더", "rule": "<= 10", "value": sub_unsettled_cnt, "pass": sub_unsettled_cnt <= 10 }),
    ];

    let passed = checks
        .iter()
        .filter(|c| c.get("pass").and_then(|v| v.as_bool()) == Some(true))
        .count();

    Ok(Json(json!({
        "companyCode": cc,
        "totalChecks": checks.len(),
        "passedChecks": passed,
        "allPassed": passed == checks.len(),
        "checks": checks,
    })))
}
