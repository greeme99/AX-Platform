use std::str::FromStr;

use axum::{
    extract::{Extension, Path, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{Duration, Utc};
use erp_core::{auth::Actor, enqueue_outbox, event_types, AppError};
use erp_domain::{ShipmentLotReservationAllocationEvidence, ShipmentLotReservationEvidencePayload};
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::AppState;

const ACTIVE_STATUSES: &[&str] = &[
    "RESERVED",
    "DISPATCH_STARTED",
    "PARTIALLY_ISSUED",
    "RECONCILIATION_REQUIRED",
];

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/shipment-instruction-lines/:line_id/lot-reservations",
            post(create_reservation),
        )
        .route(
            "/shipment-lot-reservations/:reservation_id",
            get(get_reservation),
        )
        .route(
            "/shipment-lot-reservations/:reservation_id/begin-dispatch",
            post(begin_dispatch),
        )
        .route(
            "/shipment-lot-reservations/:reservation_id/cancel",
            post(cancel_reservation),
        )
}

fn require_any_role(actor: &Option<Extension<Actor>>, roles: &[&str]) -> Result<(), AppError> {
    if let Some(Extension(actor)) = actor {
        actor.require_any_role(roles)?;
    }
    Ok(())
}

fn lease_seconds() -> Result<i64, AppError> {
    let raw = std::env::var("ERP_SHIPMENT_LOT_RESERVATION_LEASE_SECONDS")
        .map_err(|_| AppError::conflict("Reservation disabled", "출하 LOT 예약 임대시간이 설정되지 않았습니다"))?;
    let value = raw.parse::<i64>()
        .map_err(|_| AppError::bad_request("출하 LOT 예약 임대시간 설정이 올바르지 않습니다"))?;
    if !(1..=86_400).contains(&value) {
        return Err(AppError::bad_request("출하 LOT 예약 임대시간은 1~86400초여야 합니다"));
    }
    Ok(value)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateReservationDto {
    request_id: Uuid,
    quantity: String,
    uom: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CancelReservationDto {
    no_issue_evidence_ref: String,
}

#[derive(Debug, FromRow)]
struct Header {
    id: Uuid,
    mes_shipment_id: Option<String>,
    request_id: Uuid,
    shipment_instruction_line_id: Uuid,
    item_id: Uuid,
    warehouse_id: Option<Uuid>,
    warehouse_code: String,
    uom: String,
    requested_qty: Decimal,
    issued_qty: Decimal,
    status: String,
    lease_expires_at: chrono::DateTime<Utc>,
    dispatch_started_at: Option<chrono::DateTime<Utc>>,
    resolution_evidence_ref: Option<String>,
}

#[derive(Debug, FromRow, Serialize)]
#[serde(rename_all = "camelCase")]
struct AllocationView {
    allocation_id: Uuid,
    lot_id: Uuid,
    lot_no: String,
    allocation_order: i32,
    reserved_qty: Decimal,
    issued_qty: Decimal,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReservationView {
    reservation_id: Uuid,
    mes_shipment_id: Option<String>,
    request_id: Uuid,
    shipment_instruction_line_id: Uuid,
    item_id: Uuid,
    warehouse_id: Option<Uuid>,
    warehouse_code: String,
    uom: String,
    requested_qty: Decimal,
    issued_qty: Decimal,
    status: String,
    lease_expires_at: chrono::DateTime<Utc>,
    dispatch_started_at: Option<chrono::DateTime<Utc>>,
    resolution_evidence_ref: Option<String>,
    allocations: Vec<AllocationView>,
}

async fn load_reservation(pool: &PgPool, id: Uuid) -> Result<ReservationView, AppError> {
    let h: Header = sqlx::query_as(
        r#"SELECT id, mes_shipment_id, request_id, shipment_instruction_line_id, item_id, warehouse_id, warehouse_code, uom,
                  requested_qty, issued_qty, status, lease_expires_at, dispatch_started_at,
                  resolution_evidence_ref
           FROM erp.shipment_line_lot_reservations WHERE id = $1"#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::not_found("출하 LOT 예약을 찾을 수 없습니다"))?;
    let allocations = sqlx::query_as::<_, AllocationView>(
        r#"SELECT id AS allocation_id, lot_id, lot_no, allocation_order, reserved_qty, issued_qty
           FROM erp.shipment_line_lot_reservation_items
           WHERE reservation_id = $1 ORDER BY allocation_order"#,
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    Ok(ReservationView {
        reservation_id: h.id,
        mes_shipment_id: h.mes_shipment_id,
        request_id: h.request_id,
        shipment_instruction_line_id: h.shipment_instruction_line_id,
        item_id: h.item_id,
        warehouse_id: h.warehouse_id,
        warehouse_code: h.warehouse_code,
        uom: h.uom,
        requested_qty: h.requested_qty,
        issued_qty: h.issued_qty,
        status: h.status,
        lease_expires_at: h.lease_expires_at,
        dispatch_started_at: h.dispatch_started_at,
        resolution_evidence_ref: h.resolution_evidence_ref,
        allocations,
    })
}

async fn create_reservation(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(line_id): Path<Uuid>,
    Json(dto): Json<CreateReservationDto>,
) -> Result<Json<ReservationView>, AppError> {
    require_any_role(&actor, &["erp:operator", "erp:supervisor", "erp:admin"])?;
    let lease = lease_seconds()?;
    let quantity = Decimal::from_str(dto.quantity.trim())
        .map_err(|_| AppError::bad_request("유효하지 않은 출하 예약 수량입니다"))?;
    if quantity <= Decimal::ZERO || quantity.scale() > 3 {
        return Err(AppError::bad_request("출하 예약 수량은 소수 3자리까지의 양수여야 합니다"));
    }
    let uom = dto.uom.trim().to_ascii_uppercase();
    if uom.is_empty() || uom.len() > 10 {
        return Err(AppError::bad_request("출하 예약 UOM이 올바르지 않습니다"));
    }

    let mut tx = state.pool.begin().await?;
    // Serialize identical idempotency keys even when neither request has inserted a row yet.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(dto.request_id.to_string())
        .execute(&mut *tx)
        .await?;

    let replay: Option<Header> = sqlx::query_as(
        r#"SELECT id, mes_shipment_id, request_id, shipment_instruction_line_id, item_id, warehouse_id, warehouse_code, uom,
                  requested_qty, issued_qty, status, lease_expires_at, dispatch_started_at,
                  resolution_evidence_ref
           FROM erp.shipment_line_lot_reservations WHERE request_id = $1"#,
    )
    .bind(dto.request_id)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(existing) = replay {
        if existing.shipment_instruction_line_id != line_id
            || existing.requested_qty != quantity
            || existing.uom != uom
        {
            return Err(AppError::conflict(
                "Idempotency conflict",
                "동일 예약 요청 ID에 다른 출하지시 라인, 수량 또는 UOM이 사용되었습니다",
            ));
        }
        let id = existing.id;
        tx.commit().await?;
        return Ok(Json(load_reservation(&state.pool, id).await?));
    }

    let line: Option<(Uuid, i32, Uuid, Decimal, Decimal, String, String, String, String)> = sqlx::query_as(
        r#"SELECT si.id, si.version, sil.item_id, sil.instructed_qty, sil.issued_qty, sil.uom,
                  si.warehouse_code, si.status, so.company_code
           FROM erp.shipment_instruction_lines sil
           JOIN erp.shipment_instructions si ON si.id = sil.shipment_instruction_id
           JOIN erp.sales_orders so ON so.id = si.sales_order_id
           WHERE sil.id = $1
           FOR UPDATE OF sil, si"#,
    )
    .bind(line_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((shipment_instruction_id, shipment_instruction_version, item_id, instructed_qty, issued_qty, line_uom, warehouse_code, si_status, company_code)) = line else {
        return Err(AppError::not_found("출하지시 라인을 찾을 수 없습니다"));
    };
    if si_status == "CANCELLED" || si_status == "COMPLETED" {
        return Err(AppError::conflict("Invalid shipment state", "취소 또는 완료된 출하지시는 예약할 수 없습니다"));
    }
    if line_uom.trim().to_ascii_uppercase() != uom {
        return Err(AppError::conflict("UOM mismatch", "예약 UOM이 출하지시 라인 UOM과 일치하지 않습니다"));
    }

    let mes_link: Option<(String, Uuid, Uuid, Uuid, Uuid, String, String, String, Decimal)> = sqlx::query_as(
        "SELECT mes_shipment_id, shipment_instruction_id, erp_customer_id, mdm_partner_id, item_id, company_code, warehouse_code, uom, instructed_qty FROM erp.mes_shipment_line_links WHERE shipment_instruction_line_id=$1 FOR SHARE",
    ).bind(line_id).fetch_optional(&mut *tx).await?;
    let Some((mes_shipment_id, linked_instruction_id, linked_customer_id, linked_mdm_id, linked_item_id, linked_company, linked_warehouse, linked_uom, linked_qty)) = mes_link else {
        return Err(AppError::conflict("MES Shipment link pending", "검증된 MES Shipment ID가 ERP에 저장되기 전에는 LOT를 예약할 수 없습니다"));
    };
    let current_customer: Option<(Uuid,)> = sqlx::query_as(
        "SELECT c.id FROM erp.shipment_instructions si JOIN erp.sales_orders so ON so.id=si.sales_order_id JOIN erp.customers c ON c.id=so.customer_id WHERE si.id=$1 AND c.id=$2 AND c.mdm_partner_id=$3 AND c.mdm_version>0 AND c.customer_role_active=TRUE AND c.status='ACTIVE' AND c.company_code=$4 FOR SHARE OF c",
    ).bind(shipment_instruction_id).bind(linked_customer_id).bind(linked_mdm_id).bind(&company_code).fetch_optional(&mut *tx).await?;
    if current_customer.is_none() || linked_instruction_id != shipment_instruction_id || linked_item_id != item_id ||
        linked_company != company_code || linked_warehouse != warehouse_code || linked_uom.trim().to_ascii_uppercase() != uom ||
        linked_qty != instructed_qty || mes_shipment_id.trim().is_empty() {
        return Err(AppError::conflict("MES Shipment link mismatch", "ERP 출하지시·고객·품목·창고와 MES Shipment 연결이 일치하지 않습니다"));
    }

    let item_master: Option<(String, String, String)> = sqlx::query_as(
        "SELECT base_uom, status, company_code FROM erp.item_references WHERE item_id=$1",
    )
    .bind(item_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((base_uom, item_status, item_company)) = item_master else {
        return Err(AppError::conflict("Item master missing", "ERP 품목 기준정보가 없어 출하 LOT 예약을 진행할 수 없습니다"));
    };
    if item_status != "ACTIVE" || item_company != company_code || base_uom.trim().to_ascii_uppercase() != uom {
        return Err(AppError::conflict("Item master mismatch", "출하지시 품목의 활성 상태, 회사 또는 ERP 기본 UOM이 일치하지 않습니다"));
    }
    let warehouse_master: Option<(Uuid, String, String)> = sqlx::query_as(
        "SELECT warehouse_id, company_code, status FROM erp.warehouse_references WHERE warehouse_code=$1 AND company_code=$2",
    )
    .bind(&warehouse_code)
    .bind(&company_code)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((warehouse_id, warehouse_company, warehouse_status)) = warehouse_master else {
        return Err(AppError::conflict("Warehouse master missing", "출하지시 창고의 ERP 기준정보가 없습니다"));
    };
    if warehouse_status != "ACTIVE" || warehouse_company != company_code {
        return Err(AppError::conflict("Warehouse master mismatch", "출하지시 창고가 활성 상태가 아니거나 회사가 일치하지 않습니다"));
    }

    let active_line_reserved: (Decimal,) = sqlx::query_as(
        r#"SELECT COALESCE(SUM(requested_qty - issued_qty), 0)
           FROM erp.shipment_line_lot_reservations
           WHERE shipment_instruction_line_id = $1 AND status = ANY($2)"#,
    )
    .bind(line_id)
    .bind(ACTIVE_STATUSES)
    .fetch_one(&mut *tx)
    .await?;
    let line_available = instructed_qty - issued_qty - active_line_reserved.0;
    if quantity > line_available {
        return Err(AppError::conflict("Line quantity exceeded", "예약 수량이 출하지시 라인의 미출고 수량을 초과합니다"));
    }

    let inventory_row: Option<(Decimal, String)> = sqlx::query_as(
        "SELECT qty_on_hand, company_code FROM erp.inventory WHERE warehouse_code=$1 AND item_id=$2 FOR UPDATE",
    )
    .bind(&warehouse_code)
    .bind(item_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((on_hand, inventory_company)) = inventory_row else {
        return Err(AppError::conflict("Inventory missing", "출하 품목의 ERP 창고 재고 원장이 없습니다"));
    };
    if inventory_company != company_code {
        return Err(AppError::conflict("Inventory company mismatch", "출하 지시 회사와 ERP 재고 원장 회사가 다릅니다"));
    }
    let active_item_reserved: (Decimal,) = sqlx::query_as(
        r#"SELECT COALESCE(SUM(requested_qty - issued_qty), 0)
           FROM erp.shipment_line_lot_reservations
           WHERE warehouse_code=$1 AND item_id=$2 AND status = ANY($3)"#,
    )
    .bind(&warehouse_code)
    .bind(item_id)
    .bind(ACTIVE_STATUSES)
    .fetch_one(&mut *tx)
    .await?;
    if quantity > on_hand - active_item_reserved.0 {
        return Err(AppError::conflict("Inventory quantity exceeded", "예약 수량이 창고 품목별 미예약 ERP 재고를 초과합니다"));
    }

    let lots: Vec<(Uuid, String, Decimal)> = sqlx::query_as(
        r#"SELECT id, lot_no, remaining_qty FROM erp.lots
           WHERE warehouse_code = $1 AND item_id = $2 AND remaining_qty > 0
           ORDER BY received_at ASC, id ASC
           FOR UPDATE"#,
    )
    .bind(&warehouse_code)
    .bind(item_id)
    .fetch_all(&mut *tx)
    .await?;
    let mut planned = Vec::new();
    let mut remaining = quantity;
    for (lot_id, lot_no, remaining_qty) in lots {
        let reserved: (Decimal,) = sqlx::query_as(
            r#"SELECT COALESCE(SUM(ri.reserved_qty - ri.issued_qty), 0)
               FROM erp.shipment_line_lot_reservation_items ri
               JOIN erp.shipment_line_lot_reservations r ON r.id = ri.reservation_id
               WHERE ri.lot_id = $1 AND r.status = ANY($2)"#,
        )
        .bind(lot_id)
        .bind(ACTIVE_STATUSES)
        .fetch_one(&mut *tx)
        .await?;
        let available = (remaining_qty - reserved.0).max(Decimal::ZERO);
        let take = available.min(remaining);
        if take > Decimal::ZERO {
            planned.push((lot_id, lot_no, take));
            remaining -= take;
        }
        if remaining <= Decimal::ZERO {
            break;
        }
    }
    if remaining > Decimal::ZERO {
        return Err(AppError::conflict("Insufficient LOT quantity", "FIFO LOT 잔량에서 예약 수량을 확보할 수 없습니다"));
    }

    let reservation_id = Uuid::now_v7();
    let expires = Utc::now() + Duration::seconds(lease);
    sqlx::query(
        r#"INSERT INTO erp.shipment_line_lot_reservations
           (id, request_id, shipment_instruction_line_id, item_id, warehouse_id, warehouse_code, uom,
            requested_qty, status, lease_expires_at, mes_shipment_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'RESERVED',$9,$10)"#,
    )
    .bind(reservation_id)
    .bind(dto.request_id)
    .bind(line_id)
    .bind(item_id)
    .bind(warehouse_id)
    .bind(&warehouse_code)
    .bind(&uom)
    .bind(quantity)
    .bind(expires)
    .bind(&mes_shipment_id)
    .execute(&mut *tx)
    .await?;
    let mut evidence_allocations = Vec::new();
    for (idx, (lot_id, lot_no, qty)) in planned.into_iter().enumerate() {
        let allocation_id = Uuid::now_v7();
        sqlx::query(
            r#"INSERT INTO erp.shipment_line_lot_reservation_items
               (id, reservation_id, lot_id, lot_no, allocation_order, reserved_qty)
               VALUES ($1,$2,$3,$4,$5,$6)"#,
        )
        .bind(allocation_id)
        .bind(reservation_id)
        .bind(lot_id)
        .bind(&lot_no)
        .bind((idx + 1) as i32)
        .bind(qty)
        .execute(&mut *tx)
        .await?;
        evidence_allocations.push(ShipmentLotReservationAllocationEvidence {
            allocation_id,
            lot_id,
            lot_no,
            allocation_order: (idx + 1) as i32,
            reserved_qty: qty.to_string(),
        });
    }
    let evidence = ShipmentLotReservationEvidencePayload {
        shipment_instruction_id,
        shipment_instruction_version,
        shipment_instruction_line_id: line_id,
        reservation_id,
        mes_shipment_id,
        request_id: dto.request_id,
        item_id,
        company_code,
        warehouse_id,
        warehouse_code,
        uom: uom.clone(),
        requested_qty: quantity.to_string(),
        allocations: evidence_allocations,
    };
    enqueue_outbox(&mut tx, event_types::SHIPMENT_LOT_RESERVATION_CREATED, &evidence).await?;
    tx.commit().await?;
    Ok(Json(load_reservation(&state.pool, reservation_id).await?))
}

async fn get_reservation(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(reservation_id): Path<Uuid>,
) -> Result<Json<ReservationView>, AppError> {
    require_any_role(&actor, &["erp:operator", "erp:supervisor", "erp:admin"])?;
    Ok(Json(load_reservation(&state.pool, reservation_id).await?))
}

async fn begin_dispatch(
    actor: Option<Extension<Actor>>,
) -> Result<Json<ReservationView>, AppError> {
    require_any_role(&actor, &["erp:operator", "erp:supervisor", "erp:admin"])?;
    Err(AppError::conflict(
        "Authenticated MES HOLD gate unavailable",
        "인증된 MES HOLD gate 서비스 연결이 없어 ERP 출고 시작을 차단했습니다. HOLD 검증과 서비스 신원 계약이 연결된 뒤 재시도하세요",
    ))
}

async fn cancel_reservation(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(reservation_id): Path<Uuid>,
    Json(dto): Json<CancelReservationDto>,
) -> Result<Json<ReservationView>, AppError> {
    require_any_role(&actor, &["erp:supervisor", "erp:admin"])?;
    let evidence = dto.no_issue_evidence_ref.trim();
    if evidence.is_empty() || evidence.len() > 500 {
        return Err(AppError::bad_request("실물 미이동 증거 참조가 필요합니다"));
    }
    let mut tx = state.pool.begin().await?;
    let current: Option<Header> = sqlx::query_as(
        r#"SELECT id, mes_shipment_id, request_id, shipment_instruction_line_id, item_id, warehouse_id, warehouse_code, uom,
                  requested_qty, issued_qty, status, lease_expires_at, dispatch_started_at,
                  resolution_evidence_ref
           FROM erp.shipment_line_lot_reservations WHERE id = $1 FOR UPDATE"#,
    )
    .bind(reservation_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(current) = current else { return Err(AppError::not_found("출하 LOT 예약을 찾을 수 없습니다")); };
    if current.status == "CANCELLED" {
        if current.resolution_evidence_ref.as_deref() != Some(evidence) {
            return Err(AppError::conflict("Idempotency conflict", "취소 재시도 증거가 기존 결과와 다릅니다"));
        }
        tx.commit().await?;
        return Ok(Json(load_reservation(&state.pool, reservation_id).await?));
    }
    if current.status != "RESERVED" || current.dispatch_started_at.is_some() {
        return Err(AppError::conflict("Dispatch already started", "출고 시작 또는 대사 상태의 예약은 취소할 수 없습니다"));
    }
    if current.lease_expires_at <= Utc::now() {
        sqlx::query(
            r#"UPDATE erp.shipment_line_lot_reservations
               SET status='RECONCILIATION_REQUIRED', updated_at=NOW() WHERE id=$1"#,
        )
        .bind(reservation_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Err(AppError::conflict("Reservation expired", "임대 만료 후에는 미이동 결과를 대사해야 합니다"));
    }
    sqlx::query(
        r#"UPDATE erp.shipment_line_lot_reservations
           SET status='CANCELLED', resolution_evidence_ref=$2, updated_at=NOW() WHERE id=$1"#,
    )
    .bind(reservation_id)
    .bind(evidence)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(Json(load_reservation(&state.pool, reservation_id).await?))
}

pub async fn has_active_line_reservation(
    tx: &mut Transaction<'_, Postgres>,
    line_id: Uuid,
) -> Result<bool, AppError> {
    let (found,): (bool,) = sqlx::query_as(
        "SELECT EXISTS(SELECT 1 FROM erp.shipment_line_lot_reservations WHERE shipment_instruction_line_id=$1 AND status = ANY($2))",
    )
    .bind(line_id)
    .bind(ACTIVE_STATUSES)
    .fetch_one(&mut **tx)
    .await?;
    Ok(found)
}

pub async fn apply_reserved_issue(
    tx: &mut Transaction<'_, Postgres>,
    reservation_id: Uuid,
    line_id: Uuid,
    item_id: Uuid,
    warehouse_code: &str,
    company_code: &str,
    qty: Decimal,
    event_id: Uuid,
) -> Result<(), AppError> {
    if qty <= Decimal::ZERO || qty.scale() > 3 {
        return Err(AppError::bad_request("출고 수량은 소수 3자리까지의 양수여야 합니다"));
    }
    let inventory_row: Option<(Decimal, String)> = sqlx::query_as(
        "SELECT qty_on_hand, company_code FROM erp.inventory WHERE warehouse_code=$1 AND item_id=$2 FOR UPDATE",
    )
    .bind(warehouse_code)
    .bind(item_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((on_hand, inventory_company)) = inventory_row else {
        return Err(AppError::conflict("Inventory missing", "출하 품목의 ERP 창고 재고 원장이 없습니다"));
    };
    if inventory_company != company_code || on_hand < qty {
        return Err(AppError::conflict("Inventory quantity changed", "ERP 재고 또는 회사 코드가 예약 출고를 허용하지 않습니다"));
    }
    let current: Option<Header> = sqlx::query_as(
        r#"SELECT id, mes_shipment_id, request_id, shipment_instruction_line_id, item_id, warehouse_id, warehouse_code, uom,
                  requested_qty, issued_qty, status, lease_expires_at, dispatch_started_at,
                  resolution_evidence_ref
           FROM erp.shipment_line_lot_reservations WHERE id=$1 FOR UPDATE"#,
    )
    .bind(reservation_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(current) = current else { return Err(AppError::not_found("출하 LOT 예약을 찾을 수 없습니다")); };
    if current.shipment_instruction_line_id != line_id
        || current.item_id != item_id
        || current.warehouse_code != warehouse_code
    {
        return Err(AppError::conflict("Reservation mismatch", "출고 이벤트의 라인, 품목 또는 창고가 예약과 다릅니다"));
    }
    let item_master: Option<(String, String)> = sqlx::query_as(
        "SELECT base_uom, company_code FROM erp.item_references WHERE item_id=$1 AND status='ACTIVE'",
    )
    .bind(item_id)
    .fetch_optional(&mut **tx)
    .await?;
    let warehouse_master: Option<(String,)> = sqlx::query_as(
        "SELECT company_code FROM erp.warehouse_references WHERE warehouse_code=$1 AND company_code=$2 AND status='ACTIVE'",
    )
    .bind(warehouse_code)
    .bind(company_code)
    .fetch_optional(&mut **tx)
    .await?;
    let Some((base_uom, item_company)) = item_master else {
        return Err(AppError::conflict("Item master unavailable", "ERP 품목 기준정보가 비활성 또는 미등록 상태입니다"));
    };
    if item_company != company_code || base_uom.trim().to_ascii_uppercase() != current.uom {
        return Err(AppError::conflict("UOM or company mismatch", "예약 UOM 또는 품목 회사가 ERP 기본 기준과 다릅니다"));
    }
    if warehouse_master.is_none() {
        return Err(AppError::conflict("Warehouse master unavailable", "ERP 출하지시 창고가 비활성 또는 미등록 상태입니다"));
    }
    if current.dispatch_started_at.is_none()
        || !matches!(current.status.as_str(), "DISPATCH_STARTED" | "PARTIALLY_ISSUED" | "RECONCILIATION_REQUIRED")
    {
        return Err(AppError::conflict("Invalid reservation state", "출고 시작된 예약만 LOT를 소비할 수 있습니다"));
    }
    if qty > current.requested_qty - current.issued_qty {
        return Err(AppError::conflict("Reservation quantity exceeded", "출고 수량이 LOT 예약 잔량을 초과합니다"));
    }
    let mut allocations: Vec<(Uuid, Uuid, Decimal, Decimal)> = sqlx::query_as(
        r#"SELECT id, lot_id, reserved_qty, issued_qty
           FROM erp.shipment_line_lot_reservation_items
           WHERE reservation_id=$1 ORDER BY allocation_order FOR UPDATE"#,
    )
    .bind(reservation_id)
    .fetch_all(&mut **tx)
    .await?;
    let mut remaining = qty;
    for (allocation_id, lot_id, reserved_qty, issued_qty) in allocations.iter_mut() {
        let take = (*reserved_qty - *issued_qty).min(remaining);
        if take <= Decimal::ZERO { continue; }
        let (lot_updated,): (bool,) = sqlx::query_as(
            "UPDATE erp.lots SET remaining_qty=remaining_qty-$2 WHERE id=$1 AND remaining_qty >= $2 RETURNING TRUE",
        )
        .bind(*lot_id)
        .bind(take)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::conflict("LOT quantity changed", "예약 LOT 잔량이 예약 수량보다 작아 대사가 필요합니다"))?;
        let _ = lot_updated;
        sqlx::query(
            "UPDATE erp.shipment_line_lot_reservation_items SET issued_qty=issued_qty+$2 WHERE id=$1",
        )
        .bind(*allocation_id)
        .bind(take)
        .execute(&mut **tx)
        .await?;
        sqlx::query(
            "INSERT INTO erp.lot_consumptions (id,lot_id,qty,ref_type,ref_id) VALUES ($1,$2,$3,'GOODS_ISSUE',$4)",
        )
        .bind(Uuid::now_v7())
        .bind(*lot_id)
        .bind(take)
        .bind(event_id)
        .execute(&mut **tx)
        .await?;
        remaining -= take;
        *issued_qty += take;
        if remaining <= Decimal::ZERO { break; }
    }
    if remaining > Decimal::ZERO {
        return Err(AppError::conflict("Reservation allocation incomplete", "예약 LOT 할당 합계가 출고 수량보다 작습니다"));
    }
    sqlx::query(
        "UPDATE erp.inventory SET qty_on_hand=qty_on_hand-$3, updated_at=NOW() WHERE warehouse_code=$1 AND item_id=$2",
    )
    .bind(warehouse_code)
    .bind(item_id)
    .bind(qty)
    .execute(&mut **tx)
    .await?;
    sqlx::query(
        "INSERT INTO erp.inventory_tx (id,warehouse_code,item_id,tx_type,qty_delta,ref_type,ref_id) VALUES ($1,$2,$3,'OUT',$4,'GOODS_ISSUE',$5)",
    )
    .bind(Uuid::now_v7())
    .bind(warehouse_code)
    .bind(item_id)
    .bind(-qty)
    .bind(event_id)
    .execute(&mut **tx)
    .await?;
    let new_issued = current.issued_qty + qty;
    let new_status = if new_issued >= current.requested_qty { "COMMITTED" } else { "PARTIALLY_ISSUED" };
    sqlx::query(
        "UPDATE erp.shipment_line_lot_reservations SET issued_qty=$2,status=$3,updated_at=NOW() WHERE id=$1",
    )
    .bind(reservation_id)
    .bind(new_issued)
    .bind(new_status)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
