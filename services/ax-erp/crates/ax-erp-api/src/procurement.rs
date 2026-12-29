use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use erp_core::{auth::Actor, enqueue_outbox, event_types, next_code, AppError};
use erp_domain::{
    procurement::{
        assert_po_approvable, assert_po_cancellable, assert_po_receivable,
        compute_po_receipt_status, normalize_po_type, CreateGoodsReceiptDto,
        CreatePurchaseOrderDto, CreateVendorDto, GoodsReceipt, GoodsReceiptLine,
        GoodsReceiptPostedLine, GoodsReceiptPostedPayload, GoodsReceiptWithLines, PurchaseOrder,
        PurchaseOrderApprovedPayload, PurchaseOrderLine, PurchaseOrderWithLines, Vendor,
    },
    PaginatedResponse,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{inventory, AppState};

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub status: Option<String>,
    pub page: Option<i64>,
    pub size: Option<i64>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/vendors", get(list_vendors).post(create_vendor))
        .route(
            "/purchase-orders",
            get(list_purchase_orders).post(create_purchase_order),
        )
        .route("/purchase-orders/:id", get(get_purchase_order))
        .route("/purchase-orders/:id/approve", post(approve_purchase_order))
        .route("/purchase-orders/:id/cancel", post(cancel_purchase_order))
        .route(
            "/purchase-orders/:id/goods-receipts",
            post(post_goods_receipt),
        )
}

async fn list_vendors(
    State(state): State<AppState>,
    Query(query): Query<ListQuery>,
) -> Result<Json<PaginatedResponse<Vendor>>, AppError> {
    let page = query.page.unwrap_or(1).max(1);
    let size = query.size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * size;

    let items: Vec<Vendor> = sqlx::query_as(
        "SELECT * FROM erp.vendors ORDER BY vendor_code ASC LIMIT $1 OFFSET $2",
    )
    .bind(size)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;
    let (total,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.vendors")
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(PaginatedResponse {
        items,
        page,
        size,
        total,
    }))
}

async fn create_vendor(
    State(state): State<AppState>,
    Json(dto): Json<CreateVendorDto>,
) -> Result<(StatusCode, Json<Vendor>), AppError> {
    let code = match dto.vendor_code {
        Some(c) if !c.trim().is_empty() => c,
        _ => next_code(&state.pool, "VENDOR").await?,
    };
    let vendor: Vendor = sqlx::query_as(
        r#"
        INSERT INTO erp.vendors
            (id, vendor_code, vendor_name, mdm_partner_id, country_code, currency, payment_term, company_code)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(code)
    .bind(dto.vendor_name)
    .bind(dto.mdm_partner_id)
    .bind(dto.country_code.unwrap_or_else(|| "KR".to_string()))
    .bind(dto.currency.unwrap_or_else(|| "KRW".to_string()))
    .bind(dto.payment_term)
    .bind(dto.company_code)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(vendor)))
}

async fn load_po_with_lines(pool: &PgPool, id: Uuid) -> Result<PurchaseOrderWithLines, AppError> {
    let order: PurchaseOrder = sqlx::query_as("SELECT * FROM erp.purchase_orders WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("발주를 찾을 수 없습니다"))?;
    let lines: Vec<PurchaseOrderLine> = sqlx::query_as(
        "SELECT * FROM erp.purchase_order_lines WHERE purchase_order_id = $1 ORDER BY line_no ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    Ok(PurchaseOrderWithLines { order, lines })
}

async fn list_purchase_orders(
    State(state): State<AppState>,
    Query(query): Query<ListQuery>,
) -> Result<Json<PaginatedResponse<PurchaseOrder>>, AppError> {
    let page = query.page.unwrap_or(1).max(1);
    let size = query.size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * size;

    let (items, total) = match query.status {
        Some(ref st) if !st.trim().is_empty() => {
            let items: Vec<PurchaseOrder> = sqlx::query_as(
                "SELECT * FROM erp.purchase_orders WHERE status = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3",
            )
            .bind(st)
            .bind(size)
            .bind(offset)
            .fetch_all(&state.pool)
            .await?;
            let (total,): (i64,) =
                sqlx::query_as("SELECT COUNT(*) FROM erp.purchase_orders WHERE status = $1")
                    .bind(st)
                    .fetch_one(&state.pool)
                    .await?;
            (items, total)
        }
        _ => {
            let items: Vec<PurchaseOrder> = sqlx::query_as(
                "SELECT * FROM erp.purchase_orders ORDER BY created_at DESC LIMIT $1 OFFSET $2",
            )
            .bind(size)
            .bind(offset)
            .fetch_all(&state.pool)
            .await?;
            let (total,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.purchase_orders")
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

async fn get_purchase_order(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<PurchaseOrderWithLines>, AppError> {
    Ok(Json(load_po_with_lines(&state.pool, id).await?))
}

async fn create_purchase_order(
    State(state): State<AppState>,
    Json(dto): Json<CreatePurchaseOrderDto>,
) -> Result<(StatusCode, Json<PurchaseOrderWithLines>), AppError> {
    if dto.lines.is_empty() {
        return Err(AppError::bad_request("최소 1개 이상의 발주 라인이 필요합니다"));
    }
    let po_type = normalize_po_type(dto.po_type.as_deref())?;
    let vendor: Vendor = sqlx::query_as("SELECT * FROM erp.vendors WHERE id = $1")
        .bind(dto.vendor_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("공급사를 찾을 수 없습니다"))?;

    let po_no = next_code(&state.pool, "PURCHASE_ORDER").await?;
    let po_id = Uuid::now_v7();
    let currency = dto.currency.unwrap_or(vendor.currency);

    let mut tx = state.pool.begin().await?;
    let order: PurchaseOrder = sqlx::query_as(
        r#"
        INSERT INTO erp.purchase_orders
            (id, po_no, po_type, vendor_id, company_code, currency, expected_delivery_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
        "#,
    )
    .bind(po_id)
    .bind(po_no)
    .bind(po_type)
    .bind(dto.vendor_id)
    .bind(dto.company_code)
    .bind(currency)
    .bind(dto.expected_delivery_at)
    .fetch_one(&mut *tx)
    .await?;

    let mut lines = Vec::with_capacity(dto.lines.len());
    for l in dto.lines {
        let line: PurchaseOrderLine = sqlx::query_as(
            r#"
            INSERT INTO erp.purchase_order_lines
                (id, purchase_order_id, line_no, item_id, ordered_qty, uom, unit_price)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(po_id)
        .bind(l.line_no)
        .bind(l.item_id)
        .bind(l.ordered_qty)
        .bind(l.uom)
        .bind(l.unit_price.unwrap_or(Decimal::ZERO))
        .fetch_one(&mut *tx)
        .await?;
        lines.push(line);
    }

    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(PurchaseOrderWithLines { order, lines }),
    ))
}

async fn approve_purchase_order(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<PurchaseOrderWithLines>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let existing = load_po_with_lines(&state.pool, id).await?;
    assert_po_approvable(&existing.order.status)?;

    let mut tx = state.pool.begin().await?;
    let now = Utc::now();
    let order: PurchaseOrder = sqlx::query_as(
        r#"
        UPDATE erp.purchase_orders
        SET status = 'APPROVED', approved_at = $2, updated_at = $2
        WHERE id = $1 AND status = 'DRAFT'
        RETURNING *
        "#,
    )
    .bind(id)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::conflict("Invalid state transition", "DRAFT 상태의 발주만 승인할 수 있습니다"))?;

    let payload = PurchaseOrderApprovedPayload {
        id: order.id,
        po_no: order.po_no.clone(),
        po_type: order.po_type.clone(),
        vendor_id: order.vendor_id,
        company_code: order.company_code.clone(),
        currency: order.currency.clone(),
        approved_at: order.approved_at.unwrap_or(now),
    };
    enqueue_outbox(&mut tx, event_types::PURCHASE_ORDER_APPROVED, &payload).await?;
    tx.commit().await?;

    Ok(Json(PurchaseOrderWithLines {
        order,
        lines: existing.lines,
    }))
}

async fn cancel_purchase_order(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<PurchaseOrderWithLines>, AppError> {
    let existing = load_po_with_lines(&state.pool, id).await?;
    assert_po_cancellable(&existing.order.status)?;

    let order: PurchaseOrder = sqlx::query_as(
        r#"
        UPDATE erp.purchase_orders
        SET status = 'CANCELLED', updated_at = NOW()
        WHERE id = $1 AND status = 'DRAFT'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| AppError::conflict("Invalid state transition", "DRAFT 상태의 발주만 취소할 수 있습니다"))?;

    Ok(Json(PurchaseOrderWithLines {
        order,
        lines: existing.lines,
    }))
}

async fn post_goods_receipt(
    State(state): State<AppState>,
    Path(po_id): Path<Uuid>,
    Json(dto): Json<CreateGoodsReceiptDto>,
) -> Result<(StatusCode, Json<GoodsReceiptWithLines>), AppError> {
    if dto.lines.is_empty() {
        return Err(AppError::bad_request("최소 1개 이상의 입고 라인이 필요합니다"));
    }
    let existing = load_po_with_lines(&state.pool, po_id).await?;
    assert_po_receivable(&existing.order.status)?;

    let gr_no = next_code(&state.pool, "GOODS_RECEIPT").await?;
    let gr_id = Uuid::now_v7();
    let now = Utc::now();

    let mut tx = state.pool.begin().await?;
    let receipt: GoodsReceipt = sqlx::query_as(
        r#"
        INSERT INTO erp.goods_receipts (id, gr_no, purchase_order_id, warehouse_code, received_at)
        VALUES ($1, $2, $3, $4, $5)
        RETURNING *
        "#,
    )
    .bind(gr_id)
    .bind(&gr_no)
    .bind(po_id)
    .bind(&dto.warehouse_code)
    .bind(now)
    .fetch_one(&mut *tx)
    .await?;

    let mut lines = Vec::with_capacity(dto.lines.len());
    let mut event_lines = Vec::with_capacity(dto.lines.len());

    for l in dto.lines {
        if l.quantity <= Decimal::ZERO {
            return Err(AppError::bad_request("입고 수량은 0보다 커야 합니다"));
        }
        let po_line: PurchaseOrderLine = sqlx::query_as(
            r#"
            UPDATE erp.purchase_order_lines
            SET received_qty = received_qty + $2
            WHERE id = $1 AND purchase_order_id = $3
            RETURNING *
            "#,
        )
        .bind(l.purchase_order_line_id)
        .bind(l.quantity)
        .bind(po_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("발주 라인을 찾을 수 없습니다"))?;

        let gr_line: GoodsReceiptLine = sqlx::query_as(
            r#"
            INSERT INTO erp.goods_receipt_lines
                (id, goods_receipt_id, purchase_order_line_id, item_id, quantity, uom)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(gr_id)
        .bind(po_line.id)
        .bind(po_line.item_id)
        .bind(l.quantity)
        .bind(&po_line.uom)
        .fetch_one(&mut *tx)
        .await?;

        inventory::record_receipt_lot(
            &state.pool,
            &mut tx,
            &dto.warehouse_code,
            po_line.item_id,
            &existing.order.company_code,
            l.quantity,
            "GOODS_RECEIPT",
            gr_id,
        )
        .await?;

        event_lines.push(GoodsReceiptPostedLine {
            purchase_order_line_id: po_line.id,
            item_id: po_line.item_id,
            quantity: l.quantity.to_string(),
            uom: po_line.uom,
        });
        lines.push(gr_line);
    }

    let pairs: Vec<(Decimal, Decimal)> = sqlx::query_as(
        "SELECT ordered_qty, received_qty FROM erp.purchase_order_lines WHERE purchase_order_id = $1",
    )
    .bind(po_id)
    .fetch_all(&mut *tx)
    .await?;
    let next_status = compute_po_receipt_status(&pairs);
    sqlx::query("UPDATE erp.purchase_orders SET status = $2, updated_at = NOW() WHERE id = $1")
        .bind(po_id)
        .bind(next_status)
        .execute(&mut *tx)
        .await?;

    let payload = GoodsReceiptPostedPayload {
        goods_receipt_id: gr_id,
        gr_no,
        purchase_order_id: po_id,
        warehouse_code: dto.warehouse_code,
        received_at: now,
        lines: event_lines,
    };
    enqueue_outbox(&mut tx, event_types::GOODS_RECEIPT_POSTED, &payload).await?;
    tx.commit().await?;

    Ok((
        StatusCode::CREATED,
        Json(GoodsReceiptWithLines { receipt, lines }),
    ))
}
