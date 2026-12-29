use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub const RECONCILIATION_EPSILON: &str = "0.0005";

pub fn normalize_serial_status(raw: &str) -> Result<&'static str, AppError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "IN_STOCK" => Ok("IN_STOCK"),
        "SHIPPED" => Ok("SHIPPED"),
        "DEFECTIVE" => Ok("DEFECTIVE"),
        "SCRAPPED" => Ok("SCRAPPED"),
        other => Err(AppError::bad_request(format!(
            "유효하지 않은 시리얼 상태입니다: {other}"
        ))),
    }
}

/// Plans FIFO consumption across active lots (ordered oldest-first).
/// Returns `(lot_id, qty_to_consume)` pairs. Never consumes more than available per lot.
pub fn plan_fifo_consumption(lots: &[(Uuid, Decimal)], requested_qty: Decimal) -> Vec<(Uuid, Decimal)> {
    let mut remaining = requested_qty;
    let mut plan = Vec::new();
    for (lot_id, available) in lots {
        if remaining <= Decimal::ZERO {
            break;
        }
        if *available <= Decimal::ZERO {
            continue;
        }
        let take = (*available).min(remaining);
        plan.push((*lot_id, take));
        remaining -= take;
    }
    plan
}

/// Only active_lot_total > on_hand + epsilon is treated as a true inconsistency
/// (legacy imported stock with untracked qty is allowed, matching prototype policy).
pub fn is_lot_reconciliation_ok(on_hand: Decimal, active_lot_total: Decimal) -> bool {
    let eps = RECONCILIATION_EPSILON.parse::<Decimal>().unwrap_or(Decimal::ZERO);
    active_lot_total <= on_hand + eps
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InventoryItem {
    pub id: Uuid,
    pub warehouse_code: String,
    pub item_id: Uuid,
    pub company_code: String,
    pub qty_on_hand: Decimal,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Lot {
    pub id: Uuid,
    pub lot_no: String,
    pub warehouse_code: String,
    pub item_id: Uuid,
    pub initial_qty: Decimal,
    pub remaining_qty: Decimal,
    pub ref_type: String,
    pub ref_id: Option<Uuid>,
    pub received_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LotReconciliationRow {
    pub warehouse_code: String,
    pub item_id: Uuid,
    pub qty_on_hand: Decimal,
    pub active_lot_total: Decimal,
    pub untracked_qty: Decimal,
    pub consistent: bool,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SerialNumber {
    pub serial_no: String,
    pub lot_id: Option<Uuid>,
    pub item_id: Uuid,
    pub warehouse_code: String,
    pub status: String,
    pub updated_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSerialStatusDto {
    pub status: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn fifo_plan_consumes_oldest_lots_first() {
        let l1 = Uuid::now_v7();
        let l2 = Uuid::now_v7();
        let l3 = Uuid::now_v7();
        let plan = plan_fifo_consumption(
            &[
                (l1, Decimal::from_str("4").unwrap()),
                (l2, Decimal::from_str("6").unwrap()),
                (l3, Decimal::from_str("5").unwrap()),
            ],
            Decimal::from_str("7").unwrap(),
        );
        assert_eq!(
            plan,
            vec![
                (l1, Decimal::from_str("4").unwrap()),
                (l2, Decimal::from_str("3").unwrap()),
            ]
        );
    }

    #[test]
    fn reconciliation_flags_only_lot_excess() {
        let ten = Decimal::from_str("10").unwrap();
        let six = Decimal::from_str("6").unwrap();
        let eleven = Decimal::from_str("11").unwrap();

        assert!(is_lot_reconciliation_ok(ten, ten));
        assert!(is_lot_reconciliation_ok(ten, six)); // untracked legacy stock allowed
        assert!(!is_lot_reconciliation_ok(ten, eleven)); // bug: LOT exceeds on-hand
    }

    #[test]
    fn serial_status_validation() {
        assert_eq!(normalize_serial_status("defective").unwrap(), "DEFECTIVE");
        assert!(normalize_serial_status("UNKNOWN").is_err());
    }
}
