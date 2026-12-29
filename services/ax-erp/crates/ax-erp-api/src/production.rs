use std::collections::HashMap;

use axum::{
    extract::{Extension, Path, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use erp_core::{
    auth::Actor, claim_inbox_event, enqueue_outbox, event_types, next_code, AppError,
    DomainEventEnvelope,
};
use erp_domain::{
    production::{
        assert_mo_cancellable, assert_mo_releasable, assert_mo_reportable, compute_mo_status,
        compute_mrp_shortage, evaluate_mes_review_status, BomItem, CloseProductionPeriodDto,
        CreateProductionOrderDto, CreateReworkOrderDto, MesCompletionPayload, MesCompletionRecord,
        MrpRequirementRow, ProductionOrder, ProductionOrderEventPayload, ProductionPeriodClose,
        ProductionResult, RecordProductionResultDto, ReworkOrder, UpsertBomItemDto,
    },
    PaginatedResponse,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::{PgPool, Postgres, Transaction};
use uuid::Uuid;

use crate::{inventory, verify_internal_secret, AppState};

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub status: Option<String>,
    pub page: Option<i64>,
    pub size: Option<i64>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/production/bom", get(list_bom_items).post(upsert_bom_item))
        .route(
            "/production-orders",
            get(list_production_orders).post(create_production_order),
        )
        .route("/production-orders/:id", get(get_production_order))
        .route("/production-orders/:id/release", post(release_production_order))
        .route("/production-orders/:id/cancel", post(cancel_production_order))
        .route(
            "/production-orders/:id/results",
            post(record_production_result),
        )
        .route("/production/mrp", get(run_mrp))
        .route(
            "/production/reworks",
            get(list_reworks).post(create_rework),
        )
        .route("/production/reworks/:id/complete", post(complete_rework))
        .route(
            "/production/closes",
            get(list_period_closes).post(close_period),
        )
        .route("/production/mes-completions", get(list_mes_completions))
}

async fn assert_period_not_closed(
    tx: &mut Transaction<'_, Postgres>,
    company_code: &str,
    period_key: &str,
) -> Result<(), AppError> {
    let closed: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM erp.production_period_closes WHERE company_code = $1 AND period_key = $2",
    )
    .bind(company_code)
    .bind(period_key)
    .fetch_optional(&mut **tx)
    .await?;

    if closed.is_some() {
        return Err(AppError::conflict(
            "Period closed",
            format!("생산 마감된 기간({period_key})에는 실적을 등록할 수 없습니다"),
        ));
    }
    Ok(())
}

async fn load_mo(pool: &PgPool, id: Uuid) -> Result<ProductionOrder, AppError> {
    sqlx::query_as("SELECT * FROM erp.production_orders WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("생산오더를 찾을 수 없습니다"))
}

// --- BOM ---

async fn list_bom_items(State(state): State<AppState>) -> Result<Json<Vec<BomItem>>, AppError> {
    let items: Vec<BomItem> =
        sqlx::query_as("SELECT * FROM erp.bom_items ORDER BY parent_item_id, component_item_id")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn upsert_bom_item(
    State(state): State<AppState>,
    Json(dto): Json<UpsertBomItemDto>,
) -> Result<(StatusCode, Json<BomItem>), AppError> {
    if dto.qty_per <= Decimal::ZERO {
        return Err(AppError::bad_request("BOM 소요량(qtyPer)은 0보다 커야 합니다"));
    }
    let item: BomItem = sqlx::query_as(
        r#"
        INSERT INTO erp.bom_items (id, parent_item_id, component_item_id, qty_per, uom)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (parent_item_id, component_item_id) DO UPDATE SET
            qty_per = EXCLUDED.qty_per,
            uom = EXCLUDED.uom
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.parent_item_id)
    .bind(dto.component_item_id)
    .bind(dto.qty_per)
    .bind(dto.uom.unwrap_or_else(|| "EA".to_string()))
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(item)))
}

// --- Production Orders ---

async fn list_production_orders(
    State(state): State<AppState>,
    Query(query): Query<ListQuery>,
) -> Result<Json<PaginatedResponse<ProductionOrder>>, AppError> {
    let page = query.page.unwrap_or(1).max(1);
    let size = query.size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * size;

    let (items, total) = match query.status {
        Some(ref st) if !st.trim().is_empty() => {
            let items: Vec<ProductionOrder> = sqlx::query_as(
                "SELECT * FROM erp.production_orders WHERE status = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3",
            )
            .bind(st)
            .bind(size)
            .bind(offset)
            .fetch_all(&state.pool)
            .await?;
            let (total,): (i64,) =
                sqlx::query_as("SELECT COUNT(*) FROM erp.production_orders WHERE status = $1")
                    .bind(st)
                    .fetch_one(&state.pool)
                    .await?;
            (items, total)
        }
        _ => {
            let items: Vec<ProductionOrder> = sqlx::query_as(
                "SELECT * FROM erp.production_orders ORDER BY created_at DESC LIMIT $1 OFFSET $2",
            )
            .bind(size)
            .bind(offset)
            .fetch_all(&state.pool)
            .await?;
            let (total,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.production_orders")
                .fetch_one(&state.pool)
                .await?;
            (items, total)
        }
    };

    Ok(Json(PaginatedResponse {
        items,
        page,
        size,
        total,
    }))
}

async fn get_production_order(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<ProductionOrder>, AppError> {
    Ok(Json(load_mo(&state.pool, id).await?))
}

async fn create_production_order(
    State(state): State<AppState>,
    Json(dto): Json<CreateProductionOrderDto>,
) -> Result<(StatusCode, Json<ProductionOrder>), AppError> {
    if dto.planned_qty <= Decimal::ZERO {
        return Err(AppError::bad_request("계획 수량은 0보다 커야 합니다"));
    }
    let order_no = next_code(&state.pool, "PRODUCTION_ORDER").await?;
    let order: ProductionOrder = sqlx::query_as(
        r#"
        INSERT INTO erp.production_orders
            (id, order_no, item_id, warehouse_code, company_code, planned_qty, uom, due_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(order_no)
    .bind(dto.item_id)
    .bind(dto.warehouse_code)
    .bind(dto.company_code)
    .bind(dto.planned_qty)
    .bind(dto.uom.unwrap_or_else(|| "EA".to_string()))
    .bind(dto.due_at)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(order)))
}

async fn release_production_order(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<ProductionOrder>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let existing = load_mo(&state.pool, id).await?;
    assert_mo_releasable(&existing.status)?;

    let mut tx = state.pool.begin().await?;
    let now = Utc::now();
    let order: ProductionOrder = sqlx::query_as(
        r#"
        UPDATE erp.production_orders
        SET status = 'RELEASED', released_at = $2, updated_at = $2
        WHERE id = $1 AND status = 'PLANNED'
        RETURNING *
        "#,
    )
    .bind(id)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "PLANNED 상태의 생산오더만 확정(RELEASE)할 수 있습니다",
        )
    })?;

    let payload = ProductionOrderEventPayload {
        id: order.id,
        order_no: order.order_no.clone(),
        item_id: order.item_id,
        warehouse_code: order.warehouse_code.clone(),
        company_code: order.company_code.clone(),
        planned_qty: order.planned_qty.to_string(),
        completed_qty: order.completed_qty.to_string(),
        scrap_qty: order.scrap_qty.to_string(),
        status: order.status.clone(),
        occurred_at: now,
    };
    enqueue_outbox(&mut tx, event_types::PRODUCTION_ORDER_RELEASED, &payload).await?;
    tx.commit().await?;

    Ok(Json(order))
}

async fn cancel_production_order(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<ProductionOrder>, AppError> {
    let existing = load_mo(&state.pool, id).await?;
    assert_mo_cancellable(&existing.status)?;

    let order: ProductionOrder = sqlx::query_as(
        r#"
        UPDATE erp.production_orders
        SET status = 'CANCELLED', updated_at = NOW()
        WHERE id = $1 AND status = 'PLANNED'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "PLANNED 상태의 생산오더만 취소할 수 있습니다",
        )
    })?;

    Ok(Json(order))
}

async fn record_production_result(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(dto): Json<RecordProductionResultDto>,
) -> Result<(StatusCode, Json<ProductionResult>), AppError> {
    let scrap_qty = dto.scrap_qty.unwrap_or(Decimal::ZERO);
    if dto.good_qty < Decimal::ZERO || scrap_qty < Decimal::ZERO {
        return Err(AppError::bad_request("양품/불량 수량은 0 이상이어야 합니다"));
    }
    if dto.good_qty == Decimal::ZERO && scrap_qty == Decimal::ZERO {
        return Err(AppError::bad_request("양품 또는 불량 수량을 입력해야 합니다"));
    }

    let existing = load_mo(&state.pool, id).await?;
    assert_mo_reportable(&existing.status)?;

    let recorded_at = dto.recorded_at.unwrap_or_else(Utc::now);
    let period_key = recorded_at.format("%Y-%m").to_string();
    let warehouse_code = dto
        .warehouse_code
        .unwrap_or_else(|| existing.warehouse_code.clone());

    let mut tx = state.pool.begin().await?;
    assert_period_not_closed(&mut tx, &existing.company_code, &period_key).await?;

    let result_id = Uuid::now_v7();
    let result: ProductionResult = sqlx::query_as(
        r#"
        INSERT INTO erp.production_results
            (id, production_order_id, good_qty, scrap_qty, warehouse_code, source, recorded_at)
        VALUES ($1, $2, $3, $4, $5, 'MANUAL', $6)
        RETURNING *
        "#,
    )
    .bind(result_id)
    .bind(id)
    .bind(dto.good_qty)
    .bind(scrap_qty)
    .bind(&warehouse_code)
    .bind(recorded_at)
    .fetch_one(&mut *tx)
    .await?;

    let next_completed = existing.completed_qty + dto.good_qty;
    let next_scrap = existing.scrap_qty + scrap_qty;
    let next_status = compute_mo_status(existing.planned_qty, next_completed);
    let completed_at = if next_status == "COMPLETED" {
        Some(recorded_at)
    } else {
        existing.completed_at
    };

    let updated: ProductionOrder = sqlx::query_as(
        r#"
        UPDATE erp.production_orders
        SET completed_qty = $2,
            scrap_qty = $3,
            status = $4,
            completed_at = $5,
            updated_at = NOW()
        WHERE id = $1
        RETURNING *
        "#,
    )
    .bind(id)
    .bind(next_completed)
    .bind(next_scrap)
    .bind(next_status)
    .bind(completed_at)
    .fetch_one(&mut *tx)
    .await?;

    if dto.good_qty > Decimal::ZERO {
        inventory::record_receipt_lot(
            &state.pool,
            &mut tx,
            &warehouse_code,
            existing.item_id,
            &existing.company_code,
            dto.good_qty,
            "PRODUCTION_RESULT",
            result_id,
        )
        .await?;
    }

    if next_status == "COMPLETED" && existing.status != "COMPLETED" {
        let payload = ProductionOrderEventPayload {
            id: updated.id,
            order_no: updated.order_no.clone(),
            item_id: updated.item_id,
            warehouse_code: updated.warehouse_code.clone(),
            company_code: updated.company_code.clone(),
            planned_qty: updated.planned_qty.to_string(),
            completed_qty: updated.completed_qty.to_string(),
            scrap_qty: updated.scrap_qty.to_string(),
            status: updated.status.clone(),
            occurred_at: recorded_at,
        };
        enqueue_outbox(&mut tx, event_types::PRODUCTION_ORDER_COMPLETED, &payload).await?;
    }

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(result)))
}

// --- MRP ---

async fn run_mrp(State(state): State<AppState>) -> Result<Json<Vec<MrpRequirementRow>>, AppError> {
    let gross_rows: Vec<(Uuid, String, Decimal)> = sqlx::query_as(
        r#"
        SELECT b.component_item_id,
               MAX(b.uom) AS uom,
               COALESCE(SUM(GREATEST(po.planned_qty - po.completed_qty, 0) * b.qty_per), 0) AS gross_qty
        FROM erp.production_orders po
        JOIN erp.bom_items b ON b.parent_item_id = po.item_id
        WHERE po.status IN ('PLANNED', 'RELEASED', 'PARTIALLY_COMPLETED')
        GROUP BY b.component_item_id
        ORDER BY b.component_item_id
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let on_hand_rows: Vec<(Uuid, Decimal)> = sqlx::query_as(
        "SELECT item_id, COALESCE(SUM(qty_on_hand), 0) FROM erp.inventory GROUP BY item_id",
    )
    .fetch_all(&state.pool)
    .await?;
    let on_hand_map: HashMap<Uuid, Decimal> = on_hand_rows.into_iter().collect();

    let on_order_rows: Vec<(Uuid, Decimal)> = sqlx::query_as(
        r#"
        SELECT pol.item_id,
               COALESCE(SUM(GREATEST(pol.ordered_qty - pol.received_qty, 0)), 0)
        FROM erp.purchase_order_lines pol
        JOIN erp.purchase_orders po ON po.id = pol.purchase_order_id
        WHERE po.status IN ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED')
        GROUP BY pol.item_id
        "#,
    )
    .fetch_all(&state.pool)
    .await?;
    let on_order_map: HashMap<Uuid, Decimal> = on_order_rows.into_iter().collect();

    let rows = gross_rows
        .into_iter()
        .map(|(component_item_id, uom, gross_requirement)| {
            let on_hand_qty = on_hand_map
                .get(&component_item_id)
                .copied()
                .unwrap_or(Decimal::ZERO);
            let on_order_qty = on_order_map
                .get(&component_item_id)
                .copied()
                .unwrap_or(Decimal::ZERO);
            let shortage_qty = compute_mrp_shortage(gross_requirement, on_hand_qty, on_order_qty);
            MrpRequirementRow {
                component_item_id,
                uom,
                gross_requirement,
                on_hand_qty,
                on_order_qty,
                shortage_qty,
            }
        })
        .collect();

    Ok(Json(rows))
}

// --- Rework ---

async fn list_reworks(State(state): State<AppState>) -> Result<Json<Vec<ReworkOrder>>, AppError> {
    let items: Vec<ReworkOrder> =
        sqlx::query_as("SELECT * FROM erp.rework_orders ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_rework(
    State(state): State<AppState>,
    Json(dto): Json<CreateReworkOrderDto>,
) -> Result<(StatusCode, Json<ReworkOrder>), AppError> {
    if dto.qty <= Decimal::ZERO {
        return Err(AppError::bad_request("재작업 수량은 0보다 커야 합니다"));
    }
    let mo = load_mo(&state.pool, dto.production_order_id).await?;
    let rework_no = next_code(&state.pool, "REWORK_ORDER").await?;
    let warehouse_code = dto.warehouse_code.unwrap_or(mo.warehouse_code);

    let rework: ReworkOrder = sqlx::query_as(
        r#"
        INSERT INTO erp.rework_orders
            (id, rework_no, production_order_id, item_id, warehouse_code, qty, reason)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(rework_no)
    .bind(mo.id)
    .bind(mo.item_id)
    .bind(warehouse_code)
    .bind(dto.qty)
    .bind(dto.reason)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(rework)))
}

async fn complete_rework(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<ReworkOrder>, AppError> {
    let mut tx = state.pool.begin().await?;
    let rework: ReworkOrder = sqlx::query_as(
        r#"
        UPDATE erp.rework_orders
        SET status = 'COMPLETED', completed_at = NOW(), updated_at = NOW()
        WHERE id = $1 AND status = 'OPEN'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "OPEN 상태의 재작업 오더만 완료할 수 있습니다",
        )
    })?;

    let mo = load_mo(&state.pool, rework.production_order_id).await?;
    inventory::record_receipt_lot(
        &state.pool,
        &mut tx,
        &rework.warehouse_code,
        rework.item_id,
        &mo.company_code,
        rework.qty,
        "REWORK_ORDER",
        rework.id,
    )
    .await?;

    tx.commit().await?;
    Ok(Json(rework))
}

// --- Period Close ---

async fn list_period_closes(
    State(state): State<AppState>,
) -> Result<Json<Vec<ProductionPeriodClose>>, AppError> {
    let items: Vec<ProductionPeriodClose> = sqlx::query_as(
        "SELECT * FROM erp.production_period_closes ORDER BY period_key DESC, company_code ASC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

async fn close_period(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CloseProductionPeriodDto>,
) -> Result<(StatusCode, Json<ProductionPeriodClose>), AppError> {
    let closed_by = if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
        Some(a.actor_id)
    } else {
        None
    };

    let close: ProductionPeriodClose = sqlx::query_as(
        r#"
        INSERT INTO erp.production_period_closes (id, company_code, period_key, closed_by)
        VALUES ($1, $2, $3, $4)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.company_code)
    .bind(dto.period_key)
    .bind(closed_by)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(close)))
}

// --- MES Completion Inbox ---

async fn list_mes_completions(
    State(state): State<AppState>,
) -> Result<Json<Vec<MesCompletionRecord>>, AppError> {
    let items: Vec<MesCompletionRecord> = sqlx::query_as(
        r#"
        SELECT id, event_id, order_no, production_order_id, good_qty, scrap_qty,
               review_status, received_at, reviewed_by, reviewed_at
        FROM erp.mes_completion_inbox
        ORDER BY received_at DESC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

/// Idempotent MES completion evidence receiver (reconciliation only; no auto GL posting).
pub async fn mes_completion_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(event): Json<DomainEventEnvelope<MesCompletionPayload>>,
) -> Result<Json<Value>, AppError> {
    verify_internal_secret(&state, &headers)?;

    let mut tx = state.pool.begin().await?;
    let claimed = claim_inbox_event(&mut tx, event.id, &event.event_type).await?;
    if !claimed {
        tx.commit().await?;
        return Ok(Json(json!({ "applied": false, "eventId": event.id })));
    }

    let mo: Option<(Uuid, Decimal, Decimal)> = sqlx::query_as(
        "SELECT id, planned_qty, completed_qty FROM erp.production_orders WHERE order_no = $1",
    )
    .bind(&event.data.order_no)
    .fetch_optional(&mut *tx)
    .await?;

    let (mo_id, review_status) = match mo {
        Some((id, planned, completed)) => (
            Some(id),
            evaluate_mes_review_status(true, planned, completed, event.data.good_qty),
        ),
        None => (
            None,
            evaluate_mes_review_status(false, Decimal::ZERO, Decimal::ZERO, event.data.good_qty),
        ),
    };

    let raw_payload = serde_json::to_value(&event.data)
        .map_err(|e| AppError::internal(format!("이벤트 직렬화 실패: {e}")))?;

    sqlx::query(
        r#"
        INSERT INTO erp.mes_completion_inbox
            (id, event_id, order_no, production_order_id, good_qty, scrap_qty, review_status, payload)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(event.id)
    .bind(&event.data.order_no)
    .bind(mo_id)
    .bind(event.data.good_qty)
    .bind(event.data.scrap_qty)
    .bind(review_status)
    .bind(raw_payload)
    .execute(&mut *tx)
    .await?;

    enqueue_outbox(
        &mut tx,
        event_types::MES_COMPLETION_RECEIVED,
        &json!({
            "eventId": event.id,
            "orderNo": event.data.order_no,
            "productionOrderId": mo_id,
            "reviewStatus": review_status,
        }),
    )
    .await?;

    tx.commit().await?;
    Ok(Json(json!({
        "applied": true,
        "eventId": event.id,
        "reviewStatus": review_status
    })))
}
