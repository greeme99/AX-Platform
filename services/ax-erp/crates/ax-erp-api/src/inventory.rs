use std::collections::HashMap;

use axum::{
    extract::{Extension, Path, Query, State},
    routing::{get, post},
    Json, Router,
};
use erp_core::{auth::Actor, next_code, AppError};
use erp_domain::inventory::{
    is_lot_reconciliation_ok, normalize_serial_status, plan_fifo_consumption, InventoryItem, Lot,
    LotReconciliationRow, SerialNumber, UpdateSerialStatusDto,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryQuery {
    pub warehouse_code: Option<String>,
    pub item_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdjustInventoryDto {
    pub warehouse_code: String,
    pub item_id: Uuid,
    pub company_code: Option<String>,
    pub plant_code: Option<String>,
    pub tx_type: Option<String>,
    pub qty_delta: Decimal,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/inventory", get(list_inventory))
        .route("/inventory/adjust", post(adjust_inventory))
        .route("/lots", get(list_lots))
        .route("/lots/reconciliation", get(lot_reconciliation))
        .route("/serials/:serial_no/status", post(update_serial_status))
}

async fn list_inventory(
    State(state): State<AppState>,
    Query(q): Query<InventoryQuery>,
) -> Result<Json<Vec<InventoryItem>>, AppError> {
    let items: Vec<InventoryItem> = match (q.warehouse_code, q.item_id) {
        (Some(wh), Some(item)) => {
            sqlx::query_as(
                "SELECT * FROM erp.inventory WHERE warehouse_code = $1 AND item_id = $2 ORDER BY warehouse_code, item_id",
            )
            .bind(wh)
            .bind(item)
            .fetch_all(&state.pool)
            .await?
        }
        (Some(wh), None) => {
            sqlx::query_as(
                "SELECT * FROM erp.inventory WHERE warehouse_code = $1 ORDER BY warehouse_code, item_id",
            )
            .bind(wh)
            .fetch_all(&state.pool)
            .await?
        }
        (None, Some(item)) => {
            sqlx::query_as(
                "SELECT * FROM erp.inventory WHERE item_id = $1 ORDER BY warehouse_code, item_id",
            )
            .bind(item)
            .fetch_all(&state.pool)
            .await?
        }
        (None, None) => {
            sqlx::query_as("SELECT * FROM erp.inventory ORDER BY warehouse_code, item_id")
                .fetch_all(&state.pool)
                .await?
        }
    };
    Ok(Json(items))
}

async fn list_lots(
    State(state): State<AppState>,
    Query(q): Query<InventoryQuery>,
) -> Result<Json<Vec<Lot>>, AppError> {
    let lots: Vec<Lot> = match (q.warehouse_code, q.item_id) {
        (Some(wh), Some(item)) => {
            sqlx::query_as(
                "SELECT * FROM erp.lots WHERE warehouse_code = $1 AND item_id = $2 ORDER BY received_at ASC, id ASC",
            )
            .bind(wh)
            .bind(item)
            .fetch_all(&state.pool)
            .await?
        }
        (Some(wh), None) => {
            sqlx::query_as(
                "SELECT * FROM erp.lots WHERE warehouse_code = $1 ORDER BY received_at ASC, id ASC",
            )
            .bind(wh)
            .fetch_all(&state.pool)
            .await?
        }
        (None, Some(item)) => {
            sqlx::query_as(
                "SELECT * FROM erp.lots WHERE item_id = $1 ORDER BY received_at ASC, id ASC",
            )
            .bind(item)
            .fetch_all(&state.pool)
            .await?
        }
        (None, None) => {
            sqlx::query_as("SELECT * FROM erp.lots ORDER BY received_at ASC, id ASC")
                .fetch_all(&state.pool)
                .await?
        }
    };
    Ok(Json(lots))
}

async fn lot_reconciliation(
    State(state): State<AppState>,
) -> Result<Json<Vec<LotReconciliationRow>>, AppError> {
    let inv_rows: Vec<(String, Uuid, Decimal)> =
        sqlx::query_as("SELECT warehouse_code, item_id, qty_on_hand FROM erp.inventory")
            .fetch_all(&state.pool)
            .await?;

    let lot_sums: Vec<(String, Uuid, Decimal)> = sqlx::query_as(
        "SELECT warehouse_code, item_id, COALESCE(SUM(remaining_qty), 0) FROM erp.lots WHERE remaining_qty > 0 GROUP BY warehouse_code, item_id",
    )
    .fetch_all(&state.pool)
    .await?;

    let mut lot_map: HashMap<(String, Uuid), Decimal> = HashMap::new();
    for (wh, item, sum) in lot_sums {
        lot_map.insert((wh, item), sum);
    }

    let mut rows = Vec::with_capacity(inv_rows.len());
    for (wh, item, on_hand) in inv_rows {
        let active_lot_total = lot_map.remove(&(wh.clone(), item)).unwrap_or(Decimal::ZERO);
        rows.push(LotReconciliationRow {
            warehouse_code: wh,
            item_id: item,
            qty_on_hand: on_hand,
            active_lot_total,
            untracked_qty: on_hand - active_lot_total,
            consistent: is_lot_reconciliation_ok(on_hand, active_lot_total),
        });
    }
    for ((wh, item), active_lot_total) in lot_map {
        rows.push(LotReconciliationRow {
            warehouse_code: wh,
            item_id: item,
            qty_on_hand: Decimal::ZERO,
            active_lot_total,
            untracked_qty: -active_lot_total,
            consistent: is_lot_reconciliation_ok(Decimal::ZERO, active_lot_total),
        });
    }

    Ok(Json(rows))
}

async fn update_serial_status(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(serial_no): Path<String>,
    Json(dto): Json<UpdateSerialStatusDto>,
) -> Result<Json<SerialNumber>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:operator", "erp:supervisor", "erp:admin"])?;
    }
    let next = normalize_serial_status(&dto.status)?;
    let serial: SerialNumber = sqlx::query_as(
        r#"
        UPDATE erp.serial_numbers
        SET status = $2, updated_at = NOW()
        WHERE serial_no = $1
        RETURNING *
        "#,
    )
    .bind(serial_no)
    .bind(next)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::not_found("시리얼 번호를 찾을 수 없습니다"))?;

    Ok(Json(serial))
}

/// Records an inbound inventory increase + creates a traceable LOT inside the caller's transaction.
pub async fn record_receipt_lot(
    pool: &PgPool,
    tx: &mut Transaction<'_, Postgres>,
    warehouse_code: &str,
    item_id: Uuid,
    company_code: &str,
    qty: Decimal,
    ref_type: &str,
    ref_id: Uuid,
) -> Result<String, AppError> {
    sqlx::query(
        r#"
        INSERT INTO erp.inventory (id, warehouse_code, item_id, company_code, qty_on_hand, updated_at)
        VALUES ($1, $2, $3, $4, $5, NOW())
        ON CONFLICT (warehouse_code, item_id) DO UPDATE SET
            qty_on_hand = erp.inventory.qty_on_hand + EXCLUDED.qty_on_hand,
            updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(warehouse_code)
    .bind(item_id)
    .bind(company_code)
    .bind(qty)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.inventory_tx (id, warehouse_code, item_id, tx_type, qty_delta, ref_type, ref_id)
        VALUES ($1, $2, $3, 'IN', $4, $5, $6)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(warehouse_code)
    .bind(item_id)
    .bind(qty)
    .bind(ref_type)
    .bind(ref_id)
    .execute(&mut **tx)
    .await?;

    let lot_no = next_code(pool, "LOT").await?;
    sqlx::query(
        r#"
        INSERT INTO erp.lots (id, lot_no, warehouse_code, item_id, initial_qty, remaining_qty, ref_type, ref_id)
        VALUES ($1, $2, $3, $4, $5, $5, $6, $7)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(&lot_no)
    .bind(warehouse_code)
    .bind(item_id)
    .bind(qty)
    .bind(ref_type)
    .bind(ref_id)
    .execute(&mut **tx)
    .await?;

    Ok(lot_no)
}

/// Records an outbound inventory decrease and FIFO-consumes available lots (safe if untracked stock exists).
pub async fn record_issue_fifo_lots(
    tx: &mut Transaction<'_, Postgres>,
    warehouse_code: &str,
    item_id: Uuid,
    company_code: &str,
    qty: Decimal,
    ref_type: &str,
    ref_id: Uuid,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO erp.inventory (id, warehouse_code, item_id, company_code, qty_on_hand, updated_at)
        VALUES ($1, $2, $3, $4, -$5, NOW())
        ON CONFLICT (warehouse_code, item_id) DO UPDATE SET
            qty_on_hand = erp.inventory.qty_on_hand - $5,
            updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(warehouse_code)
    .bind(item_id)
    .bind(company_code)
    .bind(qty)
    .execute(&mut **tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.inventory_tx (id, warehouse_code, item_id, tx_type, qty_delta, ref_type, ref_id)
        VALUES ($1, $2, $3, 'OUT', -$4, $5, $6)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(warehouse_code)
    .bind(item_id)
    .bind(qty)
    .bind(ref_type)
    .bind(ref_id)
    .execute(&mut **tx)
    .await?;

    let active_lots: Vec<(Uuid, Decimal)> = sqlx::query_as(
        r#"
        SELECT id, remaining_qty
        FROM erp.lots
        WHERE warehouse_code = $1 AND item_id = $2 AND remaining_qty > 0
        ORDER BY received_at ASC, id ASC
        FOR UPDATE
        "#,
    )
    .bind(warehouse_code)
    .bind(item_id)
    .fetch_all(&mut **tx)
    .await?;

    let plan = plan_fifo_consumption(&active_lots, qty);
    for (lot_id, take) in plan {
        sqlx::query("UPDATE erp.lots SET remaining_qty = remaining_qty - $2 WHERE id = $1")
            .bind(lot_id)
            .bind(take)
            .execute(&mut **tx)
            .await?;
        sqlx::query(
            r#"
            INSERT INTO erp.lot_consumptions (id, lot_id, qty, ref_type, ref_id)
            VALUES ($1, $2, $3, $4, $5)
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(lot_id)
        .bind(take)
        .bind(ref_type)
        .bind(ref_id)
        .execute(&mut **tx)
        .await?;
    }

    Ok(())
}

async fn adjust_inventory(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<AdjustInventoryDto>,
) -> Result<Json<InventoryItem>, AppError> {
    if dto.qty_delta == Decimal::ZERO {
        return Err(AppError::bad_request("조정 수량(qtyDelta)은 0일 수 없습니다"));
    }
    let tx_type = dto
        .tx_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("ADJUST")
        .to_uppercase();
    if !matches!(
        tx_type.as_str(),
        "ADJUST" | "TRANSFER_IN" | "TRANSFER_OUT" | "CYCLE_COUNT"
    ) {
        return Err(AppError::bad_request("허용되지 않은 수불 유형입니다"));
    }
    let company_code = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let plant_code = dto.plant_code.unwrap_or_else(|| "P01".to_string());
    let period_key = chrono::Utc::now().format("%Y-%m").to_string();
    crate::platform_ext::ensure_period_open(&state.pool, &company_code, &period_key).await?;
    let tx_id = Uuid::now_v7();

    let mut tx = state.pool.begin().await?;
    sqlx::query(
        r#"
        INSERT INTO erp.inventory_tx (id, warehouse_code, item_id, tx_type, qty_delta, ref_type, ref_id)
        VALUES ($1, $2, $3, $4, $5, 'MANUAL_UI', $1)
        "#,
    )
    .bind(tx_id)
    .bind(&dto.warehouse_code)
    .bind(dto.item_id)
    .bind(&tx_type)
    .bind(dto.qty_delta)
    .execute(&mut *tx)
    .await?;

    let item: InventoryItem = sqlx::query_as(
        r#"
        INSERT INTO erp.inventory (id, warehouse_code, item_id, company_code, plant_code, qty_on_hand)
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (warehouse_code, item_id)
        DO UPDATE SET qty_on_hand = erp.inventory.qty_on_hand + EXCLUDED.qty_on_hand, updated_at = NOW()
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(&dto.warehouse_code)
    .bind(dto.item_id)
    .bind(&company_code)
    .bind(&plant_code)
    .bind(dto.qty_delta)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    crate::platform_ext::write_audit_log(
        &state.pool,
        &company_code,
        &plant_code,
        "inventory_tx",
        &tx_id.to_string(),
        &tx_type,
        None,
        Some(serde_json::json!({
            "warehouseCode": dto.warehouse_code,
            "itemId": dto.item_id,
            "qtyDelta": dto.qty_delta,
            "qtyOnHand": item.qty_on_hand,
        })),
        actor_sub,
    )
    .await;
    Ok(Json(item))
}
