// Batch 7 Gap Closure (FI-001 GL Control Summary, LE-001 FIFO Queue & Reservation Summary)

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
        .route("/finance/gl-control-summary", get(get_gl_control_summary))
        .route("/logistics/fifo-summary", get(get_fifo_summary))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn get_gl_control_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let (entry_count, posted_count, reversal_count): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE status = 'POSTED'),
               COUNT(*) FILTER (WHERE reverses_entry_id IS NOT NULL)
        FROM erp.journal_entries
        WHERE company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (total_debit, total_credit): (f64, f64) = sqlx::query_as(
        r#"
        SELECT COALESCE(SUM(l.debit), 0)::float8,
               COALESCE(SUM(l.credit), 0)::float8
        FROM erp.journal_entry_lines l
        JOIN erp.journal_entries je ON je.id = l.journal_entry_id
        WHERE je.company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (closed_period_count, pending_reopen_count): (i64, i64) = sqlx::query_as(
        r#"
        SELECT
            (SELECT COUNT(*) FROM erp.fiscal_period_closes WHERE company_code = $1),
            (SELECT COUNT(*) FROM erp.period_reopen_requests WHERE company_code = $1 AND status = 'PENDING')
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let latest_closed: Option<(String,)> = sqlx::query_as(
        "SELECT period_key FROM erp.fiscal_period_closes WHERE company_code = $1 ORDER BY period_key DESC LIMIT 1",
    )
    .bind(&cc)
    .fetch_optional(&state.pool)
    .await?;

    let diff = round2(total_debit - total_credit);

    Ok(Json(json!({
        "companyCode": cc,
        "entryCount": entry_count,
        "postedCount": posted_count,
        "reversalCount": reversal_count,
        "totalDebit": round2(total_debit),
        "totalCredit": round2(total_credit),
        "balanceDiff": diff,
        "isBalanced": diff.abs() < 0.01,
        "closedPeriodCount": closed_period_count,
        "pendingReopenCount": pending_reopen_count,
        "latestClosedPeriod": latest_closed.map(|r| r.0),
    })))
}

async fn get_fifo_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (lot_count, total_initial, total_remaining): (i64, f64, f64) = sqlx::query_as(
        r#"
        SELECT COUNT(*),
               COALESCE(SUM(initial_qty), 0)::float8,
               COALESCE(SUM(remaining_qty), 0)::float8
        FROM erp.lots
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let (tx_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.inventory_tx")
        .fetch_one(&state.pool)
        .await?;

    let res_by_status: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*) FROM erp.shipment_line_lot_reservations GROUP BY status ORDER BY status ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let fifo_queue: Vec<(String, String, f64, f64, String)> = sqlx::query_as(
        r#"
        SELECT lot_no, warehouse_code, initial_qty::float8, remaining_qty::float8,
               TO_CHAR(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
        FROM erp.lots
        WHERE remaining_qty > 0
        ORDER BY received_at ASC, id ASC
        LIMIT 5
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let depletion_pct = if total_initial > 0.0 {
        round2(((total_initial - total_remaining) / total_initial) * 100.0)
    } else {
        0.0
    };

    Ok(Json(json!({
        "lotCount": lot_count,
        "totalInitialQty": round2(total_initial),
        "totalRemainingQty": round2(total_remaining),
        "depletionPct": depletion_pct,
        "inventoryTxCount": tx_count,
        "reservationsByStatus": res_by_status.into_iter().map(|r| json!({ "status": r.0, "count": r.1 })).collect::<Vec<_>>(),
        "fifoQueue": fifo_queue.into_iter().map(|r| json!({
            "lotNo": r.0,
            "warehouseCode": r.1,
            "initialQty": round2(r.2),
            "remainingQty": round2(r.3),
            "receivedDate": r.4,
        })).collect::<Vec<_>>(),
    })))
}
