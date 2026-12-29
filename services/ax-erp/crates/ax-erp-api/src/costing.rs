// Sprint 3 API: 환율/다통화, 가격정책, 표준/실제원가, 국내 부가세 집계
use axum::{
    extract::{Extension, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use erp_core::{auth::Actor, AppError};
use erp_domain::costing::{
    compute_kr_vat, compute_total_cost, normalize_cost_type, CostRun, CreateCostRunDto,
    CreatePricePolicyDto, ExchangeRate, PricePolicy, UpsertExchangeRateDto, VatSummary,
};
use rust_decimal::Decimal;
use uuid::Uuid;

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/finance/exchange-rates",
            get(list_exchange_rates).post(upsert_exchange_rate),
        )
        .route(
            "/sales/price-policies",
            get(list_price_policies).post(create_price_policy),
        )
        .route("/costing/runs", get(list_cost_runs).post(create_cost_run))
        .route("/finance/vat-summary", get(vat_summary))
}

async fn list_exchange_rates(
    State(state): State<AppState>,
) -> Result<Json<Vec<ExchangeRate>>, AppError> {
    let items: Vec<ExchangeRate> = sqlx::query_as(
        "SELECT * FROM erp.exchange_rates ORDER BY rate_date DESC, base_currency, quote_currency",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

async fn upsert_exchange_rate(
    State(state): State<AppState>,
    Json(dto): Json<UpsertExchangeRateDto>,
) -> Result<(StatusCode, Json<ExchangeRate>), AppError> {
    if dto.rate <= Decimal::ZERO {
        return Err(AppError::bad_request("환율은 0보다 커야 합니다"));
    }
    let row: ExchangeRate = sqlx::query_as(
        r#"
        INSERT INTO erp.exchange_rates (id, base_currency, quote_currency, rate, rate_date)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (base_currency, quote_currency, rate_date) DO UPDATE SET
            rate = EXCLUDED.rate
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.base_currency.to_ascii_uppercase())
    .bind(dto.quote_currency.to_ascii_uppercase())
    .bind(dto.rate)
    .bind(dto.rate_date)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn list_price_policies(
    State(state): State<AppState>,
) -> Result<Json<Vec<PricePolicy>>, AppError> {
    let items: Vec<PricePolicy> =
        sqlx::query_as("SELECT * FROM erp.price_policies ORDER BY valid_from DESC, item_id ASC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_price_policy(
    State(state): State<AppState>,
    Json(dto): Json<CreatePricePolicyDto>,
) -> Result<(StatusCode, Json<PricePolicy>), AppError> {
    if dto.unit_price < Decimal::ZERO {
        return Err(AppError::bad_request("단가는 0 이상이어야 합니다"));
    }
    let row: PricePolicy = sqlx::query_as(
        r#"
        INSERT INTO erp.price_policies
            (id, company_code, plant_code, customer_id, item_id, currency, unit_price, valid_from, valid_to)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.company_code.unwrap_or_else(|| "AX".to_string()))
    .bind(dto.plant_code.unwrap_or_else(|| "P01".to_string()))
    .bind(dto.customer_id)
    .bind(dto.item_id)
    .bind(dto.currency.unwrap_or_else(|| "KRW".to_string()))
    .bind(dto.unit_price)
    .bind(dto.valid_from)
    .bind(dto.valid_to)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn list_cost_runs(State(state): State<AppState>) -> Result<Json<Vec<CostRun>>, AppError> {
    let items: Vec<CostRun> =
        sqlx::query_as("SELECT * FROM erp.cost_runs ORDER BY period_key DESC, created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_cost_run(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateCostRunDto>,
) -> Result<(StatusCode, Json<CostRun>), AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let cost_type = normalize_cost_type(dto.cost_type.as_deref())?;
    let total = compute_total_cost(
        dto.total_material_cost,
        dto.total_labor_cost,
        dto.total_overhead_cost,
    );
    let row: CostRun = sqlx::query_as(
        r#"
        INSERT INTO erp.cost_runs
            (id, company_code, plant_code, period_key, cost_type, total_material_cost, total_labor_cost, total_overhead_cost, total_cost)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.company_code.unwrap_or_else(|| "AX".to_string()))
    .bind(dto.plant_code.unwrap_or_else(|| "P01".to_string()))
    .bind(dto.period_key)
    .bind(cost_type)
    .bind(dto.total_material_cost)
    .bind(dto.total_labor_cost)
    .bind(dto.total_overhead_cost)
    .bind(total)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn vat_summary(State(state): State<AppState>) -> Result<Json<VatSummary>, AppError> {
    let (output_supply_amount,): (Decimal,) =
        sqlx::query_as("SELECT COALESCE(SUM(total_amount), 0) FROM erp.invoices")
            .fetch_one(&state.pool)
            .await?;
    let (input_supply_amount,): (Decimal,) =
        sqlx::query_as("SELECT COALESCE(SUM(amount), 0) FROM erp.ap_entries")
            .fetch_one(&state.pool)
            .await?;

    let (output_vat_amount, _) = compute_kr_vat(output_supply_amount);
    let (input_vat_amount, _) = compute_kr_vat(input_supply_amount);

    Ok(Json(VatSummary {
        tax_regime: "KR_VAT_10".to_string(),
        output_supply_amount,
        output_vat_amount,
        input_supply_amount,
        input_vat_amount,
        net_vat_payable: output_vat_amount - input_vat_amount,
    }))
}
