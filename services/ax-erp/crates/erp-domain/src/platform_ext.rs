// Sprint 1-2 도메인 모델: 결재 분리, 역분개, 계보(Genealogy), MFDS 우선 UDI
use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn assert_approval_decidable(status: &str) -> Result<(), AppError> {
    if status != "PENDING" {
        return Err(AppError::conflict(
            "Invalid approval transition",
            format!("PENDING 상태의 결재만 승인/반려할 수 있습니다 (현재: {status})"),
        ));
    }
    Ok(())
}

pub fn normalize_approval_decision(raw: &str) -> Result<&'static str, AppError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "APPROVED" => Ok("APPROVED"),
        "REJECTED" => Ok("REJECTED"),
        other => Err(AppError::bad_request(format!(
            "유효하지 않은 결재 결정입니다: {other} (허용: APPROVED, REJECTED)"
        ))),
    }
}

pub fn normalize_udi_authority(raw: Option<&str>) -> Result<&'static str, AppError> {
    match raw.map(|s| s.trim().to_ascii_uppercase()).as_deref() {
        None | Some("") | Some("MFDS") => Ok("MFDS"),
        Some("FDA") => Ok("FDA"),
        Some("EU_MDR") => Ok("EU_MDR"),
        Some(other) => Err(AppError::bad_request(format!(
            "지원하지 않는 UDI 규제 기관입니다: {other} (허용: MFDS, FDA, EU_MDR)"
        ))),
    }
}

pub fn swap_debit_credit(lines: &[(String, Decimal, Decimal)]) -> Vec<(String, Decimal, Decimal)> {
    lines
        .iter()
        .map(|(acc, dr, cr)| (acc.clone(), *cr, *dr))
        .collect()
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub id: Uuid,
    pub approval_no: String,
    pub company_code: String,
    pub plant_code: String,
    pub doc_type: String,
    pub doc_id: Uuid,
    pub requested_by: Option<String>,
    pub decided_by: Option<String>,
    pub status: String,
    pub comment: Option<String>,
    pub requested_at: DateTime<Utc>,
    pub decided_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateApprovalDto {
    pub company_code: Option<String>,
    pub plant_code: Option<String>,
    pub doc_type: String,
    pub doc_id: Uuid,
    pub comment: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecideApprovalDto {
    pub decision: String, // APPROVED | REJECTED
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GenealogyLink {
    pub id: Uuid,
    pub company_code: String,
    pub plant_code: String,
    pub parent_type: String,
    pub parent_ref: String,
    pub child_type: String,
    pub child_ref: String,
    pub qty: Decimal,
    pub linked_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateGenealogyLinkDto {
    pub company_code: Option<String>,
    pub plant_code: Option<String>,
    pub parent_type: String,
    pub parent_ref: String,
    pub child_type: String,
    pub child_ref: String,
    pub qty: Option<Decimal>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenealogyTraceResult {
    pub target_ref: String,
    pub upstream: Vec<GenealogyLink>,
    pub downstream: Vec<GenealogyLink>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct UdiRecord {
    pub id: Uuid,
    pub company_code: String,
    pub plant_code: String,
    pub item_id: Uuid,
    pub serial_no: Option<String>,
    pub lot_no: Option<String>,
    pub authority: String,
    pub udi_di: String,
    pub udi_pi: Option<String>,
    pub manufactured_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateUdiRecordDto {
    pub company_code: Option<String>,
    pub plant_code: Option<String>,
    pub item_id: Uuid,
    pub serial_no: Option<String>,
    pub lot_no: Option<String>,
    pub authority: Option<String>,
    pub udi_di: String,
    pub udi_pi: Option<String>,
    pub manufactured_at: Option<DateTime<Utc>>,
    pub expires_at: Option<DateTime<Utc>>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_and_udi_validators() {
        assert!(assert_approval_decidable("PENDING").is_ok());
        assert!(assert_approval_decidable("APPROVED").is_err());
        assert_eq!(normalize_approval_decision("approved").unwrap(), "APPROVED");
        assert!(normalize_approval_decision("HOLD").is_err());

        assert_eq!(normalize_udi_authority(None).unwrap(), "MFDS");
        assert_eq!(normalize_udi_authority(Some("fda")).unwrap(), "FDA");
        assert_eq!(normalize_udi_authority(Some("EU_MDR")).unwrap(), "EU_MDR");
        assert!(normalize_udi_authority(Some("PMDA")).is_err());
    }

    #[test]
    fn reversal_swaps_debit_and_credit() {
        let swapped = swap_debit_credit(&[
            ("1100".to_string(), Decimal::from(100), Decimal::ZERO),
            ("4100".to_string(), Decimal::ZERO, Decimal::from(100)),
        ]);
        assert_eq!(swapped[0], ("1100".to_string(), Decimal::ZERO, Decimal::from(100)));
        assert_eq!(swapped[1], ("4100".to_string(), Decimal::from(100), Decimal::ZERO));
    }
}
