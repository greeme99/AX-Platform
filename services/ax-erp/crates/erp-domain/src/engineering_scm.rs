use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn normalize_eco_change_type(raw: Option<&str>) -> Result<&'static str, AppError> {
    match raw.map(|s| s.trim().to_ascii_uppercase()).as_deref() {
        None | Some("") | Some("UPDATE") => Ok("UPDATE"),
        Some("ADD") => Ok("ADD"),
        Some("REMOVE") => Ok("REMOVE"),
        Some(other) => Err(AppError::bad_request(format!(
            "유효하지 않은 ECO 변경 유형입니다: {other} (허용: ADD, UPDATE, REMOVE)"
        ))),
    }
}

pub fn assert_eco_reviewable(status: &str) -> Result<(), AppError> {
    if status != "DRAFT" {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("DRAFT 상태의 ECO만 승인/반려할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

/// Computes MAPE (%) across `(forecast_qty, actual_qty)` pairs where `actual_qty > 0`.
pub fn compute_forecast_mape(pairs: &[(Decimal, Decimal)]) -> Option<f64> {
    let mut sum_pct = 0.0;
    let mut count = 0usize;
    for (forecast, actual) in pairs {
        if let (Some(f), Some(a)) = (forecast.to_f64(), actual.to_f64()) {
            if a > 0.0 {
                sum_pct += ((a - f).abs() / a) * 100.0;
                count += 1;
            }
        }
    }
    if count == 0 {
        None
    } else {
        Some(sum_pct / count as f64)
    }
}

/// S&OP gap = forecast_qty - on_hand_qty - on_order_qty (positive means shortage).
pub fn compute_sop_gap(forecast_qty: Decimal, on_hand_qty: Decimal, on_order_qty: Decimal) -> Decimal {
    forecast_qty - on_hand_qty - on_order_qty
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BomTreeNode {
    pub parent_item_id: Uuid,
    pub component_item_id: Uuid,
    pub qty_per: Decimal,
    pub uom: String,
    pub depth: usize,
    pub children: Vec<BomTreeNode>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct EcoRequest {
    pub id: Uuid,
    pub eco_no: String,
    pub item_id: Uuid,
    pub component_item_id: Uuid,
    pub change_type: String,
    pub new_qty_per: Option<Decimal>,
    pub uom: String,
    pub reason: Option<String>,
    pub status: String,
    pub approved_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateEcoRequestDto {
    pub item_id: Uuid,
    pub component_item_id: Uuid,
    pub change_type: Option<String>,
    pub new_qty_per: Option<Decimal>,
    pub uom: Option<String>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct DemandForecast {
    pub id: Uuid,
    pub forecast_no: String,
    pub item_id: Uuid,
    pub company_code: String,
    pub period_key: String,
    pub forecast_qty: Decimal,
    pub actual_qty: Option<Decimal>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDemandForecastDto {
    pub item_id: Uuid,
    pub company_code: String,
    pub period_key: String,
    pub forecast_qty: Decimal,
    pub actual_qty: Option<Decimal>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScmSopApprovedItemPayload {
    pub item_id: Uuid,
    pub period_key: String,
    pub forecast_qty: Decimal,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScmSopApprovedPayload {
    pub company_code: String,
    pub items: Vec<ScmSopApprovedItemPayload>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForecastAccuracySummary {
    pub evaluated_count: usize,
    pub mape_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SopGapRow {
    pub item_id: Uuid,
    pub forecast_qty: Decimal,
    pub on_hand_qty: Decimal,
    pub on_order_qty: Decimal,
    pub gap_qty: Decimal,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn eco_validation_and_guards() {
        assert_eq!(normalize_eco_change_type(None).unwrap(), "UPDATE");
        assert_eq!(normalize_eco_change_type(Some("add")).unwrap(), "ADD");
        assert_eq!(normalize_eco_change_type(Some("REMOVE")).unwrap(), "REMOVE");
        assert!(normalize_eco_change_type(Some("DROP")).is_err());

        assert!(assert_eco_reviewable("DRAFT").is_ok());
        assert!(assert_eco_reviewable("APPROVED").is_err());
    }

    #[test]
    fn forecast_mape_and_sop_gap_math() {
        let d90 = Decimal::from_str("90").unwrap();
        let d100 = Decimal::from_str("100").unwrap();
        let d110 = Decimal::from_str("110").unwrap();
        let d0 = Decimal::ZERO;

        let mape = compute_forecast_mape(&[(d90, d100), (d110, d100), (d50(), d0)]).unwrap();
        assert!((mape - 10.0).abs() < 1e-9);
        assert_eq!(compute_forecast_mape(&[(d100, d0)]), None);

        assert_eq!(
            compute_sop_gap(d100, Decimal::from_str("40").unwrap(), Decimal::from_str("20").unwrap()),
            Decimal::from_str("40").unwrap()
        );
    }

    fn d50() -> Decimal {
        Decimal::from_str("50").unwrap()
    }
}
