use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn normalize_po_type(raw: Option<&str>) -> Result<&'static str, AppError> {
    match raw.map(|s| s.trim().to_ascii_uppercase()).as_deref() {
        None | Some("") | Some("STANDARD") => Ok("STANDARD"),
        Some("OUTSOURCING") => Ok("OUTSOURCING"),
        Some("CONSIGNMENT") => Ok("CONSIGNMENT"),
        Some(other) => Err(AppError::bad_request(format!(
            "유효하지 않은 발주 유형(poType)입니다: {other}"
        ))),
    }
}

pub fn assert_po_approvable(status: &str) -> Result<(), AppError> {
    if status != "DRAFT" {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("DRAFT 상태의 발주만 승인할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn assert_po_cancellable(status: &str) -> Result<(), AppError> {
    if status != "DRAFT" {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("DRAFT 상태의 발주만 취소할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn assert_po_receivable(status: &str) -> Result<(), AppError> {
    if !matches!(status, "APPROVED" | "PARTIALLY_RECEIVED") {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("승인(APPROVED) 또는 부분입고 상태의 발주만 입고 처리할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn compute_po_receipt_status(line_pairs: &[(Decimal, Decimal)]) -> &'static str {
    let all_done = line_pairs.iter().all(|(ordered, received)| received >= ordered);
    let any_received = line_pairs.iter().any(|(_, received)| *received > Decimal::ZERO);
    if all_done {
        "RECEIVED"
    } else if any_received {
        "PARTIALLY_RECEIVED"
    } else {
        "APPROVED"
    }
}

// --- Vendor ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Vendor {
    pub id: Uuid,
    pub vendor_code: String,
    pub vendor_name: String,
    pub mdm_partner_id: Option<Uuid>,
    pub country_code: String,
    pub currency: String,
    pub payment_term: Option<String>,
    pub status: String,
    pub company_code: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateVendorDto {
    pub vendor_code: Option<String>,
    pub vendor_name: String,
    pub mdm_partner_id: Option<Uuid>,
    pub country_code: Option<String>,
    pub currency: Option<String>,
    pub payment_term: Option<String>,
    pub company_code: String,
}

// --- Purchase Order ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseOrder {
    pub id: Uuid,
    pub po_no: String,
    pub po_type: String,
    pub vendor_id: Uuid,
    pub company_code: String,
    pub currency: String,
    pub status: String,
    pub expected_delivery_at: Option<DateTime<Utc>>,
    pub approved_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseOrderLine {
    pub id: Uuid,
    pub purchase_order_id: Uuid,
    pub line_no: i32,
    pub item_id: Uuid,
    pub ordered_qty: Decimal,
    pub received_qty: Decimal,
    pub uom: String,
    pub unit_price: Decimal,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseOrderWithLines {
    #[serde(flatten)]
    pub order: PurchaseOrder,
    pub lines: Vec<PurchaseOrderLine>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePurchaseOrderLineDto {
    pub line_no: i32,
    pub item_id: Uuid,
    pub ordered_qty: Decimal,
    pub uom: String,
    pub unit_price: Option<Decimal>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePurchaseOrderDto {
    pub vendor_id: Uuid,
    pub po_type: Option<String>,
    pub company_code: String,
    pub currency: Option<String>,
    pub expected_delivery_at: Option<DateTime<Utc>>,
    pub lines: Vec<CreatePurchaseOrderLineDto>,
}

// --- Goods Receipt ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GoodsReceipt {
    pub id: Uuid,
    pub gr_no: String,
    pub purchase_order_id: Uuid,
    pub warehouse_code: String,
    pub received_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GoodsReceiptLine {
    pub id: Uuid,
    pub goods_receipt_id: Uuid,
    pub purchase_order_line_id: Uuid,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub uom: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsReceiptWithLines {
    #[serde(flatten)]
    pub receipt: GoodsReceipt,
    pub lines: Vec<GoodsReceiptLine>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateGoodsReceiptLineDto {
    pub purchase_order_line_id: Uuid,
    pub quantity: Decimal,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateGoodsReceiptDto {
    pub warehouse_code: String,
    pub lines: Vec<CreateGoodsReceiptLineDto>,
}

// --- Outbox Payloads ---

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseOrderApprovedPayload {
    pub id: Uuid,
    pub po_no: String,
    pub po_type: String,
    pub vendor_id: Uuid,
    pub company_code: String,
    pub currency: String,
    pub approved_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsReceiptPostedLine {
    pub purchase_order_line_id: Uuid,
    pub item_id: Uuid,
    pub quantity: String,
    pub uom: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsReceiptPostedPayload {
    pub goods_receipt_id: Uuid,
    pub gr_no: String,
    pub purchase_order_id: Uuid,
    pub warehouse_code: String,
    pub received_at: DateTime<Utc>,
    pub lines: Vec<GoodsReceiptPostedLine>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn po_type_validation() {
        assert_eq!(normalize_po_type(None).unwrap(), "STANDARD");
        assert_eq!(normalize_po_type(Some("outsourcing")).unwrap(), "OUTSOURCING");
        assert_eq!(normalize_po_type(Some("CONSIGNMENT")).unwrap(), "CONSIGNMENT");
        assert!(normalize_po_type(Some("INVALID")).is_err());
    }

    #[test]
    fn po_state_guards_and_receipt_status() {
        assert!(assert_po_approvable("DRAFT").is_ok());
        assert!(assert_po_approvable("APPROVED").is_err());
        assert!(assert_po_receivable("APPROVED").is_ok());
        assert!(assert_po_receivable("PARTIALLY_RECEIVED").is_ok());
        assert!(assert_po_receivable("DRAFT").is_err());

        let d10 = Decimal::from_str("10").unwrap();
        let d4 = Decimal::from_str("4").unwrap();
        assert_eq!(compute_po_receipt_status(&[(d10, d10)]), "RECEIVED");
        assert_eq!(compute_po_receipt_status(&[(d10, d4)]), "PARTIALLY_RECEIVED");
        assert_eq!(compute_po_receipt_status(&[(d10, Decimal::ZERO)]), "APPROVED");
    }
}
