// Sprint 3 도메인 모델: 다통화 환율, 가격정책, 표준/실제원가, 국내 부가세(10%)
use chrono::{DateTime, NaiveDate, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn normalize_cost_type(raw: Option<&str>) -> Result<&'static str, AppError> {
    match raw.map(|s| s.trim().to_ascii_uppercase()).as_deref() {
        None | Some("") | Some("ACTUAL") => Ok("ACTUAL"),
        Some("STANDARD") => Ok("STANDARD"),
        Some(other) => Err(AppError::bad_request(format!(
            "유효하지 않은 원가 유형입니다: {other} (허용: STANDARD, ACTUAL)"
        ))),
    }
}

pub fn compute_total_cost(material: Decimal, labor: Decimal, overhead: Decimal) -> Decimal {
    material + labor + overhead
}

/// Computes domestic Korean VAT (default 10%): returns `(vat_amount, gross_amount)`.
pub fn compute_kr_vat(supply_amount: Decimal) -> (Decimal, Decimal) {
    let vat = (supply_amount * Decimal::from(10) / Decimal::from(100)).round_dp(2);
    (vat, supply_amount + vat)
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ExchangeRate {
    pub id: Uuid,
    pub base_currency: String,
    pub quote_currency: String,
    pub rate: Decimal,
    pub rate_date: NaiveDate,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertExchangeRateDto {
    pub base_currency: String,
    pub quote_currency: String,
    pub rate: Decimal,
    pub rate_date: NaiveDate,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PricePolicy {
    pub id: Uuid,
    pub company_code: String,
    pub plant_code: String,
    pub customer_id: Option<Uuid>,
    pub item_id: Uuid,
    pub currency: String,
    pub unit_price: Decimal,
    pub valid_from: NaiveDate,
    pub valid_to: Option<NaiveDate>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePricePolicyDto {
    pub company_code: Option<String>,
    pub plant_code: Option<String>,
    pub customer_id: Option<Uuid>,
    pub item_id: Uuid,
    pub currency: Option<String>,
    pub unit_price: Decimal,
    pub valid_from: NaiveDate,
    pub valid_to: Option<NaiveDate>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct CostRun {
    pub id: Uuid,
    pub company_code: String,
    pub plant_code: String,
    pub period_key: String,
    pub cost_type: String,
    pub total_material_cost: Decimal,
    pub total_labor_cost: Decimal,
    pub total_overhead_cost: Decimal,
    pub total_cost: Decimal,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCostRunDto {
    pub company_code: Option<String>,
    pub plant_code: Option<String>,
    pub period_key: String,
    pub cost_type: Option<String>,
    pub total_material_cost: Decimal,
    pub total_labor_cost: Decimal,
    pub total_overhead_cost: Decimal,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VatSummary {
    pub tax_regime: String,
    pub output_supply_amount: Decimal,
    pub output_vat_amount: Decimal,
    pub input_supply_amount: Decimal,
    pub input_vat_amount: Decimal,
    pub net_vat_payable: Decimal,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cost_and_kr_vat_math() {
        assert_eq!(normalize_cost_type(None).unwrap(), "ACTUAL");
        assert_eq!(normalize_cost_type(Some("standard")).unwrap(), "STANDARD");
        assert!(normalize_cost_type(Some("OTHER")).is_err());

        assert_eq!(
            compute_total_cost(Decimal::from(100), Decimal::from(40), Decimal::from(60)),
            Decimal::from(200)
        );
        let (vat, gross) = compute_kr_vat(Decimal::from(1000));
        assert_eq!(vat, Decimal::from(100));
        assert_eq!(gross, Decimal::from(1100));
    }
}
