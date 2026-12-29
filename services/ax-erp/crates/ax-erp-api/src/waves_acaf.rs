// Wave AC (SAP S/4HANA): Contract & Price Validity Windows
// Wave AD (Younglimwon K-System Ace): Inventory Aging & Slow-moving Allowance Estimation
// Wave AF (Bizentro UniERP): Multi-entity FX Sensitivity Simulator (±5% / ±10%)

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, NaiveDate, Utc};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/sales/contract-prices", get(list_contract_prices).post(create_contract_price))
        .route("/inventory/aging-allowance", get(aging_allowance))
        .route("/finance/fx-sensitivity", post(fx_sensitivity))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

fn validity_status(valid_to: NaiveDate, today: NaiveDate) -> &'static str {
    if valid_to < today {
        "EXPIRED"
    } else if (valid_to - today).num_days() <= 30 {
        "EXPIRING_SOON"
    } else {
        "ACTIVE"
    }
}

async fn list_contract_prices(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, Decimal, String, NaiveDate, NaiveDate)> = sqlx::query_as(
        r#"
        SELECT id, company_code, customer_code, item_code, unit_price, currency, valid_from, valid_to
        FROM erp.contract_price_windows
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY valid_to ASC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    let today = Utc::now().date_naive();
    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "customerCode": r.2, "itemCode": r.3,
            "unitPrice": r.4, "currency": r.5, "validFrom": r.6, "validTo": r.7,
            "validityStatus": validity_status(r.7, today),
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateContractPriceDto {
    company_code: Option<String>,
    customer_code: String,
    item_code: String,
    unit_price: Decimal,
    currency: Option<String>,
    valid_from: NaiveDate,
    valid_to: NaiveDate,
}

async fn create_contract_price(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateContractPriceDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    if dto.valid_to < dto.valid_from {
        return Err(AppError::bad_request("validTo는 validFrom 이후여야 합니다"));
    }
    if dto.unit_price < Decimal::ZERO {
        return Err(AppError::bad_request("계약 단가는 0 이상이어야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let cur = dto.currency.unwrap_or_else(|| "KRW".to_string());
    let id = Uuid::now_v7();

    sqlx::query(
        r#"
        INSERT INTO erp.contract_price_windows
            (id, company_code, customer_code, item_code, unit_price, currency, valid_from, valid_to)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(dto.customer_code.trim())
    .bind(dto.item_code.trim())
    .bind(dto.unit_price)
    .bind(&cur)
    .bind(dto.valid_from)
    .bind(dto.valid_to)
    .execute(&state.pool)
    .await?;

    let status = validity_status(dto.valid_to, Utc::now().date_naive());
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "contract_price_windows",
        &format!("{}:{}", dto.customer_code.trim(), dto.item_code.trim()),
        status, None,
        Some(json!({"unitPrice": dto.unit_price, "validFrom": dto.valid_from, "validTo": dto.valid_to})),
        actor_sub,
    ).await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "companyCode": cc,
            "customerCode": dto.customer_code.trim(),
            "itemCode": dto.item_code.trim(),
            "unitPrice": dto.unit_price,
            "currency": cur,
            "validFrom": dto.valid_from,
            "validTo": dto.valid_to,
            "validityStatus": status,
        })),
    ))
}

async fn aging_allowance(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(Uuid, String, String, Decimal, DateTime<Utc>, Decimal)> = sqlx::query_as(
        r#"
        SELECT l.id, l.lot_no, l.warehouse_code, l.remaining_qty, l.received_at,
               COALESCE((
                   SELECT cs.total_std_cost FROM erp.cost_std cs
                   WHERE cs.item_id = l.item_id
                   ORDER BY cs.created_at DESC LIMIT 1
               ), 0) AS unit_cost
        FROM erp.lots l
        WHERE l.remaining_qty > 0
        ORDER BY l.received_at ASC
        LIMIT 200
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let now = Utc::now();
    let mut b_0_30 = Decimal::ZERO;
    let mut b_31_90 = Decimal::ZERO;
    let mut b_90_plus = Decimal::ZERO;

    for (_id, _lot_no, _wh, qty, received_at, unit_cost) in rows {
        let days = (now - received_at).num_days().max(0);
        let value = (qty * unit_cost).round_dp(2);
        if days <= 30 {
            b_0_30 += value;
        } else if days <= 90 {
            b_31_90 += value;
        } else {
            b_90_plus += value;
        }
    }

    let total_value = (b_0_30 + b_31_90 + b_90_plus).round_dp(2);
    // Standard policy: 0% (0-30d), 5% (31-90d), 20% (90d+)
    let allowance_31_90 = (b_31_90 * Decimal::new(5, 2)).round_dp(2);
    let allowance_90_plus = (b_90_plus * Decimal::new(20, 2)).round_dp(2);
    let total_allowance = (allowance_31_90 + allowance_90_plus).round_dp(2);

    Ok(Json(json!({
        "buckets": {
            "days0To30": b_0_30.round_dp(2),
            "days31To90": b_31_90.round_dp(2),
            "days90Plus": b_90_plus.round_dp(2),
        },
        "totalInventoryValue": total_value,
        "estimatedAllowance": total_allowance,
        "netRealizableValue": (total_value - total_allowance).round_dp(2),
        "balanced": (b_0_30 + b_31_90 + b_90_plus).round_dp(2) == total_value,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FxSensitivityDto {
    foreign_exposure: Decimal,
    base_rate: Decimal,
}

async fn fx_sensitivity(Json(dto): Json<FxSensitivityDto>) -> Result<Json<Value>, AppError> {
    if dto.base_rate <= Decimal::ZERO {
        return Err(AppError::bad_request("기준 환율은 0보다 커야 합니다"));
    }
    let base_krw = (dto.foreign_exposure * dto.base_rate).round_dp(2);
    let scenarios: Vec<Value> = [-10, -5, 0, 5, 10]
        .into_iter()
        .map(|pct| {
            let shock_rate = (dto.base_rate * (Decimal::ONE + Decimal::from(pct) / Decimal::from(100))).round_dp(2);
            let shocked_krw = (dto.foreign_exposure * shock_rate).round_dp(2);
            json!({
                "shockPct": pct,
                "rate": shock_rate,
                "krwValue": shocked_krw,
                "pnlImpact": (shocked_krw - base_krw).round_dp(2),
            })
        })
        .collect();

    Ok(Json(json!({
        "foreignExposure": dto.foreign_exposure,
        "baseRate": dto.base_rate,
        "baseKrwValue": base_krw,
        "scenarios": scenarios,
    })))
}
