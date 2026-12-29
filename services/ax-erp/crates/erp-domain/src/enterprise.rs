use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Computes weighted vendor evaluation score (40% quality, 40% delivery, 20% price) and grade.
pub fn score_vendor(
    quality: Decimal,
    delivery: Decimal,
    price: Decimal,
) -> Result<(Decimal, &'static str), AppError> {
    let hundred = Decimal::from(100);
    for (label, v) in [("quality", quality), ("delivery", delivery), ("price", price)] {
        if v < Decimal::ZERO || v > hundred {
            return Err(AppError::bad_request(format!(
                "{label} 점수는 0~100 범위여야 합니다"
            )));
        }
    }
    let total = (quality * Decimal::from(40) + delivery * Decimal::from(40) + price * Decimal::from(20))
        / hundred;
    let grade = if total >= Decimal::from(90) {
        "A"
    } else if total >= Decimal::from(80) {
        "B"
    } else if total >= Decimal::from(70) {
        "C"
    } else {
        "D"
    };
    Ok((total, grade))
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SalesQuote {
    pub id: Uuid,
    pub quote_no: String,
    pub customer_id: Uuid,
    pub company_code: String,
    pub currency: String,
    pub total_amount: Decimal,
    pub status: String,
    pub valid_until: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSalesQuoteDto {
    pub customer_id: Uuid,
    pub company_code: String,
    pub currency: Option<String>,
    pub total_amount: Decimal,
    pub valid_until: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SalesReturn {
    pub id: Uuid,
    pub return_no: String,
    pub sales_order_id: Uuid,
    pub customer_id: Uuid,
    pub company_code: String,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub reason: Option<String>,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSalesReturnDto {
    pub sales_order_id: Uuid,
    pub customer_id: Uuid,
    pub company_code: String,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseRequest {
    pub id: Uuid,
    pub pr_no: String,
    pub item_id: Uuid,
    pub company_code: String,
    pub quantity: Decimal,
    pub uom: String,
    pub needed_by: Option<DateTime<Utc>>,
    pub reason: Option<String>,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePurchaseRequestDto {
    pub item_id: Uuid,
    pub company_code: String,
    pub quantity: Decimal,
    pub uom: Option<String>,
    pub needed_by: Option<DateTime<Utc>>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct VendorEvaluation {
    pub id: Uuid,
    pub vendor_id: Uuid,
    pub eval_period: String,
    pub quality_score: Decimal,
    pub delivery_score: Decimal,
    pub price_score: Decimal,
    pub total_score: Decimal,
    pub grade: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateVendorEvaluationDto {
    pub vendor_id: Uuid,
    pub eval_period: String,
    pub quality_score: Decimal,
    pub delivery_score: Decimal,
    pub price_score: Decimal,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vendor_scoring_and_grades() {
        let (s1, g1) = score_vendor(Decimal::from(95), Decimal::from(90), Decimal::from(85)).unwrap();
        assert_eq!(s1, Decimal::from(91));
        assert_eq!(g1, "A");

        let (s2, g2) = score_vendor(Decimal::from(75), Decimal::from(75), Decimal::from(75)).unwrap();
        assert_eq!(s2, Decimal::from(75));
        assert_eq!(g2, "C");

        assert!(score_vendor(Decimal::from(105), Decimal::from(80), Decimal::from(80)).is_err());
    }
}
