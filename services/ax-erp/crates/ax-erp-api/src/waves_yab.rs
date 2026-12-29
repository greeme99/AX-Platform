// Wave Y (SAP S/4HANA): Customer Credit Limits & Over-limit Block Gate
// Wave Z (Younglimwon K-System Ace): Department Budget vs Actual Control
// Wave AB (Bizentro UniERP): Customs HS Code, Country of Origin & Clearance Checklist

use axum::{
    extract::{Extension, Query, State},
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        // Wave Y
        .route("/sales/credit-limits", get(list_credit_limits).post(upsert_credit_limit))
        .route("/sales/credit-check", post(credit_check))
        // Wave Z
        .route("/finance/budgets", get(list_budgets).post(upsert_budget))
        .route("/finance/budget-check", post(budget_check))
        // Wave AB
        .route("/logistics/hs-codes", get(list_hs_codes).post(upsert_hs_code))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyPeriodQuery {
    company_code: Option<String>,
    period_key: Option<String>,
}

// ---------- Wave Y: Customer Credit Limits ----------

async fn list_credit_limits(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Decimal, String, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, customer_code, credit_limit, currency, status, updated_at
        FROM erp.customer_credit_limits
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY updated_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "customerCode": r.2,
            "creditLimit": r.3, "currency": r.4, "status": r.5, "updatedAt": r.6,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertCreditLimitDto {
    company_code: Option<String>,
    customer_code: String,
    credit_limit: Decimal,
    currency: Option<String>,
    status: Option<String>,
}

async fn upsert_credit_limit(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<UpsertCreditLimitDto>,
) -> Result<Json<Value>, AppError> {
    if dto.credit_limit < Decimal::ZERO {
        return Err(AppError::bad_request("여신한도는 0 이상이어야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let cur = dto.currency.unwrap_or_else(|| "KRW".to_string());
    let status = dto.status.unwrap_or_else(|| "ACTIVE".to_string()).trim().to_ascii_uppercase();
    if status != "ACTIVE" && status != "HOLD" {
        return Err(AppError::bad_request("status는 ACTIVE 또는 HOLD여야 합니다"));
    }
    let id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO erp.customer_credit_limits (id, company_code, customer_code, credit_limit, currency, status, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,NOW())
        ON CONFLICT (company_code, customer_code) DO UPDATE SET
            credit_limit = EXCLUDED.credit_limit,
            currency = EXCLUDED.currency,
            status = EXCLUDED.status,
            updated_at = NOW()
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(dto.customer_code.trim())
    .bind(dto.credit_limit)
    .bind(&cur)
    .bind(&status)
    .execute(&state.pool)
    .await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "customer_credit_limits", dto.customer_code.trim(), &status, None,
        Some(json!({"creditLimit": dto.credit_limit, "currency": cur})),
        actor_sub,
    ).await;

    Ok(Json(json!({
        "companyCode": cc,
        "customerCode": dto.customer_code.trim(),
        "creditLimit": dto.credit_limit,
        "currency": cur,
        "status": status,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreditCheckDto {
    company_code: Option<String>,
    customer_code: String,
    order_amount: Decimal,
}

async fn credit_check(
    State(state): State<AppState>,
    Json(dto): Json<CreditCheckDto>,
) -> Result<Json<Value>, AppError> {
    if dto.order_amount < Decimal::ZERO {
        return Err(AppError::bad_request("수주 금액은 0 이상이어야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let limit_row: Option<(Decimal, String)> = sqlx::query_as(
        "SELECT credit_limit, status FROM erp.customer_credit_limits WHERE company_code = $1 AND customer_code = $2",
    )
    .bind(&cc)
    .bind(dto.customer_code.trim())
    .fetch_optional(&state.pool)
    .await?;

    let Some((credit_limit, status)) = limit_row else {
        return Ok(Json(json!({
            "companyCode": cc,
            "customerCode": dto.customer_code.trim(),
            "orderAmount": dto.order_amount,
            "decision": "ALLOWED",
            "reason": "여신한도 미설정 고객",
        })));
    };

    let (open_ar,): (Decimal,) = sqlx::query_as(
        r#"
        SELECT COALESCE(SUM(a.amount), 0)
        FROM erp.ar_entries a
        JOIN erp.customers c ON c.id = a.customer_id
        WHERE c.customer_code = $1 AND a.status = 'OPEN'
        "#,
    )
    .bind(dto.customer_code.trim())
    .fetch_one(&state.pool)
    .await?;

    let projected = (open_ar + dto.order_amount).round_dp(2);
    let decision = if status == "HOLD" || projected > credit_limit {
        "BLOCKED"
    } else {
        "ALLOWED"
    };
    let remaining = (credit_limit - projected).round_dp(2);

    Ok(Json(json!({
        "companyCode": cc,
        "customerCode": dto.customer_code.trim(),
        "creditLimit": credit_limit,
        "openArAmount": open_ar.round_dp(2),
        "orderAmount": dto.order_amount.round_dp(2),
        "projectedExposure": projected,
        "remainingCredit": remaining,
        "status": status,
        "decision": decision,
    })))
}

// ---------- Wave Z: Department Budget vs Actual ----------

async fn list_budgets(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let pk = q.period_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, Decimal, Decimal, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, dept_code, period_key, budget_amount, spent_amount, currency, updated_at
        FROM erp.dept_budgets
        WHERE ($1::text IS NULL OR company_code = $1)
          AND ($2::text IS NULL OR period_key = $2)
        ORDER BY updated_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| {
            let rate = if r.4 > Decimal::ZERO {
                ((r.5 / r.4) * Decimal::from(100)).round_dp(2)
            } else {
                Decimal::ZERO
            };
            json!({
                "id": r.0, "companyCode": r.1, "deptCode": r.2, "periodKey": r.3,
                "budgetAmount": r.4, "spentAmount": r.5, "remainingAmount": (r.4 - r.5).round_dp(2),
                "executionRatePct": rate, "currency": r.6, "updatedAt": r.7,
            })
        })
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertBudgetDto {
    company_code: Option<String>,
    dept_code: String,
    period_key: String,
    budget_amount: Decimal,
    spent_amount: Option<Decimal>,
    currency: Option<String>,
}

async fn upsert_budget(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<UpsertBudgetDto>,
) -> Result<Json<Value>, AppError> {
    let spent = dto.spent_amount.unwrap_or(Decimal::ZERO);
    if dto.budget_amount < Decimal::ZERO || spent < Decimal::ZERO {
        return Err(AppError::bad_request("예산·집행금액은 0 이상이어야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let cur = dto.currency.unwrap_or_else(|| "KRW".to_string());

    sqlx::query(
        r#"
        INSERT INTO erp.dept_budgets (id, company_code, dept_code, period_key, budget_amount, spent_amount, currency, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
        ON CONFLICT (company_code, dept_code, period_key) DO UPDATE SET
            budget_amount = EXCLUDED.budget_amount,
            spent_amount = EXCLUDED.spent_amount,
            currency = EXCLUDED.currency,
            updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(&cc)
    .bind(dto.dept_code.trim())
    .bind(dto.period_key.trim())
    .bind(dto.budget_amount)
    .bind(spent)
    .bind(&cur)
    .execute(&state.pool)
    .await?;

    let rate = if dto.budget_amount > Decimal::ZERO {
        ((spent / dto.budget_amount) * Decimal::from(100)).round_dp(2)
    } else {
        Decimal::ZERO
    };
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "dept_budgets", &format!("{}:{}", dto.dept_code.trim(), dto.period_key.trim()), "UPSERT", None,
        Some(json!({"budgetAmount": dto.budget_amount, "spentAmount": spent})),
        actor_sub,
    ).await;

    Ok(Json(json!({
        "companyCode": cc,
        "deptCode": dto.dept_code.trim(),
        "periodKey": dto.period_key.trim(),
        "budgetAmount": dto.budget_amount,
        "spentAmount": spent,
        "remainingAmount": (dto.budget_amount - spent).round_dp(2),
        "executionRatePct": rate,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BudgetCheckDto {
    company_code: Option<String>,
    dept_code: String,
    period_key: String,
    request_amount: Decimal,
}

async fn budget_check(
    State(state): State<AppState>,
    Json(dto): Json<BudgetCheckDto>,
) -> Result<Json<Value>, AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let row: Option<(Decimal, Decimal)> = sqlx::query_as(
        "SELECT budget_amount, spent_amount FROM erp.dept_budgets WHERE company_code = $1 AND dept_code = $2 AND period_key = $3",
    )
    .bind(&cc)
    .bind(dto.dept_code.trim())
    .bind(dto.period_key.trim())
    .fetch_optional(&state.pool)
    .await?;

    let Some((budget, spent)) = row else {
        return Err(AppError::not_found("편성된 부서 예산을 찾을 수 없습니다"));
    };
    let projected = (spent + dto.request_amount).round_dp(2);
    let decision = if projected > budget { "BLOCKED" } else { "ALLOWED" };
    let rate = if budget > Decimal::ZERO {
        ((projected / budget) * Decimal::from(100)).round_dp(2)
    } else {
        Decimal::ZERO
    };

    Ok(Json(json!({
        "companyCode": cc,
        "deptCode": dto.dept_code.trim(),
        "periodKey": dto.period_key.trim(),
        "budgetAmount": budget,
        "spentAmount": spent,
        "requestAmount": dto.request_amount,
        "projectedSpent": projected,
        "projectedRatePct": rate,
        "decision": decision,
    })))
}

// ---------- Wave AB: Customs HS Code & Origin Master ----------

async fn list_hs_codes(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, String, Decimal, String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, item_code, hs_code, origin_country, tariff_rate_pct, clearance_status, updated_at
        FROM erp.customs_hs_codes
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY updated_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "itemCode": r.2, "hsCode": r.3,
            "originCountry": r.4, "tariffRatePct": r.5, "clearanceStatus": r.6, "updatedAt": r.7,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertHsCodeDto {
    company_code: Option<String>,
    item_code: String,
    hs_code: String,
    origin_country: Option<String>,
    tariff_rate_pct: Option<Decimal>,
    clearance_status: Option<String>,
}

async fn upsert_hs_code(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<UpsertHsCodeDto>,
) -> Result<Json<Value>, AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let origin = dto.origin_country.unwrap_or_else(|| "KR".to_string()).trim().to_ascii_uppercase();
    let rate = dto.tariff_rate_pct.unwrap_or(Decimal::ZERO);
    let status = dto.clearance_status.unwrap_or_else(|| "PENDING".to_string()).trim().to_ascii_uppercase();
    if status != "PENDING" && status != "READY" && status != "CLEARED" {
        return Err(AppError::bad_request("clearanceStatus는 PENDING, READY, CLEARED 중 하나여야 합니다"));
    }

    sqlx::query(
        r#"
        INSERT INTO erp.customs_hs_codes (id, company_code, item_code, hs_code, origin_country, tariff_rate_pct, clearance_status, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,NOW())
        ON CONFLICT (company_code, item_code) DO UPDATE SET
            hs_code = EXCLUDED.hs_code,
            origin_country = EXCLUDED.origin_country,
            tariff_rate_pct = EXCLUDED.tariff_rate_pct,
            clearance_status = EXCLUDED.clearance_status,
            updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(&cc)
    .bind(dto.item_code.trim())
    .bind(dto.hs_code.trim())
    .bind(&origin)
    .bind(rate)
    .bind(&status)
    .execute(&state.pool)
    .await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "customs_hs_codes", dto.item_code.trim(), &status, None,
        Some(json!({"hsCode": dto.hs_code.trim(), "originCountry": origin, "tariffRatePct": rate})),
        actor_sub,
    ).await;

    Ok(Json(json!({
        "companyCode": cc,
        "itemCode": dto.item_code.trim(),
        "hsCode": dto.hs_code.trim(),
        "originCountry": origin,
        "tariffRatePct": rate,
        "clearanceStatus": status,
    })))
}
