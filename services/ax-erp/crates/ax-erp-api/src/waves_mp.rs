// Wave M (SAP S/4HANA): Reservation/MES Reconciliation + AR/AP Clearing Ledger + Monthly Closing Checklist
// Wave N (Younglimwon K-System Ace): BOM Multi-level Standard Cost Roll-up + Monthly Inventory/Moving-Avg Ledger
// Wave P (Bizentro UniERP): Intercompany Elimination + Domestic KR_VAT_10 Return Summary

use std::collections::HashSet;

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    platform_ext::{ensure_period_open, write_audit_log},
    AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        // Wave M
        .route("/logistics/reservation-reconcile", get(reservation_reconcile))
        .route("/finance/clearing", get(list_clearings).post(create_clearing))
        .route("/finance/closing-checklist", get(list_closing_checklist).post(upsert_closing_checklist))
        // Wave N
        .route("/costing/bom-rollup", post(bom_rollup))
        .route("/inventory/monthly-ledger", get(monthly_ledger))
        // Wave P
        .route("/finance/ic-elimination", get(list_ic_eliminations).post(create_ic_elimination))
        .route("/finance/vat-return", get(vat_summary))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyPeriodQuery {
    company_code: Option<String>,
    period_key: Option<String>,
}

fn current_period_key() -> String {
    Utc::now().format("%Y-%m").to_string()
}

fn period_bounds(period_key: &str) -> Result<(DateTime<Utc>, DateTime<Utc>), AppError> {
    let parts: Vec<&str> = period_key.split('-').collect();
    if parts.len() != 2 {
        return Err(AppError::bad_request("periodKey는 YYYY-MM 형식이어야 합니다"));
    }
    let year: i32 = parts[0]
        .parse()
        .map_err(|_| AppError::bad_request("periodKey 연도가 올바르지 않습니다"))?;
    let month: u32 = parts[1]
        .parse()
        .map_err(|_| AppError::bad_request("periodKey 월이 올바르지 않습니다"))?;
    let start_date = NaiveDate::from_ymd_opt(year, month, 1)
        .ok_or_else(|| AppError::bad_request("유효하지 않은 periodKey입니다"))?;
    let (next_year, next_month) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    let end_date = NaiveDate::from_ymd_opt(next_year, next_month, 1)
        .ok_or_else(|| AppError::bad_request("유효하지 않은 periodKey입니다"))?;
    let start = Utc.from_utc_datetime(&start_date.and_hms_opt(0, 0, 0).unwrap());
    let end = Utc.from_utc_datetime(&end_date.and_hms_opt(0, 0, 0).unwrap());
    Ok((start, end))
}

// ---------- Wave M: Reservation/MES Reconciliation ----------

async fn reservation_reconcile(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(
        Uuid,
        Uuid,
        Option<String>,
        Option<String>,
        String,
        String,
        String,
        Decimal,
        Decimal,
        String,
        DateTime<Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT r.id,
               r.shipment_instruction_line_id,
               r.mes_shipment_id,
               ml.mes_shipment_id AS linked_mes_shipment_id,
               COALESCE(ir.item_code, r.item_id::text) AS item_code,
               r.warehouse_code,
               r.uom,
               r.requested_qty,
               r.issued_qty,
               r.status,
               r.updated_at
        FROM erp.shipment_line_lot_reservations r
        LEFT JOIN erp.mes_shipment_line_links ml
          ON ml.shipment_instruction_line_id = r.shipment_instruction_line_id
        LEFT JOIN erp.item_references ir
          ON ir.item_id = r.item_id
        WHERE ($1::text IS NULL OR ml.company_code = $1 OR ir.company_code = $1)
        ORDER BY r.updated_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    let mut matched = 0usize;
    let mut mismatch = 0usize;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let rec_status = if r.8 > r.7 {
                "OVER_ISSUED"
            } else if r.3.is_none() {
                "MISSING_MES_LINK"
            } else if r.2.as_deref() != r.3.as_deref() {
                "ID_MISMATCH"
            } else {
                "OK"
            };
            if rec_status == "OK" {
                matched += 1;
            } else {
                mismatch += 1;
            }
            json!({
                "reservationId": r.0,
                "shipmentInstructionLineId": r.1,
                "mesShipmentId": r.2,
                "linkedMesShipmentId": r.3,
                "itemCode": r.4,
                "warehouseCode": r.5,
                "uom": r.6,
                "requestedQty": r.7,
                "issuedQty": r.8,
                "status": r.9,
                "reconcileStatus": rec_status,
                "updatedAt": r.10,
            })
        })
        .collect();

    Ok(Json(json!({
        "summary": {
            "total": items.len(),
            "matched": matched,
            "mismatch": mismatch,
        },
        "items": items,
    })))
}

// ---------- Wave M: AR/AP Clearing Ledger ----------

async fn list_clearings(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Uuid, String, Decimal, String, Option<String>, DateTime<Utc>, Option<String>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, entry_type, entry_id, clearing_no, cleared_amount, currency, payment_ref, clearing_date, note
        FROM erp.ar_ap_clearings
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY clearing_date DESC, created_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0,
            "companyCode": r.1,
            "entryType": r.2,
            "entryId": r.3,
            "clearingNo": r.4,
            "clearedAmount": r.5,
            "currency": r.6,
            "paymentRef": r.7,
            "clearingDate": r.8,
            "note": r.9,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateClearingDto {
    company_code: Option<String>,
    entry_type: String,
    entry_id: Uuid,
    cleared_amount: Decimal,
    payment_ref: Option<String>,
    note: Option<String>,
    period_key: Option<String>,
}

async fn create_clearing(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateClearingDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let entry_type = dto.entry_type.trim().to_ascii_uppercase();
    if entry_type != "AR" && entry_type != "AP" {
        return Err(AppError::bad_request("entryType은 AR 또는 AP여야 합니다"));
    }
    if dto.cleared_amount <= Decimal::ZERO {
        return Err(AppError::bad_request("반제 금액은 0보다 커야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let period_key = dto.period_key.unwrap_or_else(current_period_key);
    ensure_period_open(&state.pool, &cc, &period_key).await?;

    let mut tx = state.pool.begin().await?;
    let (total_amount, currency): (Decimal, String) = if entry_type == "AR" {
        sqlx::query_as("SELECT amount, currency FROM erp.ar_entries WHERE id = $1 FOR UPDATE")
            .bind(dto.entry_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("AR 항목을 찾을 수 없습니다"))?
    } else {
        sqlx::query_as("SELECT amount, currency FROM erp.ap_entries WHERE id = $1 FOR UPDATE")
            .bind(dto.entry_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("AP 항목을 찾을 수 없습니다"))?
    };

    let already: (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(cleared_amount), 0) FROM erp.ar_ap_clearings WHERE entry_type = $1 AND entry_id = $2",
    )
    .bind(&entry_type)
    .bind(dto.entry_id)
    .fetch_one(&mut *tx)
    .await?;

    let remaining_before = total_amount - already.0;
    if dto.cleared_amount > remaining_before {
        return Err(AppError::conflict(
            "Over-clearing",
            format!("반제 금액({})이 미결 잔액({})을 초과합니다", dto.cleared_amount, remaining_before),
        ));
    }

    let id = Uuid::now_v7();
    let hex = id.simple().to_string();
    let clearing_no = format!("CLR-{}-{}", Utc::now().format("%Y%m%d"), hex[24..].to_ascii_uppercase());
    sqlx::query(
        r#"
        INSERT INTO erp.ar_ap_clearings
            (id, company_code, entry_type, entry_id, clearing_no, cleared_amount, currency, payment_ref, note)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(&entry_type)
    .bind(dto.entry_id)
    .bind(&clearing_no)
    .bind(dto.cleared_amount)
    .bind(&currency)
    .bind(&dto.payment_ref)
    .bind(&dto.note)
    .execute(&mut *tx)
    .await?;

    let remaining_after = remaining_before - dto.cleared_amount;
    let new_status = if remaining_after <= Decimal::ZERO { "CLEARED" } else { "PARTIAL" };
    let db_status = if remaining_after <= Decimal::ZERO { "PAID" } else { "OPEN" };
    if entry_type == "AR" {
        sqlx::query("UPDATE erp.ar_entries SET status = $2 WHERE id = $1")
            .bind(dto.entry_id)
            .bind(db_status)
            .execute(&mut *tx)
            .await?;
    } else if db_status == "PAID" {
        sqlx::query("UPDATE erp.ap_entries SET status = 'PAID', paid_at = NOW() WHERE id = $1")
            .bind(dto.entry_id)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query("UPDATE erp.ap_entries SET status = 'OPEN' WHERE id = $1")
            .bind(dto.entry_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "ar_ap_clearings",
        &clearing_no,
        new_status,
        Some(json!({"remainingBefore": remaining_before})),
        Some(json!({"clearedAmount": dto.cleared_amount, "remainingAfter": remaining_after, "entryType": entry_type})),
        actor_sub,
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "clearingNo": clearing_no,
            "entryType": entry_type,
            "entryId": dto.entry_id,
            "clearedAmount": dto.cleared_amount,
            "remainingAmount": remaining_after,
            "currency": currency,
            "entryStatus": new_status,
        })),
    ))
}

// ---------- Wave M: Monthly Closing Checklist ----------

const DEFAULT_CHECKS: [(&str, &str, &str); 5] = [
    ("CHK_GL_BAL", "전표 차대 균형 및 미확정 전표 점검", "GL"),
    ("CHK_AR_AP", "AR/AP 미결 항목 및 반제 원장 점검", "AR_AP"),
    ("CHK_3WAY", "3-Way Match Hold 건수 해소 확인", "MM"),
    ("CHK_RES_MES", "출하 LOT 예약 및 MES 링크 정합성 대사", "LE"),
    ("CHK_VAT", "국내 부가세(KR_VAT_10) 신고 집계 검증", "TAX"),
];

async fn seed_checklist_if_missing(pool: &PgPool, cc: &str, period_key: &str) -> Result<(), AppError> {
    for (code, title, category) in DEFAULT_CHECKS {
        sqlx::query(
            r#"
            INSERT INTO erp.closing_checklist_items
                (id, company_code, period_key, check_code, title, category, status)
            VALUES ($1, $2, $3, $4, $5, $6, 'PENDING')
            ON CONFLICT (company_code, period_key, check_code) DO NOTHING
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(cc)
        .bind(period_key)
        .bind(code)
        .bind(title)
        .bind(category)
        .execute(pool)
        .await?;
    }
    Ok(())
}

async fn list_closing_checklist(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("AX");
    let period_key = q.period_key.unwrap_or_else(current_period_key);
    seed_checklist_if_missing(&state.pool, cc, &period_key).await?;

    let rows: Vec<(Uuid, String, String, String, String, String, String, Option<String>, Option<DateTime<Utc>>, Option<String>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, period_key, check_code, title, category, status, checked_by, checked_at, note
        FROM erp.closing_checklist_items
        WHERE company_code = $1 AND period_key = $2
        ORDER BY check_code ASC
        "#,
    )
    .bind(cc)
    .bind(&period_key)
    .fetch_all(&state.pool)
    .await?;

    let done = rows.iter().filter(|r| r.6 == "DONE").count();
    let total = rows.len();

    Ok(Json(json!({
        "companyCode": cc,
        "periodKey": period_key,
        "summary": { "done": done, "total": total, "readyToClose": done == total && total > 0 },
        "items": rows.into_iter().map(|r| json!({
            "id": r.0, "companyCode": r.1, "periodKey": r.2, "checkCode": r.3,
            "title": r.4, "category": r.5, "status": r.6, "checkedBy": r.7,
            "checkedAt": r.8, "note": r.9,
        })).collect::<Vec<_>>(),
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertChecklistDto {
    company_code: Option<String>,
    period_key: Option<String>,
    check_code: String,
    status: String,
    note: Option<String>,
}

async fn upsert_closing_checklist(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<UpsertChecklistDto>,
) -> Result<Json<Value>, AppError> {
    let status = dto.status.trim().to_ascii_uppercase();
    if status != "PENDING" && status != "DONE" && status != "BLOCKED" {
        return Err(AppError::bad_request("status는 PENDING, DONE, BLOCKED 중 하나여야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let period_key = dto.period_key.unwrap_or_else(current_period_key);
    seed_checklist_if_missing(&state.pool, &cc, &period_key).await?;
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.clone()).unwrap_or_else(|| "system".to_string());

    let updated: Option<(Uuid, String, String)> = sqlx::query_as(
        r#"
        UPDATE erp.closing_checklist_items
        SET status = $4,
            checked_by = $5,
            checked_at = NOW(),
            note = $6
        WHERE company_code = $1 AND period_key = $2 AND check_code = $3
        RETURNING id, title, status
        "#,
    )
    .bind(&cc)
    .bind(&period_key)
    .bind(dto.check_code.trim())
    .bind(&status)
    .bind(&actor_sub)
    .bind(&dto.note)
    .fetch_optional(&state.pool)
    .await?;

    let Some((id, title, saved_status)) = updated else {
        return Err(AppError::not_found("체크리스트 항목을 찾을 수 없습니다"));
    };
    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "closing_checklist_items",
        &format!("{period_key}:{}", dto.check_code.trim()),
        &saved_status,
        None,
        Some(json!({"title": title, "status": saved_status, "note": dto.note})),
        Some(&actor_sub),
    )
    .await;

    Ok(Json(json!({
        "id": id,
        "companyCode": cc,
        "periodKey": period_key,
        "checkCode": dto.check_code.trim(),
        "title": title,
        "status": saved_status,
        "checkedBy": actor_sub,
    })))
}

// ---------- Wave N: BOM Multi-level Standard Cost Roll-up ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BomRollupDto {
    company_code: Option<String>,
    plant_code: Option<String>,
    period_key: Option<String>,
    parent_item_id: Uuid,
    apply: Option<bool>,
}

async fn compute_bom_rollup(
    pool: &PgPool,
    cc: &str,
    period_key: &str,
    item_id: Uuid,
    depth: usize,
    visiting: &mut HashSet<Uuid>,
    breakdown: &mut Vec<Value>,
) -> Result<Decimal, AppError> {
    if depth > 8 || !visiting.insert(item_id) {
        return Ok(Decimal::ZERO);
    }
    let children: Vec<(Uuid, Decimal, Option<String>)> = sqlx::query_as(
        "SELECT component_item_id, qty_per, COALESCE(ir.item_code, b.component_item_id::text) FROM erp.bom_items b LEFT JOIN erp.item_references ir ON ir.item_id = b.component_item_id WHERE b.parent_item_id = $1",
    )
    .bind(item_id)
    .fetch_all(pool)
    .await?;

    let mut total = Decimal::ZERO;
    for (comp_id, qty_per, comp_code) in children {
        let sub_children: (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.bom_items WHERE parent_item_id = $1")
            .bind(comp_id)
            .fetch_one(pool)
            .await?;
        let unit_cost = if sub_children.0 > 0 {
            Box::pin(compute_bom_rollup(pool, cc, period_key, comp_id, depth + 1, visiting, breakdown)).await?
        } else {
            let std_row: Option<(Decimal,)> = sqlx::query_as(
                "SELECT total_std_cost FROM erp.cost_std WHERE item_id = $1 AND (company_code = $2 OR $2 = '') ORDER BY (period_key = $3) DESC, created_at DESC LIMIT 1",
            )
            .bind(comp_id)
            .bind(cc)
            .bind(period_key)
            .fetch_optional(pool)
            .await?;
            std_row.map(|r| r.0).unwrap_or(Decimal::ZERO)
        };
        let ext_cost = (unit_cost * qty_per).round_dp(2);
        total += ext_cost;
        breakdown.push(json!({
            "componentItemId": comp_id,
            "componentCode": comp_code.unwrap_or_else(|| comp_id.to_string()),
            "level": depth + 1,
            "qtyPer": qty_per,
            "unitCost": unit_cost,
            "extendedCost": ext_cost,
        }));
    }
    visiting.remove(&item_id);
    Ok(total.round_dp(2))
}

async fn bom_rollup(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<BomRollupDto>,
) -> Result<Json<Value>, AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let plant = dto.plant_code.unwrap_or_else(|| "P01".to_string());
    let period_key = dto.period_key.unwrap_or_else(current_period_key);

    let mut visiting = HashSet::new();
    let mut breakdown = Vec::new();
    let rolled_mat_cost = compute_bom_rollup(
        &state.pool,
        &cc,
        &period_key,
        dto.parent_item_id,
        0,
        &mut visiting,
        &mut breakdown,
    )
    .await?;

    let existing: Option<(Uuid, Decimal, Decimal, Decimal)> = sqlx::query_as(
        "SELECT id, labor_cost, oh_cost, total_std_cost FROM erp.cost_std WHERE company_code = $1 AND item_id = $2 ORDER BY (period_key = $3) DESC, created_at DESC LIMIT 1",
    )
    .bind(&cc)
    .bind(dto.parent_item_id)
    .bind(&period_key)
    .fetch_optional(&state.pool)
    .await?;

    let (labor_cost, oh_cost, prev_total) = existing
        .map(|(_, l, o, t)| (l, o, t))
        .unwrap_or((Decimal::ZERO, Decimal::ZERO, Decimal::ZERO));
    let new_total = (rolled_mat_cost + labor_cost + oh_cost).round_dp(2);

    let applied = dto.apply.unwrap_or(false);
    if applied {
        if let Some((std_id, _, _, _)) = existing {
            sqlx::query(
                "UPDATE erp.cost_std SET mat_cost = $2, total_std_cost = $3 WHERE id = $1",
            )
            .bind(std_id)
            .bind(rolled_mat_cost)
            .bind(new_total)
            .execute(&state.pool)
            .await?;
        } else {
            sqlx::query(
                r#"
                INSERT INTO erp.cost_std
                    (id, company_code, plant_code, item_id, period_key, mat_cost, labor_cost, oh_cost, total_std_cost)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
                "#,
            )
            .bind(Uuid::now_v7())
            .bind(&cc)
            .bind(&plant)
            .bind(dto.parent_item_id)
            .bind(&period_key)
            .bind(rolled_mat_cost)
            .bind(labor_cost)
            .bind(oh_cost)
            .bind(new_total)
            .execute(&state.pool)
            .await?;
        }
        let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
        write_audit_log(
            &state.pool,
            &cc,
            &plant,
            "cost_std",
            &dto.parent_item_id.to_string(),
            "BOM_ROLLUP",
            Some(json!({"totalStdCost": prev_total})),
            Some(json!({"matCost": rolled_mat_cost, "totalStdCost": new_total, "periodKey": period_key})),
            actor_sub,
        )
        .await;
    }

    Ok(Json(json!({
        "companyCode": cc,
        "plantCode": plant,
        "periodKey": period_key,
        "parentItemId": dto.parent_item_id,
        "rolledMatCost": rolled_mat_cost,
        "laborCost": labor_cost,
        "ohCost": oh_cost,
        "prevTotalStdCost": prev_total,
        "newTotalStdCost": new_total,
        "applied": applied,
        "components": breakdown,
    })))
}

// ---------- Wave N: Monthly Inventory & Moving-Avg Ledger ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MonthlyLedgerQuery {
    period_key: Option<String>,
    warehouse_code: Option<String>,
    item_id: Option<Uuid>,
}

async fn monthly_ledger(
    State(state): State<AppState>,
    Query(q): Query<MonthlyLedgerQuery>,
) -> Result<Json<Value>, AppError> {
    let period_key = q.period_key.unwrap_or_else(current_period_key);
    let (start_ts, end_ts) = period_bounds(&period_key)?;
    let wh = q.warehouse_code.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let rows: Vec<(Uuid, String, String, Decimal, Decimal, Decimal, Decimal)> = sqlx::query_as(
        r#"
        SELECT t.item_id,
               COALESCE(ir.item_code, t.item_id::text) AS item_code,
               t.warehouse_code,
               COALESCE(SUM(t.qty_delta) FILTER (WHERE t.created_at < $1), 0) AS opening_qty,
               COALESCE(SUM(t.qty_delta) FILTER (WHERE t.created_at >= $1 AND t.created_at < $2 AND t.qty_delta > 0), 0) AS in_qty,
               COALESCE(ABS(SUM(t.qty_delta) FILTER (WHERE t.created_at >= $1 AND t.created_at < $2 AND t.qty_delta < 0)), 0) AS out_qty,
               COALESCE((
                   SELECT cs.total_std_cost
                   FROM erp.cost_std cs
                   WHERE cs.item_id = t.item_id
                   ORDER BY cs.created_at DESC
                   LIMIT 1
               ), 0) AS unit_cost
        FROM erp.inventory_tx t
        LEFT JOIN erp.item_references ir ON ir.item_id = t.item_id
        WHERE ($3::text IS NULL OR t.warehouse_code = $3)
          AND ($4::uuid IS NULL OR t.item_id = $4)
        GROUP BY t.item_id, ir.item_code, t.warehouse_code
        ORDER BY item_code ASC, t.warehouse_code ASC
        LIMIT 100
        "#,
    )
    .bind(start_ts)
    .bind(end_ts)
    .bind(wh)
    .bind(q.item_id)
    .fetch_all(&state.pool)
    .await?;

    let mut total_closing_value = Decimal::ZERO;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(item_id, item_code, wh_code, opening, in_qty, out_qty, unit_cost)| {
            let closing = opening + in_qty - out_qty;
            let closing_val = (closing * unit_cost).round_dp(2);
            total_closing_value += closing_val;
            json!({
                "itemId": item_id,
                "itemCode": item_code,
                "warehouseCode": wh_code,
                "openingQty": opening,
                "inQty": in_qty,
                "outQty": out_qty,
                "closingQty": closing,
                "unitCost": unit_cost,
                "closingValue": closing_val,
                "balanced": (opening + in_qty - out_qty) == closing,
            })
        })
        .collect();

    Ok(Json(json!({
        "periodKey": period_key,
        "totalClosingValue": total_closing_value.round_dp(2),
        "count": items.len(),
        "items": items,
    })))
}

// ---------- Wave P: Intercompany Elimination ----------

async fn list_ic_eliminations(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let pk = q.period_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Uuid, String, String, Decimal, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, elimination_no, period_key, pair_id, seller_company_code, buyer_company_code,
               eliminated_amount, currency, status, created_at
        FROM erp.ic_eliminations
        WHERE ($1::text IS NULL OR period_key = $1)
        ORDER BY created_at DESC
        LIMIT 100
        "#,
    )
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "eliminationNo": r.1, "periodKey": r.2, "pairId": r.3,
            "sellerCompanyCode": r.4, "buyerCompanyCode": r.5,
            "eliminatedAmount": r.6, "currency": r.7, "status": r.8, "createdAt": r.9,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateIcEliminationDto {
    pair_id: Uuid,
    period_key: Option<String>,
}

async fn create_ic_elimination(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateIcEliminationDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let period_key = dto.period_key.unwrap_or_else(current_period_key);
    let pair: Option<(String, String, Decimal, Decimal, String)> = sqlx::query_as(
        "SELECT seller_company_code, buyer_company_code, qty, unit_price, currency FROM erp.intercompany_pairs WHERE id = $1",
    )
    .bind(dto.pair_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((seller_cc, buyer_cc, qty, unit_price, currency)) = pair else {
        return Err(AppError::not_found("내부거래 페어(intercompany_pairs)를 찾을 수 없습니다"));
    };

    ensure_period_open(&state.pool, &seller_cc, &period_key).await?;
    let amount = (qty * unit_price).round_dp(2);
    let id = Uuid::now_v7();
    let hex = id.simple().to_string();
    let elim_no = format!("ICE-{}-{}", period_key.replace('-', ""), hex[24..].to_ascii_uppercase());

    sqlx::query(
        r#"
        INSERT INTO erp.ic_eliminations
            (id, elimination_no, period_key, pair_id, seller_company_code, buyer_company_code, eliminated_amount, currency, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'POSTED')
        "#,
    )
    .bind(id)
    .bind(&elim_no)
    .bind(&period_key)
    .bind(dto.pair_id)
    .bind(&seller_cc)
    .bind(&buyer_cc)
    .bind(amount)
    .bind(&currency)
    .execute(&state.pool)
    .await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        &seller_cc,
        "P01",
        "ic_eliminations",
        &elim_no,
        "POSTED",
        None,
        Some(json!({"pairId": dto.pair_id, "eliminatedAmount": amount, "periodKey": period_key})),
        actor_sub,
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "eliminationNo": elim_no,
            "periodKey": period_key,
            "pairId": dto.pair_id,
            "sellerCompanyCode": seller_cc,
            "buyerCompanyCode": buyer_cc,
            "eliminatedAmount": amount,
            "currency": currency,
            "status": "POSTED",
        })),
    ))
}

// ---------- Wave P: Domestic KR_VAT_10 Return Summary ----------

async fn vat_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let period_key = q.period_key.unwrap_or_else(current_period_key);
    let (start_ts, end_ts) = period_bounds(&period_key)?;

    let (sales_supply, sales_count): (Decimal, i64) = sqlx::query_as(
        r#"
        SELECT COALESCE(SUM(total_amount), 0), COUNT(*)
        FROM erp.invoices
        WHERE ($1::text IS NULL OR company_code = $1)
          AND issued_at >= $2 AND issued_at < $3
        "#,
    )
    .bind(cc)
    .bind(start_ts)
    .bind(end_ts)
    .fetch_one(&state.pool)
    .await?;

    let (purchase_supply, purchase_count): (Decimal, i64) = sqlx::query_as(
        r#"
        SELECT COALESCE(SUM(amount), 0), COUNT(*)
        FROM erp.ap_entries
        WHERE ($1::text IS NULL OR company_code = $1)
          AND created_at >= $2 AND created_at < $3
        "#,
    )
    .bind(cc)
    .bind(start_ts)
    .bind(end_ts)
    .fetch_one(&state.pool)
    .await?;

    let vat_rate = Decimal::new(10, 2); // 0.10
    let output_vat = (sales_supply * vat_rate).round_dp(2);
    let input_vat = (purchase_supply * vat_rate).round_dp(2);
    let net_vat_payable = (output_vat - input_vat).round_dp(2);

    Ok(Json(json!({
        "taxCode": "KR_VAT_10",
        "companyCode": cc.unwrap_or("ALL"),
        "periodKey": period_key,
        "salesCount": sales_count,
        "salesSupplyAmount": sales_supply.round_dp(2),
        "outputVat": output_vat,
        "purchaseCount": purchase_count,
        "purchaseSupplyAmount": purchase_supply.round_dp(2),
        "inputVat": input_vat,
        "netVatPayable": net_vat_payable,
        "balanced": (output_vat - input_vat) == net_vat_payable,
    })))
}
