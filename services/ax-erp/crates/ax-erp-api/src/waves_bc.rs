// Wave B (Bizentro Multi-entity / Global Hub Transfer Orders + KRW Consolidated TB)
// Wave C (Younglimwon Manufacturing Costing: Standard Cost, Allocation [default LABOR_HOUR], Price/Usage Variance)

use axum::{
    extract::{Extension, Path, Query, State},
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

use crate::{
    platform_ext::{ensure_period_open, write_audit_log},
    AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        // Wave B
        .route("/logistics/transfers", get(list_transfers).post(create_transfer))
        .route("/logistics/transfers/:id/ship", post(ship_transfer))
        .route("/logistics/transfers/:id/receive", post(receive_transfer))
        .route("/finance/consolidated-tb", get(consolidated_trial_balance))
        // Wave C
        .route("/costing/standards", get(list_cost_standards).post(upsert_cost_standard))
        .route("/costing/runs/execute", post(execute_cost_run))
        .route("/costing/variances", get(list_cost_variances))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyPeriodQuery {
    company_code: Option<String>,
    period_key: Option<String>,
}

// ---------- Wave B: Transfer Orders (In-transit) ----------

async fn list_transfers(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(
        Uuid, String, String, String, String, String, String, String, Uuid, Decimal, String, String,
        Option<DateTime<Utc>>, Option<DateTime<Utc>>, DateTime<Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT id, transfer_no, company_code, from_plant_code, to_plant_code,
               from_warehouse_code, to_warehouse_code, in_transit_warehouse_code,
               item_id, qty, uom, status, shipped_at, received_at, created_at
        FROM erp.transfer_orders
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY created_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0, "transferNo": r.1, "companyCode": r.2,
                "fromPlantCode": r.3, "toPlantCode": r.4,
                "fromWarehouseCode": r.5, "toWarehouseCode": r.6,
                "inTransitWarehouseCode": r.7, "itemId": r.8,
                "qty": r.9, "uom": r.10, "status": r.11,
                "shippedAt": r.12, "receivedAt": r.13, "createdAt": r.14,
            })
        })
        .collect();
    Ok(Json(json!(items)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateTransferDto {
    company_code: Option<String>,
    from_plant_code: Option<String>,
    to_plant_code: Option<String>,
    from_warehouse_code: String,
    to_warehouse_code: String,
    item_id: Uuid,
    qty: Decimal,
    uom: Option<String>,
}

async fn create_transfer(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateTransferDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    if dto.qty <= Decimal::ZERO {
        return Err(AppError::bad_request("이전 수량은 0보다 커야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let fp = dto.from_plant_code.unwrap_or_else(|| "P01".to_string());
    let tp = dto.to_plant_code.unwrap_or_else(|| "P02".to_string());
    let uom = dto.uom.unwrap_or_else(|| "EA".to_string());
    let id = Uuid::now_v7();
    let no = format!("TR-{}-{}", Utc::now().format("%Y%m%d"), &id.to_string()[24..].to_uppercase());

    sqlx::query(
        r#"
        INSERT INTO erp.transfer_orders
            (id, transfer_no, company_code, from_plant_code, to_plant_code,
             from_warehouse_code, to_warehouse_code, item_id, qty, uom, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'PLANNED')
        "#,
    )
    .bind(id)
    .bind(&no)
    .bind(&cc)
    .bind(&fp)
    .bind(&tp)
    .bind(&dto.from_warehouse_code)
    .bind(&dto.to_warehouse_code)
    .bind(dto.item_id)
    .bind(dto.qty)
    .bind(&uom)
    .execute(&state.pool)
    .await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        &cc,
        &fp,
        "transfer_orders",
        &no,
        "CREATE",
        None,
        Some(json!({ "id": id, "fromWh": dto.from_warehouse_code, "toWh": dto.to_warehouse_code, "qty": dto.qty })),
        actor_sub,
    )
    .await;

    Ok((StatusCode::CREATED, Json(json!({ "id": id, "transferNo": no, "status": "PLANNED" }))))
}

async fn apply_inv_delta(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    wh: &str,
    item_id: Uuid,
    cc: &str,
    plant: &str,
    tx_type: &str,
    delta: Decimal,
    ref_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO erp.inventory_tx (id, warehouse_code, item_id, tx_type, qty_delta, ref_type, ref_id)
        VALUES ($1, $2, $3, $4, $5, 'TRANSFER', $6)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(wh)
    .bind(item_id)
    .bind(tx_type)
    .bind(delta)
    .bind(ref_id)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.inventory (id, warehouse_code, item_id, company_code, plant_code, qty_on_hand)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (warehouse_code, item_id)
        DO UPDATE SET qty_on_hand = erp.inventory.qty_on_hand + EXCLUDED.qty_on_hand, updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(wh)
    .bind(item_id)
    .bind(cc)
    .bind(plant)
    .bind(delta)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

async fn ship_transfer(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, AppError> {
    let row: (String, String, String, String, String, Uuid, Decimal, String) = sqlx::query_as(
        r#"
        SELECT transfer_no, company_code, from_plant_code, from_warehouse_code,
               in_transit_warehouse_code, item_id, qty, status
        FROM erp.transfer_orders WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("이전오더를 찾을 수 없습니다"))?;

    if row.7 != "PLANNED" {
        return Err(AppError::conflict("Invalid State", "PLANNED 상태에서만 출고(이전)할 수 있습니다"));
    }
    let period_key = Utc::now().format("%Y-%m").to_string();
    ensure_period_open(&state.pool, &row.1, &period_key).await?;

    let mut tx = state.pool.begin().await?;
    apply_inv_delta(&mut tx, &row.3, row.5, &row.1, &row.2, "TRANSFER_OUT", -row.6, id).await?;
    apply_inv_delta(&mut tx, &row.4, row.5, &row.1, &row.2, "TRANSFER_IN", row.6, id).await?;
    sqlx::query("UPDATE erp.transfer_orders SET status = 'IN_TRANSIT', shipped_at = NOW(), updated_at = NOW() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(&state.pool, &row.1, &row.2, "transfer_orders", &row.0, "SHIP", Some(json!({"status":"PLANNED"})), Some(json!({"status":"IN_TRANSIT","qty":row.6})), actor_sub).await;
    Ok(Json(json!({ "id": id, "transferNo": row.0, "status": "IN_TRANSIT" })))
}

async fn receive_transfer(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, AppError> {
    let row: (String, String, String, String, String, Uuid, Decimal, String) = sqlx::query_as(
        r#"
        SELECT transfer_no, company_code, to_plant_code, in_transit_warehouse_code,
               to_warehouse_code, item_id, qty, status
        FROM erp.transfer_orders WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("이전오더를 찾을 수 없습니다"))?;

    if row.7 != "IN_TRANSIT" {
        return Err(AppError::conflict("Invalid State", "IN_TRANSIT 상태에서만 도착 입고할 수 있습니다"));
    }
    let period_key = Utc::now().format("%Y-%m").to_string();
    ensure_period_open(&state.pool, &row.1, &period_key).await?;

    let mut tx = state.pool.begin().await?;
    apply_inv_delta(&mut tx, &row.3, row.5, &row.1, &row.2, "TRANSFER_OUT", -row.6, id).await?;
    apply_inv_delta(&mut tx, &row.4, row.5, &row.1, &row.2, "TRANSFER_IN", row.6, id).await?;
    sqlx::query("UPDATE erp.transfer_orders SET status = 'RECEIVED', received_at = NOW(), updated_at = NOW() WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(&state.pool, &row.1, &row.2, "transfer_orders", &row.0, "RECEIVE", Some(json!({"status":"IN_TRANSIT"})), Some(json!({"status":"RECEIVED","qty":row.6})), actor_sub).await;
    Ok(Json(json!({ "id": id, "transferNo": row.0, "status": "RECEIVED" })))
}

async fn consolidated_trial_balance(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, String, String, Decimal)> = sqlx::query_as(
        r#"
        SELECT ga.account_code, ga.account_name, ga.account_type,
               COALESCE(SUM(jl.debit - jl.credit), 0) AS balance_krw
        FROM erp.gl_accounts ga
        LEFT JOIN erp.journal_entry_lines jl ON jl.account_code = ga.account_code
        GROUP BY ga.account_code, ga.account_name, ga.account_type
        ORDER BY ga.account_code
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let fx: Vec<(String, String, Decimal)> = sqlx::query_as(
        "SELECT base_currency, quote_currency, rate FROM erp.exchange_rates ORDER BY rate_date DESC LIMIT 10",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    Ok(Json(json!({
        "baseCurrency": "KRW",
        "fxRates": fx.into_iter().map(|(b, q, r)| json!({ "pair": format!("{b}/{q}"), "rate": r })).collect::<Vec<_>>(),
        "items": rows.into_iter().map(|(c, n, t, bal)| json!({
            "accountCode": c, "accountName": n, "accountType": t, "balanceKrw": bal,
        })).collect::<Vec<_>>(),
    })))
}

// ---------- Wave C: Manufacturing Costing (default LABOR_HOUR) ----------

async fn list_cost_standards(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let pk = q.period_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Uuid, String, Decimal, Decimal, Decimal, Decimal)> = sqlx::query_as(
        r#"
        SELECT id, company_code, plant_code, item_id, period_key, mat_cost, labor_cost, oh_cost, total_std_cost
        FROM erp.cost_std
        WHERE ($1::text IS NULL OR company_code = $1)
          AND ($2::text IS NULL OR period_key = $2)
        ORDER BY period_key DESC, created_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows.into_iter().map(|r| json!({
        "id": r.0, "companyCode": r.1, "plantCode": r.2, "itemId": r.3, "periodKey": r.4,
        "matCost": r.5, "laborCost": r.6, "ohCost": r.7, "totalStdCost": r.8,
    })).collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertCostStdDto {
    company_code: Option<String>,
    plant_code: Option<String>,
    item_id: Uuid,
    period_key: String,
    mat_cost: Decimal,
    labor_cost: Decimal,
    oh_cost: Decimal,
}

async fn upsert_cost_standard(
    State(state): State<AppState>,
    Json(dto): Json<UpsertCostStdDto>,
) -> Result<Json<Value>, AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let pc = dto.plant_code.unwrap_or_else(|| "P01".to_string());
    let total = dto.mat_cost + dto.labor_cost + dto.oh_cost;
    let id = Uuid::now_v7();
    let row: (Uuid, Decimal) = sqlx::query_as(
        r#"
        INSERT INTO erp.cost_std (id, company_code, plant_code, item_id, period_key, mat_cost, labor_cost, oh_cost, total_std_cost)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (company_code, plant_code, item_id, period_key)
        DO UPDATE SET mat_cost = EXCLUDED.mat_cost, labor_cost = EXCLUDED.labor_cost, oh_cost = EXCLUDED.oh_cost, total_std_cost = EXCLUDED.total_std_cost
        RETURNING id, total_std_cost
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(&pc)
    .bind(dto.item_id)
    .bind(&dto.period_key)
    .bind(dto.mat_cost)
    .bind(dto.labor_cost)
    .bind(dto.oh_cost)
    .bind(total)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({ "id": row.0, "totalStdCost": row.1 })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExecuteCostRunDto {
    company_code: Option<String>,
    period_key: String,
    allocation_basis: Option<String>, // default: LABOR_HOUR
    pool_overhead: Decimal,
    total_driver: Decimal,
    item_id: Uuid,
    std_qty: Decimal,
    actual_qty: Decimal,
    std_price: Decimal,
    actual_price: Decimal,
}

async fn execute_cost_run(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<ExecuteCostRunDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    ensure_period_open(&state.pool, &cc, &dto.period_key).await?;
    let basis = dto
        .allocation_basis
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("LABOR_HOUR")
        .to_uppercase();
    if !matches!(basis.as_str(), "LABOR_HOUR" | "QTY") {
        return Err(AppError::bad_request("allocationBasis는 LABOR_HOUR 또는 QTY 여야 합니다"));
    }

    let rate = if dto.total_driver > Decimal::ZERO {
        (dto.pool_overhead / dto.total_driver).round_dp(4)
    } else {
        Decimal::ZERO
    };
    let price_variance = ((dto.actual_price - dto.std_price) * dto.actual_qty).round_dp(4);
    let usage_variance = ((dto.actual_qty - dto.std_qty) * dto.std_price).round_dp(4);
    let total_variance = price_variance + usage_variance;

    let run_id = Uuid::now_v7();
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO erp.cost_runs (id, company_code, period_key, cost_type, total_cost)
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(run_id)
    .bind(&cc)
    .bind(&dto.period_key)
    .bind(format!("ACTUAL_{basis}"))
    .bind(dto.actual_price * dto.actual_qty + dto.pool_overhead)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.cost_allocations (id, cost_run_id, company_code, period_key, allocation_basis, pool_overhead, total_driver, rate_per_unit)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(run_id)
    .bind(&cc)
    .bind(&dto.period_key)
    .bind(&basis)
    .bind(dto.pool_overhead)
    .bind(dto.total_driver)
    .bind(rate)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.cost_variances
            (id, cost_run_id, company_code, period_key, item_id, std_qty, actual_qty, std_price, actual_price, price_variance, usage_variance, total_variance)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(run_id)
    .bind(&cc)
    .bind(&dto.period_key)
    .bind(dto.item_id)
    .bind(dto.std_qty)
    .bind(dto.actual_qty)
    .bind(dto.std_price)
    .bind(dto.actual_price)
    .bind(price_variance)
    .bind(usage_variance)
    .bind(total_variance)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "cost_runs",
        &run_id.to_string(),
        "EXECUTE",
        None,
        Some(json!({ "periodKey": dto.period_key, "basis": basis, "rate": rate, "totalVariance": total_variance })),
        actor_sub,
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "costRunId": run_id,
            "periodKey": dto.period_key,
            "allocationBasis": basis,
            "overheadRate": rate,
            "priceVariance": price_variance,
            "usageVariance": usage_variance,
            "totalVariance": total_variance,
        })),
    ))
}

async fn list_cost_variances(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let pk = q.period_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, Uuid, String, Uuid, Decimal, Decimal, Decimal, Decimal, Decimal, Decimal, Decimal)> = sqlx::query_as(
        r#"
        SELECT id, cost_run_id, period_key, item_id, std_qty, actual_qty, std_price, actual_price,
               price_variance, usage_variance, total_variance
        FROM erp.cost_variances
        WHERE ($1::text IS NULL OR company_code = $1)
          AND ($2::text IS NULL OR period_key = $2)
        ORDER BY created_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows.into_iter().map(|r| json!({
        "id": r.0, "costRunId": r.1, "periodKey": r.2, "itemId": r.3,
        "stdQty": r.4, "actualQty": r.5, "stdPrice": r.6, "actualPrice": r.7,
        "priceVariance": r.8, "usageVariance": r.9, "totalVariance": r.10,
    })).collect::<Vec<_>>())))
}
