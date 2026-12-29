// Wave E (SAP Sub-level): Auto-posting rules engine + multi-step approval lines
// Wave F (Younglimwon Sub-level): Labor hours aggregation, ending WIP valuation, subcontract orders
// Wave H (Bizentro Sub-level): FX revaluation report + RBAC matrix

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    platform_ext::{ensure_period_open, write_audit_log},
    AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        // Wave E
        .route("/finance/posting-rules", get(list_posting_rules).post(upsert_posting_rule))
        .route("/finance/auto-post", post(auto_post))
        .route("/system/approval-lines", get(list_approval_lines))
        .route("/system/approval-lines/resolve", get(resolve_approval_steps))
        // Wave F
        .route("/costing/labor-hours", get(list_labor_hours))
        .route("/costing/wip", get(list_wip).post(create_wip))
        .route("/production/subcontracts", get(list_subcontracts).post(create_subcontract))
        // Wave H
        .route("/finance/fx-revaluation", get(fx_revaluation))
        .route("/system/rbac-matrix", get(rbac_matrix))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FilterQuery {
    company_code: Option<String>,
    doc_type: Option<String>,
    amount: Option<Decimal>,
}

// ---------- Wave E: Auto-Posting Rules & Multi-Step Approval Lines ----------

async fn list_posting_rules(
    State(state): State<AppState>,
    Query(q): Query<FilterQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, String, Option<String>, bool)> = sqlx::query_as(
        r#"
        SELECT id, company_code, event_type, debit_account_code, credit_account_code, description, is_active
        FROM erp.posting_rules
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY company_code, event_type
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows.into_iter().map(|r| json!({
        "id": r.0, "companyCode": r.1, "eventType": r.2,
        "debitAccountCode": r.3, "creditAccountCode": r.4,
        "description": r.5, "isActive": r.6,
    })).collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertPostingRuleDto {
    company_code: Option<String>,
    event_type: String,
    debit_account_code: String,
    credit_account_code: String,
    description: Option<String>,
}

async fn upsert_posting_rule(
    State(state): State<AppState>,
    Json(dto): Json<UpsertPostingRuleDto>,
) -> Result<Json<Value>, AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let ev = dto.event_type.trim().to_uppercase();
    let id = Uuid::now_v7();
    let row: (Uuid,) = sqlx::query_as(
        r#"
        INSERT INTO erp.posting_rules (id, company_code, event_type, debit_account_code, credit_account_code, description)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (company_code, event_type)
        DO UPDATE SET debit_account_code = EXCLUDED.debit_account_code,
                      credit_account_code = EXCLUDED.credit_account_code,
                      description = EXCLUDED.description
        RETURNING id
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(&ev)
    .bind(&dto.debit_account_code)
    .bind(&dto.credit_account_code)
    .bind(&dto.description)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({ "id": row.0, "companyCode": cc, "eventType": ev })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AutoPostDto {
    company_code: Option<String>,
    plant_code: Option<String>,
    period_key: Option<String>,
    event_type: String,
    amount: Decimal,
    dry_run: Option<bool>,
    memo: Option<String>,
}

async fn auto_post(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<AutoPostDto>,
) -> Result<Json<Value>, AppError> {
    if dto.amount <= Decimal::ZERO {
        return Err(AppError::bad_request("분개 금액은 0보다 커야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let pc = dto.plant_code.unwrap_or_else(|| "P01".to_string());
    let pk = dto.period_key.unwrap_or_else(|| Utc::now().format("%Y-%m").to_string());
    let ev = dto.event_type.trim().to_uppercase();

    let rule: (String, String, Option<String>) = sqlx::query_as(
        r#"
        SELECT debit_account_code, credit_account_code, description
        FROM erp.posting_rules
        WHERE event_type = $1 AND is_active = TRUE
        ORDER BY CASE WHEN company_code = $2 THEN 0 ELSE 1 END
        LIMIT 1
        "#,
    )
    .bind(&ev)
    .bind(&cc)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("해당 eventType의 자동분개 룰이 없습니다"))?;

    let preview = json!({
        "dryRun": dto.dry_run.unwrap_or(false),
        "companyCode": cc,
        "periodKey": pk,
        "eventType": ev,
        "lines": [
            { "lineNo": 1, "accountCode": rule.0, "debit": dto.amount, "credit": 0, "memo": dto.memo.clone().or(rule.2.clone()) },
            { "lineNo": 2, "accountCode": rule.1, "debit": 0, "credit": dto.amount, "memo": dto.memo.clone().or(rule.2.clone()) },
        ],
    });

    if dto.dry_run.unwrap_or(false) {
        return Ok(Json(preview));
    }

    ensure_period_open(&state.pool, &cc, &pk).await?;
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str()).unwrap_or("system");
    let je_id = Uuid::now_v7();
    let entry_no = format!("JE-AUTO-{}", &je_id.to_string()[24..].to_uppercase());
    let desc = dto.memo.unwrap_or_else(|| rule.2.unwrap_or_else(|| format!("AUTO {ev}")));

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO erp.journal_entries
            (id, entry_no, company_code, plant_code, entry_date, period_key, currency, description, ref_type, ref_id, status, approval_status, created_by)
        VALUES ($1, $2, $3, $4, NOW(), $5, 'KRW', $6, $7, $1, 'POSTED', 'APPROVED', $8)
        "#,
    )
    .bind(je_id)
    .bind(&entry_no)
    .bind(&cc)
    .bind(&pc)
    .bind(&pk)
    .bind(&desc)
    .bind(&ev)
    .bind(actor_sub)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        "INSERT INTO erp.journal_entry_lines (id, journal_entry_id, line_no, account_code, debit, credit, memo) VALUES ($1, $2, 1, $3, $4, 0, $5)",
    )
    .bind(Uuid::now_v7()).bind(je_id).bind(&rule.0).bind(dto.amount).bind(&desc)
    .execute(&mut *tx).await?;
    sqlx::query(
        "INSERT INTO erp.journal_entry_lines (id, journal_entry_id, line_no, account_code, debit, credit, memo) VALUES ($1, $2, 2, $3, 0, $4, $5)",
    )
    .bind(Uuid::now_v7()).bind(je_id).bind(&rule.1).bind(dto.amount).bind(&desc)
    .execute(&mut *tx).await?;
    tx.commit().await?;

    write_audit_log(&state.pool, &cc, &pc, "journal_entries", &entry_no, "AUTO_POST", None, Some(preview.clone()), Some(actor_sub)).await;

    Ok(Json(json!({ "id": je_id, "entryNo": entry_no, "dryRun": false, "eventType": ev, "debitAccount": rule.0, "creditAccount": rule.1, "amount": dto.amount })))
}

async fn list_approval_lines(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(Uuid, String, String, Decimal, Option<Decimal>, i32, String)> = sqlx::query_as(
        "SELECT id, company_code, doc_type, min_amount, max_amount, step_order, approver_role FROM erp.approval_lines ORDER BY doc_type, min_amount, step_order",
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows.into_iter().map(|r| json!({
        "id": r.0, "companyCode": r.1, "docType": r.2,
        "minAmount": r.3, "maxAmount": r.4, "stepOrder": r.5, "approverRole": r.6,
    })).collect::<Vec<_>>())))
}

async fn resolve_approval_steps(
    State(state): State<AppState>,
    Query(q): Query<FilterQuery>,
) -> Result<Json<Value>, AppError> {
    let dt = q.doc_type.unwrap_or_else(|| "PO".to_string()).to_uppercase();
    let amt = q.amount.unwrap_or(Decimal::ZERO);
    let rows: Vec<(i32, String)> = sqlx::query_as(
        r#"
        SELECT step_order, approver_role
        FROM erp.approval_lines
        WHERE doc_type = $1 AND min_amount <= $2 AND (max_amount IS NULL OR $2 < max_amount)
        ORDER BY step_order
        "#,
    )
    .bind(&dt)
    .bind(amt)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "docType": dt,
        "amount": amt,
        "steps": rows.into_iter().map(|(s, role)| json!({ "stepOrder": s, "approverRole": role })).collect::<Vec<_>>(),
    })))
}

// ---------- Wave F: Labor Hours, Ending WIP, Subcontract Orders ----------

async fn list_labor_hours(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (res_count, total_good, total_scrap): (i64, Decimal, Decimal) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(good_qty), 0), COALESCE(SUM(scrap_qty), 0) FROM erp.production_results",
    )
    .fetch_one(&state.pool)
    .await?;
    // Derive standard labor hours proxy (0.25 hr/unit) when no direct MES push is attached
    let estimated_hours = ((total_good + total_scrap) * Decimal::new(25, 2)).round_dp(2);
    Ok(Json(json!({
        "resultCount": res_count,
        "totalGoodQty": total_good,
        "totalScrapQty": total_scrap,
        "laborHours": estimated_hours,
        "basis": "LABOR_HOUR",
    })))
}

async fn list_wip(
    State(state): State<AppState>,
    Query(q): Query<FilterQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Option<Uuid>, Option<Uuid>, Decimal, Decimal, Decimal)> = sqlx::query_as(
        r#"
        SELECT id, company_code, period_key, production_order_id, item_id, incurred_cost, completion_pct, wip_amount
        FROM erp.wip_valuations
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY created_at DESC LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!(rows.into_iter().map(|r| json!({
        "id": r.0, "companyCode": r.1, "periodKey": r.2, "productionOrderId": r.3,
        "itemId": r.4, "incurredCost": r.5, "completionPct": r.6, "wipAmount": r.7,
    })).collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateWipDto {
    company_code: Option<String>,
    period_key: String,
    production_order_id: Option<Uuid>,
    item_id: Option<Uuid>,
    incurred_cost: Decimal,
    completion_pct: Decimal,
}

async fn create_wip(
    State(state): State<AppState>,
    Json(dto): Json<CreateWipDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    if dto.completion_pct < Decimal::ZERO || dto.completion_pct > Decimal::from(100) {
        return Err(AppError::bad_request("완성도(%)는 0~100 사이여야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let wip_amount = (dto.incurred_cost * dto.completion_pct / Decimal::from(100)).round_dp(4);
    let id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO erp.wip_valuations (id, company_code, period_key, production_order_id, item_id, incurred_cost, completion_pct, wip_amount)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(id).bind(&cc).bind(&dto.period_key).bind(dto.production_order_id)
    .bind(dto.item_id).bind(dto.incurred_cost).bind(dto.completion_pct).bind(wip_amount)
    .execute(&state.pool).await?;

    Ok((StatusCode::CREATED, Json(json!({ "id": id, "wipAmount": wip_amount }))))
}

async fn list_subcontracts(
    State(state): State<AppState>,
    Query(q): Query<FilterQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Uuid, Uuid, String, Decimal, Decimal, String)> = sqlx::query_as(
        r#"
        SELECT id, sub_no, company_code, vendor_id, item_id, supply_type, qty, processing_fee, status
        FROM erp.subcontract_orders
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY created_at DESC LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(json!(rows.into_iter().map(|r| json!({
        "id": r.0, "subNo": r.1, "companyCode": r.2, "vendorId": r.3, "itemId": r.4,
        "supplyType": r.5, "qty": r.6, "processingFee": r.7, "status": r.8,
    })).collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateSubcontractDto {
    company_code: Option<String>,
    vendor_id: Uuid,
    item_id: Uuid,
    supply_type: Option<String>,
    qty: Decimal,
    processing_fee: Decimal,
}

async fn create_subcontract(
    State(state): State<AppState>,
    Json(dto): Json<CreateSubcontractDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let st = dto.supply_type.unwrap_or_else(|| "FREE_ISSUE".to_string()).to_uppercase();
    if !matches!(st.as_str(), "FREE_ISSUE" | "PAID_ISSUE") {
        return Err(AppError::bad_request("supplyType은 FREE_ISSUE 또는 PAID_ISSUE 여야 합니다"));
    }
    let id = Uuid::now_v7();
    let sub_no = format!("SUB-{}", &id.to_string()[24..].to_uppercase());
    sqlx::query(
        r#"
        INSERT INTO erp.subcontract_orders (id, sub_no, company_code, vendor_id, item_id, supply_type, qty, processing_fee, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ISSUED')
        "#,
    )
    .bind(id).bind(&sub_no).bind(&cc).bind(dto.vendor_id).bind(dto.item_id)
    .bind(&st).bind(dto.qty).bind(dto.processing_fee)
    .execute(&state.pool).await?;

    Ok((StatusCode::CREATED, Json(json!({ "id": id, "subNo": sub_no, "supplyType": st }))))
}

// ---------- Wave H: FX Revaluation & RBAC Matrix ----------

async fn fx_revaluation(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let fx_rows: Vec<(String, String, Decimal)> = sqlx::query_as(
        "SELECT base_currency, quote_currency, rate FROM erp.exchange_rates ORDER BY rate_date DESC LIMIT 20",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let open_pos: Vec<(String, String, Decimal)> = sqlx::query_as(
        r#"
        SELECT po.po_no, po.currency, COALESCE(SUM(pol.ordered_qty * pol.unit_price), 0) AS fx_amount
        FROM erp.purchase_orders po
        LEFT JOIN erp.purchase_order_lines pol ON pol.purchase_order_id = po.id
        WHERE po.currency <> 'KRW'
        GROUP BY po.po_no, po.currency
        LIMIT 50
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    let mut items = Vec::new();
    for (po_no, cur, amt) in open_pos {
        let rate = fx_rows.iter().find(|(b, q, _)| b == &cur && q == "KRW").map(|(_, _, r)| *r).unwrap_or(Decimal::from(1350));
        items.push(json!({
            "docNo": po_no,
            "currency": cur,
            "fxAmount": amt,
            "closingRate": rate,
            "revaluedKrw": (amt * rate).round_dp(0),
        }));
    }

    Ok(Json(json!({
        "baseCurrency": "KRW",
        "ratesCount": fx_rows.len(),
        "items": items,
    })))
}

async fn rbac_matrix() -> Json<Value> {
    Json(json!([
        { "role": "platform:admin", "label": "플랫폼 관리자", "sales": "RW", "production": "RW", "procurement": "RW", "quality": "RW", "finance": "RW", "system": "RW" },
        { "role": "erp:admin", "label": "ERP 관리자", "sales": "RW", "production": "RW", "procurement": "RW", "quality": "RW", "finance": "RW", "system": "RW" },
        { "role": "erp:supervisor", "label": "부서 책임자", "sales": "RW", "production": "RW", "procurement": "RW", "quality": "RW", "finance": "R", "system": "R" },
        { "role": "erp:operator", "label": "실무 담당자", "sales": "RW", "production": "RW", "procurement": "R", "quality": "R", "finance": "-", "system": "-" }
    ]))
}
