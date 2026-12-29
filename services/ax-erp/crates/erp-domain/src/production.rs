use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn assert_mo_releasable(status: &str) -> Result<(), AppError> {
    if status != "PLANNED" {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("PLANNED 상태의 생산오더만 확정(RELEASE)할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn assert_mo_cancellable(status: &str) -> Result<(), AppError> {
    if status != "PLANNED" {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("PLANNED 상태의 생산오더만 취소할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn assert_mo_reportable(status: &str) -> Result<(), AppError> {
    if !matches!(status, "RELEASED" | "PARTIALLY_COMPLETED") {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!(
                "RELEASED 또는 PARTIALLY_COMPLETED 상태의 생산오더만 실적을 등록할 수 있습니다 (현재: {status})"
            ),
        ));
    }
    Ok(())
}

pub fn compute_mo_status(planned_qty: Decimal, completed_qty: Decimal) -> &'static str {
    if completed_qty >= planned_qty {
        "COMPLETED"
    } else if completed_qty > Decimal::ZERO {
        "PARTIALLY_COMPLETED"
    } else {
        "RELEASED"
    }
}

/// Net material shortage = max(0, gross_requirement - on_hand - on_order).
pub fn compute_mrp_shortage(
    gross_requirement: Decimal,
    on_hand: Decimal,
    on_order: Decimal,
) -> Decimal {
    let net = gross_requirement - on_hand - on_order;
    if net > Decimal::ZERO {
        net
    } else {
        Decimal::ZERO
    }
}

/// Evaluates MES completion reconciliation status without auto-posting accounting entries.
pub fn evaluate_mes_review_status(
    order_found: bool,
    planned_qty: Decimal,
    already_completed: Decimal,
    incoming_good: Decimal,
) -> &'static str {
    if !order_found {
        "UNMATCHED"
    } else if already_completed + incoming_good > planned_qty {
        "QTY_MISMATCH"
    } else {
        "MATCHED"
    }
}

// --- BOM ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BomItem {
    pub id: Uuid,
    pub parent_item_id: Uuid,
    pub component_item_id: Uuid,
    pub qty_per: Decimal,
    pub uom: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertBomItemDto {
    pub parent_item_id: Uuid,
    pub component_item_id: Uuid,
    pub qty_per: Decimal,
    pub uom: Option<String>,
}

// --- Production Order ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ProductionOrder {
    pub id: Uuid,
    pub order_no: String,
    pub item_id: Uuid,
    pub warehouse_code: String,
    pub company_code: String,
    pub planned_qty: Decimal,
    pub completed_qty: Decimal,
    pub scrap_qty: Decimal,
    pub uom: String,
    pub status: String,
    pub due_at: Option<DateTime<Utc>>,
    pub released_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateProductionOrderDto {
    pub item_id: Uuid,
    pub warehouse_code: String,
    pub company_code: String,
    pub planned_qty: Decimal,
    pub uom: Option<String>,
    pub due_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ProductionResult {
    pub id: Uuid,
    pub production_order_id: Uuid,
    pub good_qty: Decimal,
    pub scrap_qty: Decimal,
    pub warehouse_code: String,
    pub source: String,
    pub external_event_id: Option<Uuid>,
    pub recorded_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordProductionResultDto {
    pub good_qty: Decimal,
    pub scrap_qty: Option<Decimal>,
    pub warehouse_code: Option<String>,
    pub recorded_at: Option<DateTime<Utc>>,
}

// --- MRP ---

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MrpRequirementRow {
    pub component_item_id: Uuid,
    pub uom: String,
    pub gross_requirement: Decimal,
    pub on_hand_qty: Decimal,
    pub on_order_qty: Decimal,
    pub shortage_qty: Decimal,
}

// --- Rework ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ReworkOrder {
    pub id: Uuid,
    pub rework_no: String,
    pub production_order_id: Uuid,
    pub item_id: Uuid,
    pub warehouse_code: String,
    pub qty: Decimal,
    pub reason: Option<String>,
    pub status: String,
    pub completed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateReworkOrderDto {
    pub production_order_id: Uuid,
    pub warehouse_code: Option<String>,
    pub qty: Decimal,
    pub reason: Option<String>,
}

// --- Period Close ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ProductionPeriodClose {
    pub id: Uuid,
    pub company_code: String,
    pub period_key: String,
    pub closed_by: Option<String>,
    pub closed_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseProductionPeriodDto {
    pub company_code: String,
    pub period_key: String,
}

// --- MES Completion Inbox ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MesCompletionPayload {
    pub order_no: String,
    pub good_qty: Decimal,
    #[serde(default)]
    pub scrap_qty: Decimal,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct MesCompletionRecord {
    pub id: Uuid,
    pub event_id: Uuid,
    pub order_no: String,
    pub production_order_id: Option<Uuid>,
    pub good_qty: Decimal,
    pub scrap_qty: Decimal,
    pub review_status: String,
    pub received_at: DateTime<Utc>,
    pub reviewed_by: Option<String>,
    pub reviewed_at: Option<DateTime<Utc>>,
}

// --- Outbox Payloads ---

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionOrderEventPayload {
    pub id: Uuid,
    pub order_no: String,
    pub item_id: Uuid,
    pub warehouse_code: String,
    pub company_code: String,
    pub planned_qty: String,
    pub completed_qty: String,
    pub scrap_qty: String,
    pub status: String,
    pub occurred_at: DateTime<Utc>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn mo_state_guards_and_status_calculation() {
        assert!(assert_mo_releasable("PLANNED").is_ok());
        assert!(assert_mo_releasable("RELEASED").is_err());
        assert!(assert_mo_cancellable("PLANNED").is_ok());
        assert!(assert_mo_cancellable("COMPLETED").is_err());
        assert!(assert_mo_reportable("RELEASED").is_ok());
        assert!(assert_mo_reportable("PARTIALLY_COMPLETED").is_ok());
        assert!(assert_mo_reportable("PLANNED").is_err());

        let d10 = Decimal::from_str("10").unwrap();
        let d4 = Decimal::from_str("4").unwrap();
        assert_eq!(compute_mo_status(d10, d10), "COMPLETED");
        assert_eq!(compute_mo_status(d10, d4), "PARTIALLY_COMPLETED");
        assert_eq!(compute_mo_status(d10, Decimal::ZERO), "RELEASED");
    }

    #[test]
    fn mrp_shortage_never_negative() {
        let d100 = Decimal::from_str("100").unwrap();
        let d40 = Decimal::from_str("40").unwrap();
        let d25 = Decimal::from_str("25").unwrap();
        let d80 = Decimal::from_str("80").unwrap();

        assert_eq!(compute_mrp_shortage(d100, d40, d25), Decimal::from_str("35").unwrap());
        assert_eq!(compute_mrp_shortage(d100, d80, d40), Decimal::ZERO);
    }

    #[test]
    fn mes_completion_review_classification() {
        let d10 = Decimal::from_str("10").unwrap();
        let d6 = Decimal::from_str("6").unwrap();
        let d4 = Decimal::from_str("4").unwrap();
        let d5 = Decimal::from_str("5").unwrap();

        assert_eq!(evaluate_mes_review_status(false, d10, Decimal::ZERO, d4), "UNMATCHED");
        assert_eq!(evaluate_mes_review_status(true, d10, d6, d4), "MATCHED");
        assert_eq!(evaluate_mes_review_status(true, d10, d6, d5), "QTY_MISMATCH");
    }
}
