// Wave U (SAP S/4HANA): Bank Statement Transactions (FF67) & Auto-Matching
// Wave V (Younglimwon K-System Ace): Purchase Price Variance (PPV) & Std Cost Revision Simulator
// Wave W (Douzone UX): Alert Center Read/Snooze State Persistence
// Wave X (Bizentro UniERP): Intercompany Balance Reconciliation & Consolidated Cashflow

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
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
        // Wave U
        .route("/finance/bank-tx", get(list_bank_tx).post(create_bank_tx))
        .route("/finance/bank-match", post(match_bank_tx))
        // Wave V
        .route("/costing/ppv", get(ppv_report))
        .route("/costing/std-revise-simulate", post(std_revise_simulate))
        // Wave W
        .route("/dashboard/alert-states", get(list_alert_states).post(upsert_alert_state))
        // Wave X
        .route("/finance/ic-reconcile", get(ic_reconcile))
        .route("/finance/consolidated-cashflow", get(consolidated_cashflow))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

// ---------- Wave U: Bank Transactions & Auto-Matching ----------

async fn list_bank_tx(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(
        Uuid, String, String, String, String, Decimal, String, Option<String>,
        String, Option<String>, Option<Uuid>, DateTime<Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT id, company_code, bank_account, tx_no, tx_type, amount, currency,
               counterparty, match_status, matched_entry_type, matched_entry_id, tx_date
        FROM erp.bank_transactions
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY tx_date DESC, created_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "bankAccount": r.2, "txNo": r.3,
            "txType": r.4, "amount": r.5, "currency": r.6, "counterparty": r.7,
            "matchStatus": r.8, "matchedEntryType": r.9, "matchedEntryId": r.10,
            "txDate": r.11,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateBankTxDto {
    company_code: Option<String>,
    bank_account: Option<String>,
    tx_type: String,
    amount: Decimal,
    currency: Option<String>,
    counterparty: Option<String>,
}

async fn create_bank_tx(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateBankTxDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let tx_type = dto.tx_type.trim().to_ascii_uppercase();
    if tx_type != "DEPOSIT" && tx_type != "WITHDRAW" {
        return Err(AppError::bad_request("txType은 DEPOSIT 또는 WITHDRAW여야 합니다"));
    }
    if dto.amount <= Decimal::ZERO {
        return Err(AppError::bad_request("거래 금액은 0보다 커야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let acct = dto.bank_account.unwrap_or_else(|| "KR-MAIN-01".to_string());
    let cur = dto.currency.unwrap_or_else(|| "KRW".to_string());
    let id = Uuid::now_v7();
    let hex = id.simple().to_string();
    let tx_no = format!("BNK-{}-{}", Utc::now().format("%Y%m%d"), hex[24..].to_ascii_uppercase());

    sqlx::query(
        r#"
        INSERT INTO erp.bank_transactions
            (id, company_code, bank_account, tx_no, tx_type, amount, currency, counterparty)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(&acct)
    .bind(&tx_no)
    .bind(&tx_type)
    .bind(dto.amount)
    .bind(&cur)
    .bind(&dto.counterparty)
    .execute(&state.pool)
    .await?;

    // Suggest same-amount OPEN AR (for DEPOSIT) or AP (for WITHDRAW) candidate
    let candidate_id: Option<(Uuid,)> = if tx_type == "DEPOSIT" {
        sqlx::query_as("SELECT id FROM erp.ar_entries WHERE status = 'OPEN' AND amount = $1 ORDER BY created_at ASC LIMIT 1")
            .bind(dto.amount)
            .fetch_optional(&state.pool)
            .await?
    } else {
        sqlx::query_as("SELECT id FROM erp.ap_entries WHERE status = 'OPEN' AND amount = $1 ORDER BY created_at ASC LIMIT 1")
            .bind(dto.amount)
            .fetch_optional(&state.pool)
            .await?
    };

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "bank_transactions", &tx_no, &tx_type, None,
        Some(json!({"amount": dto.amount, "currency": cur, "counterparty": dto.counterparty})),
        actor_sub,
    ).await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "txNo": tx_no,
            "companyCode": cc,
            "txType": tx_type,
            "amount": dto.amount,
            "currency": cur,
            "matchStatus": "UNMATCHED",
            "suggestedEntryType": if tx_type == "DEPOSIT" { "AR" } else { "AP" },
            "suggestedEntryId": candidate_id.map(|r| r.0),
        })),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MatchBankTxDto {
    bank_tx_id: Uuid,
    entry_type: String,
    entry_id: Uuid,
}

async fn match_bank_tx(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<MatchBankTxDto>,
) -> Result<Json<Value>, AppError> {
    let et = dto.entry_type.trim().to_ascii_uppercase();
    if et != "AR" && et != "AP" {
        return Err(AppError::bad_request("entryType은 AR 또는 AP여야 합니다"));
    }
    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT company_code, tx_no, match_status FROM erp.bank_transactions WHERE id = $1",
    )
    .bind(dto.bank_tx_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((cc, tx_no, status)) = row else {
        return Err(AppError::not_found("은행 거래를 찾을 수 없습니다"));
    };
    if status == "MATCHED" {
        return Err(AppError::conflict("Already matched", "이미 매칭 완료된 은행 거래입니다"));
    }
    sqlx::query(
        r#"
        UPDATE erp.bank_transactions
        SET match_status = 'MATCHED', matched_entry_type = $2, matched_entry_id = $3, matched_at = NOW()
        WHERE id = $1
        "#,
    )
    .bind(dto.bank_tx_id)
    .bind(&et)
    .bind(dto.entry_id)
    .execute(&state.pool)
    .await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "bank_transactions", &tx_no, "MATCHED", None,
        Some(json!({"entryType": et, "entryId": dto.entry_id})),
        actor_sub,
    ).await;

    Ok(Json(json!({
        "id": dto.bank_tx_id,
        "txNo": tx_no,
        "matchStatus": "MATCHED",
        "matchedEntryType": et,
        "matchedEntryId": dto.entry_id,
    })))
}

// ---------- Wave V: PPV & Std Cost Revision Simulator ----------

async fn ppv_report(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(String, String, Decimal, Decimal, Decimal)> = sqlx::query_as(
        r#"
        SELECT po.po_no,
               COALESCE(ir.item_code, pol.item_id::text) AS item_code,
               pol.ordered_qty,
               pol.unit_price,
               COALESCE((
                   SELECT cs.total_std_cost FROM erp.cost_std cs
                   WHERE cs.item_id = pol.item_id
                   ORDER BY cs.created_at DESC LIMIT 1
               ), pol.unit_price) AS std_cost
        FROM erp.purchase_order_lines pol
        JOIN erp.purchase_orders po ON po.id = pol.purchase_order_id
        LEFT JOIN erp.item_references ir ON ir.item_id = pol.item_id
        WHERE ($1::text IS NULL OR po.company_code = $1)
        ORDER BY po.created_at DESC
        LIMIT 50
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    let mut total_ppv = Decimal::ZERO;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(po_no, item_code, qty, actual_price, std_cost)| {
            let unit_var = (actual_price - std_cost).round_dp(2);
            let ppv = (unit_var * qty).round_dp(2);
            total_ppv += ppv;
            json!({
                "poNo": po_no,
                "itemCode": item_code,
                "orderedQty": qty,
                "actualUnitPrice": actual_price,
                "stdUnitCost": std_cost,
                "unitVariance": unit_var,
                "ppvAmount": ppv,
            })
        })
        .collect();

    Ok(Json(json!({
        "count": items.len(),
        "totalPpv": total_ppv.round_dp(2),
        "items": items,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StdReviseDto {
    current_std_cost: Decimal,
    price_change_pct: Decimal,
    annual_qty: Option<Decimal>,
}

async fn std_revise_simulate(Json(dto): Json<StdReviseDto>) -> Result<Json<Value>, AppError> {
    if dto.current_std_cost < Decimal::ZERO {
        return Err(AppError::bad_request("현재 표준원가는 0 이상이어야 합니다"));
    }
    let qty = dto.annual_qty.unwrap_or(Decimal::ONE);
    let factor = Decimal::ONE + (dto.price_change_pct / Decimal::from(100));
    let revised = (dto.current_std_cost * factor).round_dp(2);
    let unit_delta = (revised - dto.current_std_cost).round_dp(2);
    let annual_impact = (unit_delta * qty).round_dp(2);

    Ok(Json(json!({
        "currentStdCost": dto.current_std_cost.round_dp(2),
        "priceChangePct": dto.price_change_pct,
        "revisedStdCost": revised,
        "unitDelta": unit_delta,
        "annualQty": qty,
        "annualImpact": annual_impact,
    })))
}

// ---------- Wave W: Alert Center Read/Snooze States ----------

async fn list_alert_states(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(String, String, String, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT alert_key, company_code, state, actor_sub, updated_at
        FROM erp.alert_ack_states
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY updated_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "alertKey": r.0, "companyCode": r.1, "state": r.2, "actor": r.3, "updatedAt": r.4,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertAlertStateDto {
    alert_key: String,
    company_code: Option<String>,
    state: String,
}

async fn upsert_alert_state(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<UpsertAlertStateDto>,
) -> Result<Json<Value>, AppError> {
    let st = dto.state.trim().to_ascii_uppercase();
    if st != "OPEN" && st != "ACK" && st != "SNOOZE" {
        return Err(AppError::bad_request("state는 OPEN, ACK, SNOOZE 중 하나여야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.clone()).unwrap_or_else(|| "system".to_string());

    sqlx::query(
        r#"
        INSERT INTO erp.alert_ack_states (id, alert_key, company_code, state, actor_sub, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (alert_key) DO UPDATE SET
            state = EXCLUDED.state,
            actor_sub = EXCLUDED.actor_sub,
            updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.alert_key.trim())
    .bind(&cc)
    .bind(&st)
    .bind(&actor_sub)
    .execute(&state.pool)
    .await?;

    Ok(Json(json!({
        "alertKey": dto.alert_key.trim(),
        "companyCode": cc,
        "state": st,
        "actor": actor_sub,
    })))
}

// ---------- Wave X: Intercompany Reconcile & Consolidated Cashflow ----------

async fn ic_reconcile(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (gross_total, pair_count): (Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(qty * unit_price), 0), COUNT(*) FROM erp.intercompany_pairs",
    )
    .fetch_one(&state.pool)
    .await?;
    let (eliminated_total, elim_count): (Decimal, i64) = sqlx::query_as(
        "SELECT COALESCE(SUM(eliminated_amount), 0), COUNT(*) FROM erp.ic_eliminations WHERE status = 'POSTED'",
    )
    .fetch_one(&state.pool)
    .await?;
    let uneliminated = (gross_total - eliminated_total).round_dp(2);

    Ok(Json(json!({
        "pairCount": pair_count,
        "eliminationCount": elim_count,
        "grossIntercompanyAmount": gross_total.round_dp(2),
        "eliminatedAmount": eliminated_total.round_dp(2),
        "uneliminatedBalance": uneliminated,
        "balanced": (gross_total.round_dp(2) - eliminated_total.round_dp(2)) == uneliminated,
    })))
}

async fn consolidated_cashflow(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let (ar_inflow,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(cleared_amount), 0) FROM erp.ar_ap_clearings WHERE entry_type = 'AR' AND ($1::text IS NULL OR company_code = $1)",
    )
    .bind(cc)
    .fetch_one(&state.pool)
    .await?;
    let (ap_outflow,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(cleared_amount), 0) FROM erp.ar_ap_clearings WHERE entry_type = 'AP' AND ($1::text IS NULL OR company_code = $1)",
    )
    .bind(cc)
    .fetch_one(&state.pool)
    .await?;
    let (bank_deposit,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(amount), 0) FROM erp.bank_transactions WHERE tx_type = 'DEPOSIT' AND ($1::text IS NULL OR company_code = $1)",
    )
    .bind(cc)
    .fetch_one(&state.pool)
    .await?;
    let (bank_withdraw,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(amount), 0) FROM erp.bank_transactions WHERE tx_type = 'WITHDRAW' AND ($1::text IS NULL OR company_code = $1)",
    )
    .bind(cc)
    .fetch_one(&state.pool)
    .await?;

    let net_operating = (ar_inflow - ap_outflow).round_dp(2);
    let net_bank = (bank_deposit - bank_withdraw).round_dp(2);

    Ok(Json(json!({
        "companyCode": cc.unwrap_or("ALL"),
        "arInflow": ar_inflow.round_dp(2),
        "apOutflow": ap_outflow.round_dp(2),
        "netOperatingCashflow": net_operating,
        "bankDeposit": bank_deposit.round_dp(2),
        "bankWithdraw": bank_withdraw.round_dp(2),
        "netBankCashflow": net_bank,
        "balanced": (ar_inflow - ap_outflow).round_dp(2) == net_operating && (bank_deposit - bank_withdraw).round_dp(2) == net_bank,
    })))
}
