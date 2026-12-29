use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use erp_core::{auth::Actor, next_code, AppError};
use erp_domain::enterprise::{
    score_vendor, CreatePurchaseRequestDto, CreateSalesQuoteDto, CreateSalesReturnDto,
    CreateVendorEvaluationDto, PurchaseRequest, SalesQuote, SalesReturn, VendorEvaluation,
};
use rust_decimal::Decimal;
use uuid::Uuid;

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/sales-quotes", get(list_quotes).post(create_quote))
        .route("/sales-quotes/:id/accept", post(accept_quote))
        .route("/sales-returns", get(list_returns).post(create_return))
        .route("/sales-returns/:id/approve", post(approve_return))
        .route("/purchase-requests", get(list_prs).post(create_pr))
        .route("/purchase-requests/:id/approve", post(approve_pr))
        .route(
            "/vendor-evaluations",
            get(list_vendor_evals).post(create_vendor_eval),
        )
}

async fn list_quotes(State(state): State<AppState>) -> Result<Json<Vec<SalesQuote>>, AppError> {
    let items: Vec<SalesQuote> =
        sqlx::query_as("SELECT * FROM erp.sales_quotes ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_quote(
    State(state): State<AppState>,
    Json(dto): Json<CreateSalesQuoteDto>,
) -> Result<(StatusCode, Json<SalesQuote>), AppError> {
    if dto.total_amount < Decimal::ZERO {
        return Err(AppError::bad_request("견적 금액은 0 이상이어야 합니다"));
    }
    let quote_no = next_code(&state.pool, "SALES_QUOTE").await?;
    let row: SalesQuote = sqlx::query_as(
        r#"
        INSERT INTO erp.sales_quotes
            (id, quote_no, customer_id, company_code, currency, total_amount, valid_until)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(quote_no)
    .bind(dto.customer_id)
    .bind(dto.company_code)
    .bind(dto.currency.unwrap_or_else(|| "KRW".to_string()))
    .bind(dto.total_amount)
    .bind(dto.valid_until)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn accept_quote(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<SalesQuote>, AppError> {
    let row: SalesQuote = sqlx::query_as(
        r#"
        UPDATE erp.sales_quotes
        SET status = 'ACCEPTED', updated_at = NOW()
        WHERE id = $1 AND status IN ('DRAFT', 'SENT')
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "DRAFT/SENT 상태의 견적만 수락할 수 있습니다",
        )
    })?;
    Ok(Json(row))
}

async fn list_returns(State(state): State<AppState>) -> Result<Json<Vec<SalesReturn>>, AppError> {
    let items: Vec<SalesReturn> =
        sqlx::query_as("SELECT * FROM erp.sales_returns ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_return(
    State(state): State<AppState>,
    Json(dto): Json<CreateSalesReturnDto>,
) -> Result<(StatusCode, Json<SalesReturn>), AppError> {
    if dto.quantity <= Decimal::ZERO {
        return Err(AppError::bad_request("반품 수량은 0보다 커야 합니다"));
    }
    let return_no = next_code(&state.pool, "SALES_RETURN").await?;
    let row: SalesReturn = sqlx::query_as(
        r#"
        INSERT INTO erp.sales_returns
            (id, return_no, sales_order_id, customer_id, company_code, item_id, quantity, reason)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(return_no)
    .bind(dto.sales_order_id)
    .bind(dto.customer_id)
    .bind(dto.company_code)
    .bind(dto.item_id)
    .bind(dto.quantity)
    .bind(dto.reason)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn approve_return(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<SalesReturn>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let row: SalesReturn = sqlx::query_as(
        r#"
        UPDATE erp.sales_returns
        SET status = 'APPROVED', updated_at = NOW()
        WHERE id = $1 AND status = 'REQUESTED'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "REQUESTED 상태의 반품만 승인할 수 있습니다",
        )
    })?;
    Ok(Json(row))
}

async fn list_prs(State(state): State<AppState>) -> Result<Json<Vec<PurchaseRequest>>, AppError> {
    let items: Vec<PurchaseRequest> =
        sqlx::query_as("SELECT * FROM erp.purchase_requests ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_pr(
    State(state): State<AppState>,
    Json(dto): Json<CreatePurchaseRequestDto>,
) -> Result<(StatusCode, Json<PurchaseRequest>), AppError> {
    if dto.quantity <= Decimal::ZERO {
        return Err(AppError::bad_request("구매요청 수량은 0보다 커야 합니다"));
    }
    let pr_no = next_code(&state.pool, "PURCHASE_REQUEST").await?;
    let row: PurchaseRequest = sqlx::query_as(
        r#"
        INSERT INTO erp.purchase_requests
            (id, pr_no, item_id, company_code, quantity, uom, needed_by, reason)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(pr_no)
    .bind(dto.item_id)
    .bind(dto.company_code)
    .bind(dto.quantity)
    .bind(dto.uom.unwrap_or_else(|| "EA".to_string()))
    .bind(dto.needed_by)
    .bind(dto.reason)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn approve_pr(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<PurchaseRequest>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let row: PurchaseRequest = sqlx::query_as(
        r#"
        UPDATE erp.purchase_requests
        SET status = 'APPROVED', updated_at = NOW()
        WHERE id = $1 AND status = 'DRAFT'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "DRAFT 상태의 구매요청만 승인할 수 있습니다",
        )
    })?;
    Ok(Json(row))
}

async fn list_vendor_evals(
    State(state): State<AppState>,
) -> Result<Json<Vec<VendorEvaluation>>, AppError> {
    let items: Vec<VendorEvaluation> = sqlx::query_as(
        "SELECT * FROM erp.vendor_evaluations ORDER BY eval_period DESC, total_score DESC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

async fn create_vendor_eval(
    State(state): State<AppState>,
    Json(dto): Json<CreateVendorEvaluationDto>,
) -> Result<(StatusCode, Json<VendorEvaluation>), AppError> {
    let (total_score, grade) =
        score_vendor(dto.quality_score, dto.delivery_score, dto.price_score)?;
    let row: VendorEvaluation = sqlx::query_as(
        r#"
        INSERT INTO erp.vendor_evaluations
            (id, vendor_id, eval_period, quality_score, delivery_score, price_score, total_score, grade)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.vendor_id)
    .bind(dto.eval_period)
    .bind(dto.quality_score)
    .bind(dto.delivery_score)
    .bind(dto.price_score)
    .bind(total_score)
    .bind(grade)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}
