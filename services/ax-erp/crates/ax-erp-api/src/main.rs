mod costing;
mod dashboard;
mod engineering_scm;
mod enterprise;
mod finance;
mod inventory;
mod platform_ext;
mod procurement;
mod production;
mod quality;
mod shipment_reservation;
mod waves_bc;
mod waves_efh;
mod waves_ijl;
mod waves_mp;
mod waves_qt;
mod waves_ux;
mod waves_acaf;
mod waves_agaj;
mod waves_akan;
mod waves_aoar;
mod waves_asav;
mod ops_wave1;
mod ops_wave2;
mod ops_wave3;
mod ops_wave4;
mod ops_wave5;
mod ops_wave6;
mod ops_wave7;
mod ops_wave8;
mod ops_wave10;
mod ops_wave11;
mod batch1_gap;
mod batch2_gap;
mod batch3_gap;
mod batch4_gap;
mod batch5_gap;
mod batch6_gap;
mod batch7_gap;
mod batch8_gap;
mod batch9_gap;
mod batch10_gap;
mod batch11_gap;
mod batch13_gap;
mod batch14_gap;
mod batch15_gap;
mod batch16_gap;
mod batch17_gap;
mod playbook;
mod waves_awaz;
mod waves_yab;

use std::{collections::HashMap, net::SocketAddr, str::FromStr};

use axum::{
    extract::{Extension, Path, Query, Request, State},
    http::{header::AUTHORIZATION, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::Response,
    routing::{get, post},
    Json, Router,
};
use chrono::{Duration, Utc};
use erp_core::{
    auth::{Actor, JwksVerifier}, claim_inbox_event, enqueue_outbox, event_types, init_db_pool,
    next_code, AppConfig, AppError, DomainEventEnvelope,
};
use erp_domain::{
    assert_cancellable, assert_confirmable, compute_order_status, compute_shipment_status,
    BillingDue, ConfirmSalesOrderDto, CreateCustomerDto, CreateSalesOrderDto, Customer,
    GoodsIssuePayload, Invoice, InvoiceEventLine, InvoiceLine, InvoicePayload, InvoiceWithLines,
    IssueInvoiceDto, PaginatedResponse, SalesOrder, SalesOrderEventLine, SalesOrderLine,
    SalesOrderPayload, SalesOrderWithLines, ShipmentInstructionEventLine,
    ShipmentInstructionPayload, ShipmentCustomerEvidence,
};
use erp_master_sync::{
    handle_bom_released, handle_crm_handoff_requested, handle_item_deactivated,
    handle_item_upserted, handle_partner_upserted, handle_warehouse_synced,
    handle_wms_stock_adjusted, BomReleasedPayload, ErpHandoffRequestedPayload,
    ItemDeactivatedPayload, ItemPayload, PartnerPayload, SyncResult, WarehouseSyncedPayload,
    WmsStockAdjustedPayload,
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::PgPool;
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use uuid::Uuid;

#[derive(Clone)]
struct AppState {
    pool: PgPool,
    internal_event_secret: Option<String>,
    auth_required: bool,
    verifier: JwksVerifier,
    copilot_mode: String,
    gemini_api_key: Option<String>,
    gemini_model: String,
    http: reqwest::Client,
}

#[derive(Debug, Deserialize)]
struct ListCustomersQuery {
    q: Option<String>,
    page: Option<i64>,
    size: Option<i64>,
}

#[derive(Debug, Deserialize)]
struct ListSalesOrdersQuery {
    status: Option<String>,
    channel: Option<String>,
    page: Option<i64>,
    size: Option<i64>,
}

async fn require_jwt(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Result<Response, AppError> {
    if !state.auth_required {
        return Ok(next.run(req).await);
    }
    let auth_header = req.headers().get(AUTHORIZATION).and_then(|v| v.to_str().ok());
    let actor = state.verifier.verify_bearer(auth_header).await?;
    req.extensions_mut().insert(actor);
    Ok(next.run(req).await)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "ax_erp_api=info,tower_http=info".into()),
        )
        .init();

    let cfg = AppConfig::from_env().expect("invalid configuration");
    let pool = init_db_pool(&cfg.database_url)
        .await
        .expect("failed to connect to PostgreSQL");
    let verifier = JwksVerifier::new(cfg.auth_config());

    let state = AppState {
        pool,
        internal_event_secret: cfg.internal_event_secret,
        auth_required: cfg.auth_required,
        verifier,
        copilot_mode: cfg.copilot_mode,
        gemini_api_key: cfg.gemini_api_key,
        gemini_model: cfg.gemini_model,
        http: reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new()),
    };

    let protected_routes = Router::new()
        .route("/customers", get(list_customers).post(create_customer))
        .route("/customers/:id", get(get_customer))
        .route(
            "/sales-orders",
            get(list_sales_orders).post(create_sales_order),
        )
        .route("/sales-orders/:id", get(get_sales_order))
        .route("/sales-orders/:id/confirm", post(confirm_sales_order))
        .route("/sales-orders/:id/cancel", post(cancel_sales_order))
        .route("/invoices", post(issue_invoice))
        .route("/invoices/:id", get(get_invoice))
        .merge(procurement::routes())
        .merge(inventory::routes())
        .merge(production::routes())
        .merge(quality::routes())
        .merge(finance::routes())
        .merge(engineering_scm::routes())
        .merge(enterprise::routes())
        .merge(platform_ext::routes())
        .merge(costing::routes())
        .merge(waves_bc::routes())
        .merge(waves_efh::routes())
        .merge(waves_ijl::routes())
        .merge(waves_mp::routes())
        .merge(waves_qt::routes())
        .merge(waves_ux::routes())
        .merge(waves_yab::routes())
        .merge(waves_acaf::routes())
        .merge(waves_agaj::routes())
        .merge(waves_akan::routes())
        .merge(waves_aoar::routes())
        .merge(waves_asav::routes())
        .merge(waves_awaz::routes())
        .merge(ops_wave1::routes())
        .merge(ops_wave2::routes())
        .merge(ops_wave3::routes())
        .merge(ops_wave4::routes())
        .merge(ops_wave5::routes())
        .merge(ops_wave6::routes())
        .merge(ops_wave7::routes())
        .merge(ops_wave8::routes())
        .merge(ops_wave10::routes())
        .merge(ops_wave11::routes())
        .merge(batch1_gap::routes())
        .merge(batch2_gap::routes())
        .merge(batch3_gap::routes())
        .merge(batch4_gap::routes())
        .merge(batch5_gap::routes())
        .merge(batch6_gap::routes())
        .merge(batch7_gap::routes())
        .merge(batch8_gap::routes())
        .merge(batch9_gap::routes())
        .merge(batch10_gap::routes())
        .merge(batch11_gap::routes())
        .merge(batch13_gap::routes())
        .merge(batch14_gap::routes())
        .merge(batch15_gap::routes())
        .merge(batch16_gap::routes())
        .merge(batch17_gap::routes())
        .merge(playbook::routes())
        .merge(dashboard::routes())
        .merge(shipment_reservation::routes())
        .route_layer(middleware::from_fn_with_state(state.clone(), require_jwt));

    let internal_routes = Router::new()
        .route("/internal/events/wms-goods-issue", post(wms_goods_issue))
        .route(
            "/internal/events/mdm-item-upserted",
            post(mdm_item_upserted),
        )
        .route(
            "/internal/events/mdm-item-deactivated",
            post(mdm_item_deactivated),
        )
        .route(
            "/internal/events/mdm-partner-upserted",
            post(mdm_partner_upserted),
        )
        .route(
            "/internal/events/wms-warehouse-synced",
            post(wms_warehouse_synced),
        )
        .route(
            "/internal/events/crm-erp-handoff-requested",
            post(crm_handoff_requested),
        )
        .route(
            "/internal/events/mes-completion",
            post(production::mes_completion_event),
        )
        .route(
            "/internal/events/qms-inspection-completed",
            post(quality::qms_inspection_completed_event),
        )
        .route(
            "/internal/events/mdm-bom-released",
            post(mdm_bom_released),
        )
        .route(
            "/internal/events/wms-stock-adjusted",
            post(wms_stock_adjusted),
        )
        .route(
            "/internal/events/scm-sop-approved",
            post(engineering_scm::scm_sop_approved_event),
        );

    let api_routes = Router::new()
        .route("/health", get(health))
        .merge(protected_routes)
        .merge(internal_routes);

    // AX-Platform 통합 표준(/api/v1)을 기본으로 제공하고 기존 무프리픽스 경로도 호환 유지한다.
    let app = Router::new()
        .nest("/api/v1", api_routes.clone())
        .merge(api_routes)
        .layer(CorsLayer::permissive())
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let addr = SocketAddr::from(([0, 0, 0, 0], cfg.port));
    tracing::info!(
        %addr,
        auth_required = cfg.auth_required,
        issuer = %cfg.keycloak_issuer,
        "ax-erp-api listening"
    );
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("failed to bind TCP listener");
    axum::serve(listener, app).await.expect("server error");
}

async fn health() -> Json<Value> {
    Json(json!({ "status": "ok" }))
}

fn verify_internal_secret(state: &AppState, headers: &HeaderMap) -> Result<(), AppError> {
    let expected = state.internal_event_secret.as_deref().ok_or_else(|| {
        AppError::unauthorized("내부 이벤트 secret이 설정되지 않아 요청을 거부했습니다")
    })?;
    let provided = headers
        .get("x-internal-event-secret")
        .and_then(|v| v.to_str().ok());
    if provided != Some(expected) {
        return Err(AppError::unauthorized(
            "유효하지 않은 X-Internal-Event-Secret 헤더입니다",
        ));
    }
    Ok(())
}

// --- Customers ---

async fn list_customers(
    State(state): State<AppState>,
    Query(query): Query<ListCustomersQuery>,
) -> Result<Json<PaginatedResponse<Customer>>, AppError> {
    let page = query.page.unwrap_or(1).max(1);
    let size = query.size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * size;
    let pattern = query.q.map(|s| format!("%{}%", s.trim()));

    let (items, total) = match pattern {
        Some(ref p) => {
            let items: Vec<Customer> = sqlx::query_as(
                r#"
                SELECT * FROM erp.customers
                WHERE customer_code ILIKE $1 OR customer_name ILIKE $1
                ORDER BY customer_code ASC
                LIMIT $2 OFFSET $3
                "#,
            )
            .bind(p)
            .bind(size)
            .bind(offset)
            .fetch_all(&state.pool)
            .await?;
            let (total,): (i64,) = sqlx::query_as(
                r#"
                SELECT COUNT(*) FROM erp.customers
                WHERE customer_code ILIKE $1 OR customer_name ILIKE $1
                "#,
            )
            .bind(p)
            .fetch_one(&state.pool)
            .await?;
            (items, total)
        }
        None => {
            let items: Vec<Customer> = sqlx::query_as(
                r#"
                SELECT * FROM erp.customers
                ORDER BY customer_code ASC
                LIMIT $1 OFFSET $2
                "#,
            )
            .bind(size)
            .bind(offset)
            .fetch_all(&state.pool)
            .await?;
            let (total,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.customers")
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

async fn get_customer(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Customer>, AppError> {
    let customer: Customer = sqlx::query_as("SELECT * FROM erp.customers WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("고객을 찾을 수 없습니다"))?;
    Ok(Json(customer))
}

async fn create_customer(
    State(state): State<AppState>,
    Json(dto): Json<CreateCustomerDto>,
) -> Result<(StatusCode, Json<Customer>), AppError> {
    let code = match dto.customer_code {
        Some(c) if !c.trim().is_empty() => c,
        _ => next_code(&state.pool, "CUSTOMER").await?,
    };
    let id = Uuid::now_v7();
    let customer: Customer = sqlx::query_as(
        r#"
        INSERT INTO erp.customers
            (id, customer_code, customer_name, mdm_partner_id, country_code, currency, payment_term, credit_limit, grade, company_code)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
        "#,
    )
    .bind(id)
    .bind(code)
    .bind(dto.customer_name)
    .bind(dto.mdm_partner_id)
    .bind(dto.country_code.unwrap_or_else(|| "KR".to_string()))
    .bind(dto.currency.unwrap_or_else(|| "KRW".to_string()))
    .bind(dto.payment_term)
    .bind(dto.credit_limit.unwrap_or(Decimal::ZERO))
    .bind(dto.grade)
    .bind(dto.company_code)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(customer)))
}

// --- Sales Orders ---

async fn load_sales_order_with_lines(
    pool: &PgPool,
    id: Uuid,
) -> Result<SalesOrderWithLines, AppError> {
    let order: SalesOrder = sqlx::query_as("SELECT * FROM erp.sales_orders WHERE id = $1")
        .bind(id)
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| AppError::not_found("수주를 찾을 수 없습니다"))?;
    let lines: Vec<SalesOrderLine> = sqlx::query_as(
        "SELECT * FROM erp.sales_order_lines WHERE sales_order_id = $1 ORDER BY line_no ASC",
    )
    .bind(id)
    .fetch_all(pool)
    .await?;
    Ok(SalesOrderWithLines { order, lines })
}

async fn list_sales_orders(
    State(state): State<AppState>,
    Query(query): Query<ListSalesOrdersQuery>,
) -> Result<Json<PaginatedResponse<SalesOrder>>, AppError> {
    let page = query.page.unwrap_or(1).max(1);
    let size = query.size.unwrap_or(50).clamp(1, 200);
    let offset = (page - 1) * size;

    let status_filter = query.status.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let channel_filter = query.channel.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let items: Vec<SalesOrder> = sqlx::query_as(
        r#"
        SELECT * FROM erp.sales_orders
        WHERE ($1::text IS NULL OR status = $1)
          AND ($2::text IS NULL OR channel = $2)
        ORDER BY created_at DESC
        LIMIT $3 OFFSET $4
        "#,
    )
    .bind(status_filter)
    .bind(channel_filter)
    .bind(size)
    .bind(offset)
    .fetch_all(&state.pool)
    .await?;
    let (total,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*) FROM erp.sales_orders
        WHERE ($1::text IS NULL OR status = $1)
          AND ($2::text IS NULL OR channel = $2)
        "#,
    )
    .bind(status_filter)
    .bind(channel_filter)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(PaginatedResponse {
        items,
        page,
        size,
        total,
    }))
}

async fn get_sales_order(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<SalesOrderWithLines>, AppError> {
    Ok(Json(load_sales_order_with_lines(&state.pool, id).await?))
}

async fn create_sales_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(dto): Json<CreateSalesOrderDto>,
) -> Result<(StatusCode, Json<SalesOrderWithLines>), AppError> {
    if dto.lines.is_empty() {
        return Err(AppError::bad_request("최소 1개 이상의 수주 라인이 필요합니다"));
    }

    let idem_key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let request_fingerprint = serde_json::to_string(&dto).unwrap_or_default();

    let customer: Customer = sqlx::query_as("SELECT * FROM erp.customers WHERE id = $1")
        .bind(dto.customer_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("고객을 찾을 수 없습니다"))?;

    let currency = dto.currency.unwrap_or(customer.currency);
    let channel = dto
        .channel
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("B2B_CRM")
        .to_uppercase();
    if !matches!(
        channel.as_str(),
        "B2B_CRM" | "B2B_PRM" | "B2C" | "ONLINE" | "D2C"
    ) {
        return Err(AppError::bad_request(
            "허용되지 않은 주문 채널입니다 (B2B_CRM, B2B_PRM, B2C, ONLINE, D2C)",
        ));
    }

    let mut tx = state.pool.begin().await?;

    if let Some(ref key) = idem_key {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(key)
            .execute(&mut *tx)
            .await?;
        let existing: Option<(Uuid, String)> = sqlx::query_as(
            "SELECT resource_id, request_hash FROM erp.idempotency_keys WHERE key = $1 AND resource_type = 'SALES_ORDER'",
        )
        .bind(key)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some((existing_id, stored_hash)) = existing {
            if stored_hash != request_fingerprint {
                return Err(AppError::conflict(
                    "Idempotency-Key에 다른 요청 내용이 이미 등록되어 있습니다",
                    "같은 멱등성 키로 서로 다른 수주 내용을 보낼 수 없습니다. 새 키를 사용하세요.",
                ));
            }
            tx.commit().await?;
            let replay = load_sales_order_with_lines(&state.pool, existing_id).await?;
            return Ok((StatusCode::CREATED, Json(replay)));
        }
    }

    let order_no = next_code(&state.pool, "SALES_ORDER").await?;
    let order_id = Uuid::now_v7();

    let order: SalesOrder = sqlx::query_as(
        r#"
        INSERT INTO erp.sales_orders
            (id, order_no, customer_id, customer_po_no, company_code, currency, channel, channel_ref_no, requested_delivery_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *
        "#,
    )
    .bind(order_id)
    .bind(order_no)
    .bind(dto.customer_id)
    .bind(dto.customer_po_no)
    .bind(dto.company_code)
    .bind(currency)
    .bind(channel)
    .bind(dto.channel_ref_no)
    .bind(dto.requested_delivery_at)
    .fetch_one(&mut *tx)
    .await?;

    let mut lines = Vec::with_capacity(dto.lines.len());
    for l in dto.lines {
        let line: SalesOrderLine = sqlx::query_as(
            r#"
            INSERT INTO erp.sales_order_lines
                (id, sales_order_id, line_no, item_id, quantity, uom, unit_price, requested_delivery_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
            RETURNING *
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(order_id)
        .bind(l.line_no)
        .bind(l.item_id)
        .bind(l.quantity)
        .bind(l.uom)
        .bind(l.unit_price.unwrap_or(Decimal::ZERO))
        .bind(l.requested_delivery_at)
        .fetch_one(&mut *tx)
        .await?;
        lines.push(line);
    }

    if let Some(ref key) = idem_key {
        sqlx::query(
            "INSERT INTO erp.idempotency_keys (key, resource_type, resource_id, request_hash) VALUES ($1, 'SALES_ORDER', $2, $3)",
        )
        .bind(key)
        .bind(order_id)
        .bind(&request_fingerprint)
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(SalesOrderWithLines { order, lines })))
}

async fn confirm_sales_order(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    Json(dto): Json<ConfirmSalesOrderDto>,
) -> Result<Json<SalesOrderWithLines>, AppError> {
    let existing = load_sales_order_with_lines(&state.pool, id).await?;
    assert_confirmable(&existing.order.status)?;

    let ship_at = dto.requested_ship_at.unwrap_or_else(Utc::now);
    let si_no = next_code(&state.pool, "SHIPMENT_INSTRUCTION").await?;
    let si_id = Uuid::now_v7();

    let mut tx = state.pool.begin().await?;
    let now = Utc::now();

    let order: SalesOrder = sqlx::query_as(
        r#"
        UPDATE erp.sales_orders
        SET status = 'CONFIRMED', ordered_at = $2, updated_at = $2
        WHERE id = $1 AND status = 'DRAFT'
        RETURNING *
        "#,
    )
    .bind(id)
    .bind(now)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::conflict("Invalid state transition", "DRAFT 상태의 수주만 확정할 수 있습니다"))?;

    // A local customer or an unversioned/vendor-only MDM record is not verified
    // customer evidence. The old sales-order flow remains valid, but MES will
    // not create a Shipment from its instruction event.
    let customer_snapshot: Option<(Uuid, Uuid, String, String)> = sqlx::query_as(
        r#"SELECT id, mdm_partner_id, customer_code, customer_name FROM erp.customers
           WHERE id=$1 AND company_code=$2 AND status='ACTIVE'
             AND mdm_partner_id IS NOT NULL AND mdm_version > 0 AND customer_role_active=TRUE
           FOR SHARE"#,
    )
    .bind(order.customer_id)
    .bind(&order.company_code)
    .fetch_optional(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.shipment_instructions
            (id, instruction_no, sales_order_id, warehouse_code, version, status, requested_ship_at)
        VALUES ($1, $2, $3, $4, 1, 'ISSUED', $5)
        "#,
    )
    .bind(si_id)
    .bind(&si_no)
    .bind(order.id)
    .bind(&dto.warehouse_code)
    .bind(ship_at)
    .execute(&mut *tx)
    .await?;

    let mut updated_lines = Vec::with_capacity(existing.lines.len());
    let mut si_event_lines = Vec::with_capacity(existing.lines.len());

    // Wave 1 ATP stub: promises full requested quantity.
    for line in &existing.lines {
        let updated_line: SalesOrderLine = sqlx::query_as(
            r#"
            UPDATE erp.sales_order_lines
            SET ship_instructed_qty = $2
            WHERE id = $1
            RETURNING *
            "#,
        )
        .bind(line.id)
        .bind(line.quantity)
        .fetch_one(&mut *tx)
        .await?;

        let si_line_id = Uuid::now_v7();
        sqlx::query(
            r#"
            INSERT INTO erp.shipment_instruction_lines
                (id, shipment_instruction_id, sales_order_line_id, item_id, instructed_qty, uom)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(si_line_id)
        .bind(si_id)
        .bind(line.id)
        .bind(line.item_id)
        .bind(line.quantity)
        .bind(&line.uom)
        .execute(&mut *tx)
        .await?;

        si_event_lines.push(ShipmentInstructionEventLine {
            source_line_id: si_line_id,
            sales_order_line_id: line.id,
            item_id: line.item_id,
            instructed_qty: line.quantity.to_string(),
            uom: line.uom.clone(),
            lot_policy: "NONE".to_string(),
        });
        updated_lines.push(updated_line);
    }

    let order_payload = SalesOrderPayload {
        id: order.id,
        order_no: order.order_no.clone(),
        customer_id: order.customer_id,
        company_code: order.company_code.clone(),
        currency: order.currency.clone(),
        status: "CONFIRMED".to_string(),
        ordered_at: order.ordered_at.unwrap_or(order.created_at),
        lines: updated_lines
            .iter()
            .map(|l| SalesOrderEventLine {
                line_id: l.id,
                item_id: l.item_id,
                quantity: l.quantity.to_string(),
                uom: l.uom.clone(),
                unit_price: l.unit_price.to_string(),
            })
            .collect(),
    };
    enqueue_outbox(&mut tx, event_types::SALES_ORDER_CONFIRMED, &order_payload).await?;

    let si_payload = ShipmentInstructionPayload {
        shipment_instruction_id: si_id,
        shipment_instruction_no: si_no,
        source_version: 1,
        company_code: order.company_code.clone(),
        warehouse_code: dto.warehouse_code,
        sales_order_id: order.id,
        requested_ship_at: ship_at,
        lines: si_event_lines,
        customer: customer_snapshot.map(|(erp_customer_id, mdm_partner_id, customer_code, customer_name)| ShipmentCustomerEvidence {
            erp_customer_id, mdm_partner_id, customer_code, customer_name,
        }),
    };
    enqueue_outbox(&mut tx, event_types::SHIPMENT_INSTRUCTION_ISSUED, &si_payload).await?;

    tx.commit().await?;
    Ok(Json(SalesOrderWithLines {
        order,
        lines: updated_lines,
    }))
}

async fn cancel_sales_order(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<SalesOrderWithLines>, AppError> {
    let existing = load_sales_order_with_lines(&state.pool, id).await?;
    assert_cancellable(&existing.order.status)?;

    let mut tx = state.pool.begin().await?;
    let order: SalesOrder = sqlx::query_as(
        r#"
        UPDATE erp.sales_orders
        SET status = 'CANCELLED', updated_at = NOW()
        WHERE id = $1 AND status = 'DRAFT'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| AppError::conflict("Invalid state transition", "DRAFT 상태의 수주만 직접 취소할 수 있습니다"))?;

    let payload = SalesOrderPayload {
        id: order.id,
        order_no: order.order_no.clone(),
        customer_id: order.customer_id,
        company_code: order.company_code.clone(),
        currency: order.currency.clone(),
        status: "CANCELLED".to_string(),
        ordered_at: order.ordered_at.unwrap_or(order.created_at),
        lines: existing
            .lines
            .iter()
            .map(|l| SalesOrderEventLine {
                line_id: l.id,
                item_id: l.item_id,
                quantity: l.quantity.to_string(),
                uom: l.uom.clone(),
                unit_price: l.unit_price.to_string(),
            })
            .collect(),
    };
    enqueue_outbox(&mut tx, event_types::SALES_ORDER_CANCELLED, &payload).await?;
    tx.commit().await?;

    Ok(Json(SalesOrderWithLines {
        order,
        lines: existing.lines,
    }))
}

// --- Fulfillment (WMS Goods Issue consumer) ---

async fn wms_goods_issue(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(event): Json<DomainEventEnvelope<GoodsIssuePayload>>,
) -> Result<Json<SyncResult>, AppError> {
    verify_internal_secret(&state, &headers)?;
    let p = event.data;
    if p.ref_type.as_deref() != Some("SHIPMENT_INSTRUCTION") {
        return Ok(Json(SyncResult { applied: false }));
    }
    let Some(si_line_id) = p.ref_id else {
        return Ok(Json(SyncResult { applied: false }));
    };

    let qty = Decimal::from_str(&p.quantity)
        .map_err(|_| AppError::bad_request("유효하지 않은 출고 수량입니다"))?;

    let mut tx = state.pool.begin().await?;
    if !claim_inbox_event(&mut tx, event.id, &event.event_type).await? {
        return Ok(Json(SyncResult { applied: false }));
    }

    // WMS 원장 ID(payload.id)가 있으면 비즈니스 수준 중복 검사
    if let Some(wms_id) = p.id {
        sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
            .bind(wms_id.to_string())
            .execute(&mut *tx)
            .await?;
        let dup: Option<(Uuid,)> = sqlx::query_as(
            "SELECT id FROM erp.billing_dues WHERE wms_ledger_id = $1",
        )
        .bind(wms_id)
        .fetch_optional(&mut *tx)
        .await?;
        if dup.is_some() {
            tracing::info!(wms_ledger_id = %wms_id, "goods-issue 비즈니스 중복 — 건너뜀");
            tx.commit().await?;
            return Ok(Json(SyncResult { applied: false }));
        }
    }

    let si_line: Option<(Uuid, Uuid, Uuid)> = sqlx::query_as(
        r#"
        UPDATE erp.shipment_instruction_lines
        SET issued_qty = issued_qty + $2
        WHERE id = $1
        RETURNING shipment_instruction_id, sales_order_line_id, item_id
        "#,
    )
    .bind(si_line_id)
    .bind(qty)
    .fetch_optional(&mut *tx)
    .await?;

    let Some((si_id, so_line_id, _item_id)) = si_line else {
        tracing::warn!(ref_id = %si_line_id, "goods-issue refId 매칭 실패");
        tx.commit().await?;
        return Ok(Json(SyncResult { applied: false }));
    };

    let so_line: SalesOrderLine = sqlx::query_as(
        r#"
        UPDATE erp.sales_order_lines
        SET issued_qty = issued_qty + $2
        WHERE id = $1
        RETURNING *
        "#,
    )
    .bind(so_line_id)
    .bind(qty)
    .fetch_one(&mut *tx)
    .await?;

    let order: SalesOrder = sqlx::query_as("SELECT * FROM erp.sales_orders WHERE id = $1")
        .bind(so_line.sales_order_id)
        .fetch_one(&mut *tx)
        .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.billing_dues
            (id, sales_order_id, sales_order_line_id, item_id, quantity, amount, currency, source_event_id, wms_ledger_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(so_line.sales_order_id)
    .bind(so_line.id)
    .bind(so_line.item_id)
    .bind(qty)
    .bind(qty * so_line.unit_price)
    .bind(&order.currency)
    .bind(event.id)
    .bind(p.id)
    .execute(&mut *tx)
    .await?;

    let si_row: (String, String) = sqlx::query_as(
        "SELECT warehouse_code, status FROM erp.shipment_instructions WHERE id = $1",
    )
    .bind(si_id)
    .fetch_one(&mut *tx)
    .await?;

    if let Some(reservation_id) = p.reservation_id {
        shipment_reservation::apply_reserved_issue(
            &mut tx,
            reservation_id,
            si_line_id,
            so_line.item_id,
            &si_row.0,
            &order.company_code,
            qty,
            event.id,
        )
        .await?;
    } else {
        if shipment_reservation::has_active_line_reservation(&mut tx, si_line_id).await? {
            return Err(AppError::conflict(
                "Shipment line reserved",
                "활성 FIFO LOT 예약이 있는 출하지시는 예약 ID를 지정해야 합니다",
            ));
        }
        inventory::record_issue_fifo_lots(
            &mut tx,
            &si_row.0,
            so_line.item_id,
            &order.company_code,
            qty,
            "GOODS_ISSUE",
            event.id,
        )
        .await?;
    }

    let si_pairs: Vec<(Decimal, Decimal)> = sqlx::query_as(
        "SELECT instructed_qty, issued_qty FROM erp.shipment_instruction_lines WHERE shipment_instruction_id = $1",
    )
    .bind(si_id)
    .fetch_all(&mut *tx)
    .await?;
    let si_status = compute_shipment_status(&si_pairs);
    sqlx::query(
        "UPDATE erp.shipment_instructions SET status = $2, updated_at = NOW() WHERE id = $1",
    )
    .bind(si_id)
    .bind(si_status)
    .execute(&mut *tx)
    .await?;

    let so_pairs: Vec<(Decimal, Decimal)> = sqlx::query_as(
        "SELECT quantity, issued_qty FROM erp.sales_order_lines WHERE sales_order_id = $1",
    )
    .bind(so_line.sales_order_id)
    .fetch_all(&mut *tx)
    .await?;
    if let Some(so_status) = compute_order_status(&so_pairs) {
        sqlx::query("UPDATE erp.sales_orders SET status = $2, updated_at = NOW() WHERE id = $1")
            .bind(so_line.sales_order_id)
            .bind(so_status)
            .execute(&mut *tx)
            .await?;
    }

    tx.commit().await?;
    Ok(Json(SyncResult { applied: true }))
}

// --- Billing & Invoice ---

async fn get_invoice(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<InvoiceWithLines>, AppError> {
    let invoice: Invoice = sqlx::query_as("SELECT * FROM erp.invoices WHERE id = $1")
        .bind(id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("Invoice를 찾을 수 없습니다"))?;
    let lines: Vec<InvoiceLine> =
        sqlx::query_as("SELECT * FROM erp.invoice_lines WHERE invoice_id = $1")
            .bind(id)
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(InvoiceWithLines { invoice, lines }))
}

async fn issue_invoice(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<IssueInvoiceDto>,
) -> Result<(StatusCode, Json<InvoiceWithLines>), AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let order: SalesOrder = sqlx::query_as("SELECT * FROM erp.sales_orders WHERE id = $1")
        .bind(dto.sales_order_id)
        .fetch_optional(&state.pool)
        .await?
        .ok_or_else(|| AppError::not_found("수주를 찾을 수 없습니다"))?;

    let dues: Vec<BillingDue> = sqlx::query_as(
        "SELECT * FROM erp.billing_dues WHERE sales_order_id = $1 AND status = 'PENDING'",
    )
    .bind(dto.sales_order_id)
    .fetch_all(&state.pool)
    .await?;

    if dues.is_empty() {
        return Err(AppError::conflict(
            "No billing due",
            "청구할 출고 근거(Billing Due)가 없습니다",
        ));
    }

    let mut by_line: HashMap<Uuid, (Uuid, Decimal, Decimal)> = HashMap::new();
    let mut total = Decimal::ZERO;
    for d in &dues {
        total += d.amount;
        let entry = by_line
            .entry(d.sales_order_line_id)
            .or_insert((d.item_id, Decimal::ZERO, Decimal::ZERO));
        entry.1 += d.quantity;
        entry.2 += d.amount;
    }

    let invoice_no = next_code(&state.pool, "INVOICE").await?;
    let invoice_id = Uuid::now_v7();
    let issued_at = Utc::now();
    let due_date = issued_at + Duration::days(30);

    let mut tx = state.pool.begin().await?;
    let invoice: Invoice = sqlx::query_as(
        r#"
        INSERT INTO erp.invoices
            (id, invoice_no, sales_order_id, customer_id, company_code, currency, total_amount, status, issued_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'ISSUED', $8)
        RETURNING *
        "#,
    )
    .bind(invoice_id)
    .bind(&invoice_no)
    .bind(order.id)
    .bind(order.customer_id)
    .bind(&order.company_code)
    .bind(&order.currency)
    .bind(total)
    .bind(issued_at)
    .fetch_one(&mut *tx)
    .await?;

    let mut lines = Vec::with_capacity(by_line.len());
    for (so_line_id, (item_id, qty, amt)) in by_line {
        let line: InvoiceLine = sqlx::query_as(
            r#"
            INSERT INTO erp.invoice_lines
                (id, invoice_id, sales_order_line_id, item_id, quantity, amount)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING *
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(invoice_id)
        .bind(so_line_id)
        .bind(item_id)
        .bind(qty)
        .bind(amt)
        .fetch_one(&mut *tx)
        .await?;
        lines.push(line);
    }

    let due_ids: Vec<Uuid> = dues.iter().map(|d| d.id).collect();
    sqlx::query(
        "UPDATE erp.billing_dues SET status = 'BILLED', invoice_id = $2 WHERE id = ANY($1)",
    )
    .bind(&due_ids)
    .bind(invoice_id)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.ar_entries (id, invoice_id, customer_id, amount, currency, due_date, status)
        VALUES ($1, $2, $3, $4, $5, $6, 'OPEN')
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(invoice_id)
    .bind(order.customer_id)
    .bind(total)
    .bind(&order.currency)
    .bind(due_date)
    .execute(&mut *tx)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO erp.revenue_recognitions (id, invoice_id, amount, currency, recognized_at)
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(invoice_id)
    .bind(total)
    .bind(&order.currency)
    .bind(issued_at)
    .execute(&mut *tx)
    .await?;

    let payload = InvoicePayload {
        id: invoice.id,
        invoice_no: invoice.invoice_no.clone(),
        sales_order_id: invoice.sales_order_id,
        customer_id: invoice.customer_id,
        company_code: invoice.company_code.clone(),
        currency: invoice.currency.clone(),
        total_amount: invoice.total_amount.to_string(),
        issued_at: invoice.issued_at,
        lines: lines
            .iter()
            .map(|l| InvoiceEventLine {
                line_id: l.id,
                sales_order_line_id: l.sales_order_line_id,
                item_id: l.item_id,
                quantity: l.quantity.to_string(),
                amount: l.amount.to_string(),
            })
            .collect(),
    };
    enqueue_outbox(&mut tx, event_types::INVOICE_ISSUED, &payload).await?;

    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(InvoiceWithLines { invoice, lines })))
}

// --- MDM / WMS / CRM Sync Endpoints ---

async fn mdm_item_upserted(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(envelope): Json<DomainEventEnvelope<ItemPayload>>,
) -> Result<Json<SyncResult>, AppError> {
    verify_internal_secret(&state, &headers)?;
    Ok(Json(handle_item_upserted(&state.pool, envelope).await?))
}

async fn mdm_item_deactivated(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(envelope): Json<DomainEventEnvelope<ItemDeactivatedPayload>>,
) -> Result<Json<SyncResult>, AppError> {
    verify_internal_secret(&state, &headers)?;
    Ok(Json(handle_item_deactivated(&state.pool, envelope).await?))
}

async fn mdm_partner_upserted(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(envelope): Json<DomainEventEnvelope<PartnerPayload>>,
) -> Result<Json<SyncResult>, AppError> {
    verify_internal_secret(&state, &headers)?;
    Ok(Json(handle_partner_upserted(&state.pool, envelope).await?))
}

async fn wms_warehouse_synced(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(envelope): Json<DomainEventEnvelope<WarehouseSyncedPayload>>,
) -> Result<Json<SyncResult>, AppError> {
    verify_internal_secret(&state, &headers)?;
    Ok(Json(handle_warehouse_synced(&state.pool, envelope).await?))
}

async fn crm_handoff_requested(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(envelope): Json<DomainEventEnvelope<ErpHandoffRequestedPayload>>,
) -> Result<(StatusCode, Json<SyncResult>), AppError> {
    verify_internal_secret(&state, &headers)?;
    let res = handle_crm_handoff_requested(&state.pool, envelope).await?;
    Ok((StatusCode::ACCEPTED, Json(res)))
}

async fn mdm_bom_released(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(envelope): Json<DomainEventEnvelope<BomReleasedPayload>>,
) -> Result<Json<SyncResult>, AppError> {
    verify_internal_secret(&state, &headers)?;
    Ok(Json(handle_bom_released(&state.pool, envelope).await?))
}

async fn wms_stock_adjusted(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(envelope): Json<DomainEventEnvelope<WmsStockAdjustedPayload>>,
) -> Result<Json<SyncResult>, AppError> {
    verify_internal_secret(&state, &headers)?;
    Ok(Json(handle_wms_stock_adjusted(&state.pool, envelope).await?))
}
