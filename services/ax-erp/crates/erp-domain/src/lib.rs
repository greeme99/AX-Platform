pub mod costing;
pub mod dashboard;
pub mod engineering_scm;
pub mod enterprise;
pub mod finance;
pub mod inventory;
pub mod platform_ext;
pub mod procurement;
pub mod production;
pub mod quality;

use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

// --- State transition policies (1:1 with AX-Platform sales-order-policy.ts) ---

pub fn assert_confirmable(status: &str) -> Result<(), AppError> {
    if status != "DRAFT" {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("DRAFT 상태의 수주만 확정할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn assert_cancellable(status: &str) -> Result<(), AppError> {
    if status != "DRAFT" {
        return Err(AppError::conflict(
            "Invalid state transition",
            format!("DRAFT 상태의 수주만 직접 취소할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn compute_shipment_status(line_pairs: &[(Decimal, Decimal)]) -> &'static str {
    if line_pairs.iter().all(|(instructed, issued)| issued >= instructed) {
        "COMPLETED"
    } else {
        "PARTIALLY_ISSUED"
    }
}

pub fn compute_order_status(line_pairs: &[(Decimal, Decimal)]) -> Option<&'static str> {
    let done = line_pairs.iter().all(|(qty, issued)| issued >= qty);
    let partial = line_pairs.iter().any(|(_, issued)| *issued > Decimal::ZERO);
    if done {
        Some("ISSUED")
    } else if partial {
        Some("PARTIALLY_ISSUED")
    } else {
        None
    }
}

// --- Customer ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Customer {
    pub id: Uuid,
    pub customer_code: String,
    pub customer_name: String,
    pub mdm_partner_id: Option<Uuid>,
    pub country_code: String,
    pub currency: String,
    pub payment_term: Option<String>,
    pub credit_limit: Decimal,
    pub grade: Option<String>,
    pub status: String,
    pub company_code: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCustomerDto {
    pub customer_code: Option<String>,
    pub customer_name: String,
    pub mdm_partner_id: Option<Uuid>,
    pub country_code: Option<String>,
    pub currency: Option<String>,
    pub payment_term: Option<String>,
    pub credit_limit: Option<Decimal>,
    pub grade: Option<String>,
    pub company_code: String,
}

// --- Sales Order ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrder {
    pub id: Uuid,
    pub order_no: String,
    pub customer_id: Uuid,
    pub customer_po_no: Option<String>,
    pub company_code: String,
    pub currency: String,
    pub status: String,
    pub channel: String,
    pub channel_ref_no: Option<String>,
    pub requested_delivery_at: Option<DateTime<Utc>>,
    pub ordered_at: Option<DateTime<Utc>>,
    pub version: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderLine {
    pub id: Uuid,
    pub sales_order_id: Uuid,
    pub line_no: i32,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub uom: String,
    pub unit_price: Decimal,
    pub requested_delivery_at: Option<DateTime<Utc>>,
    pub ship_instructed_qty: Decimal,
    pub issued_qty: Decimal,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderWithLines {
    #[serde(flatten)]
    pub order: SalesOrder,
    pub lines: Vec<SalesOrderLine>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSalesOrderLineDto {
    pub line_no: i32,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub uom: String,
    pub unit_price: Option<Decimal>,
    pub requested_delivery_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSalesOrderDto {
    pub customer_id: Uuid,
    pub customer_po_no: Option<String>,
    pub company_code: String,
    pub currency: Option<String>,
    pub channel: Option<String>,
    pub channel_ref_no: Option<String>,
    pub requested_delivery_at: Option<DateTime<Utc>>,
    pub lines: Vec<CreateSalesOrderLineDto>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmSalesOrderDto {
    pub warehouse_code: String,
    pub requested_ship_at: Option<DateTime<Utc>>,
}

// --- Billing & Invoice ---

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BillingDue {
    pub id: Uuid,
    pub sales_order_id: Uuid,
    pub sales_order_line_id: Uuid,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub amount: Decimal,
    pub currency: String,
    pub status: String,
    pub source_event_id: Uuid,
    pub invoice_id: Option<Uuid>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct Invoice {
    pub id: Uuid,
    pub invoice_no: String,
    pub sales_order_id: Uuid,
    pub customer_id: Uuid,
    pub company_code: String,
    pub currency: String,
    pub total_amount: Decimal,
    pub status: String,
    pub issued_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceLine {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub sales_order_line_id: Uuid,
    pub item_id: Uuid,
    pub quantity: Decimal,
    pub amount: Decimal,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceWithLines {
    #[serde(flatten)]
    pub invoice: Invoice,
    pub lines: Vec<InvoiceLine>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueInvoiceDto {
    pub sales_order_id: Uuid,
}

// --- Event payloads (1:1 with @ax/event-schema) ---

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderEventLine {
    pub line_id: Uuid,
    pub item_id: Uuid,
    pub quantity: String,
    pub uom: String,
    pub unit_price: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderPayload {
    pub id: Uuid,
    pub order_no: String,
    pub customer_id: Uuid,
    pub company_code: String,
    pub currency: String,
    pub status: String,
    pub ordered_at: DateTime<Utc>,
    pub lines: Vec<SalesOrderEventLine>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipmentInstructionEventLine {
    #[serde(rename = "lineId")]
    pub source_line_id: Uuid,
    pub sales_order_line_id: Uuid,
    pub item_id: Uuid,
    #[serde(rename = "quantity")]
    pub instructed_qty: String,
    pub uom: String,
    pub lot_policy: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipmentInstructionPayload {
    pub shipment_instruction_id: Uuid,
    pub shipment_instruction_no: String,
    #[serde(rename = "version")]
    pub source_version: i32,
    pub company_code: String,
    pub warehouse_code: String,
    pub sales_order_id: Uuid,
    pub requested_ship_at: DateTime<Utc>,
    pub lines: Vec<ShipmentInstructionEventLine>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer: Option<ShipmentCustomerEvidence>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipmentCustomerEvidence {
    pub erp_customer_id: Uuid,
    pub mdm_partner_id: Uuid,
    pub customer_code: String,
    pub customer_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipmentLotReservationAllocationEvidence {
    pub allocation_id: Uuid,
    pub lot_id: Uuid,
    pub lot_no: String,
    pub allocation_order: i32,
    pub reserved_qty: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipmentLotReservationEvidencePayload {
    pub shipment_instruction_id: Uuid,
    pub shipment_instruction_version: i32,
    pub shipment_instruction_line_id: Uuid,
    pub reservation_id: Uuid,
    pub mes_shipment_id: String,
    pub request_id: Uuid,
    pub item_id: Uuid,
    pub company_code: String,
    pub warehouse_id: Uuid,
    pub warehouse_code: String,
    pub uom: String,
    pub requested_qty: String,
    pub allocations: Vec<ShipmentLotReservationAllocationEvidence>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoodsIssuePayload {
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    pub quantity: String,
    #[serde(default)]
    pub reservation_id: Option<Uuid>,
    #[serde(default)]
    pub id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceEventLine {
    pub line_id: Uuid,
    pub sales_order_line_id: Uuid,
    pub item_id: Uuid,
    pub quantity: String,
    pub amount: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoicePayload {
    pub id: Uuid,
    pub invoice_no: String,
    pub sales_order_id: Uuid,
    pub customer_id: Uuid,
    pub company_code: String,
    pub currency: String,
    pub total_amount: String,
    pub issued_at: DateTime<Utc>,
    pub lines: Vec<InvoiceEventLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaginatedResponse<T> {
    pub items: Vec<T>,
    pub page: i64,
    pub size: i64,
    pub total: i64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn sales_order_state_guards() {
        assert!(assert_confirmable("DRAFT").is_ok());
        assert!(assert_confirmable("CONFIRMED").is_err());
        assert!(assert_cancellable("DRAFT").is_ok());
        assert!(assert_cancellable("ISSUED").is_err());
    }

    #[test]
    fn fulfillment_status_calculation_full_and_partial() {
        let d10 = Decimal::from_str("10").unwrap();
        let d5 = Decimal::from_str("5").unwrap();
        let d0 = Decimal::ZERO;

        assert_eq!(compute_shipment_status(&[(d10, d10)]), "COMPLETED");
        assert_eq!(compute_shipment_status(&[(d10, d5)]), "PARTIALLY_ISSUED");

        assert_eq!(compute_order_status(&[(d10, d10)]), Some("ISSUED"));
        assert_eq!(compute_order_status(&[(d10, d5)]), Some("PARTIALLY_ISSUED"));
        assert_eq!(compute_order_status(&[(d10, d0)]), None);
    }
}
