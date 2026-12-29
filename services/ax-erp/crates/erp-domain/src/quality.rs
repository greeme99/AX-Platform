use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub fn normalize_inspection_type(raw: Option<&str>) -> Result<&'static str, AppError> {
    match raw.map(|s| s.trim().to_ascii_uppercase()).as_deref() {
        None | Some("") | Some("IQC") => Ok("IQC"),
        Some("IPQC") => Ok("IPQC"),
        Some("OQC") => Ok("OQC"),
        Some(other) => Err(AppError::bad_request(format!(
            "유효하지 않은 검사 유형입니다: {other} (허용: IQC, IPQC, OQC)"
        ))),
    }
}

pub fn normalize_inspection_verdict(raw: &str) -> Result<&'static str, AppError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "PASS" => Ok("PASS"),
        "FAIL" => Ok("FAIL"),
        "HOLD" => Ok("HOLD"),
        other => Err(AppError::bad_request(format!(
            "유효하지 않은 판정 값입니다: {other} (허용: PASS, FAIL, HOLD)"
        ))),
    }
}

pub fn normalize_capa_status(raw: &str) -> Result<&'static str, AppError> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "OPEN" => Ok("OPEN"),
        "IN_PROGRESS" => Ok("IN_PROGRESS"),
        "CLOSED" => Ok("CLOSED"),
        other => Err(AppError::bad_request(format!(
            "유효하지 않은 CAPA 상태입니다: {other} (허용: OPEN, IN_PROGRESS, CLOSED)"
        ))),
    }
}

/// Computes SPC capability indices (Cp, Cpk). Returns (None, None) when spec or std_dev is invalid.
pub fn compute_cp_cpk(usl: f64, lsl: f64, mean: f64, std_dev: f64) -> (Option<f64>, Option<f64>) {
    if std_dev <= 0.0 || usl <= lsl {
        return (None, None);
    }
    let cp = (usl - lsl) / (6.0 * std_dev);
    let cpu = (usl - mean) / (3.0 * std_dev);
    let cpl = (mean - lsl) / (3.0 * std_dev);
    let cpk = cpu.min(cpl);
    (Some(cp), Some(cpk))
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct InspectionStandard {
    pub id: Uuid,
    pub item_id: Uuid,
    pub inspection_type: String,
    pub characteristic: String,
    pub lsl: Option<Decimal>,
    pub usl: Option<Decimal>,
    pub target_value: Option<Decimal>,
    pub uom: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateInspectionStandardDto {
    pub item_id: Uuid,
    pub inspection_type: Option<String>,
    pub characteristic: String,
    pub lsl: Option<Decimal>,
    pub usl: Option<Decimal>,
    pub target_value: Option<Decimal>,
    pub uom: Option<String>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct QualityInspection {
    pub id: Uuid,
    pub inspection_no: String,
    pub item_id: Uuid,
    pub inspection_type: String,
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    pub lot_no: Option<String>,
    pub sample_qty: Decimal,
    pub defect_qty: Decimal,
    pub measured_value: Option<Decimal>,
    pub verdict: String,
    pub source: String,
    pub external_event_id: Option<Uuid>,
    pub inspected_at: DateTime<Utc>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateQualityInspectionDto {
    pub item_id: Uuid,
    pub inspection_type: Option<String>,
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    pub lot_no: Option<String>,
    pub sample_qty: Option<Decimal>,
    pub defect_qty: Option<Decimal>,
    pub measured_value: Option<Decimal>,
    pub verdict: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpcSummary {
    pub item_id: Uuid,
    pub sample_count: usize,
    pub lsl: Option<Decimal>,
    pub usl: Option<Decimal>,
    pub mean: Option<f64>,
    pub std_dev: Option<f64>,
    pub cp: Option<f64>,
    pub cpk: Option<f64>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct CapaAction {
    pub id: Uuid,
    pub capa_no: String,
    pub inspection_id: Option<Uuid>,
    pub item_id: Uuid,
    pub capa_type: String,
    pub title: String,
    pub root_cause: Option<String>,
    pub action_plan: Option<String>,
    pub status: String,
    pub due_at: Option<DateTime<Utc>>,
    pub closed_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCapaActionDto {
    pub inspection_id: Option<Uuid>,
    pub item_id: Uuid,
    pub capa_type: Option<String>,
    pub title: String,
    pub root_cause: Option<String>,
    pub action_plan: Option<String>,
    pub due_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCapaStatusDto {
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QmsInspectionCompletedPayload {
    pub item_id: Uuid,
    pub inspection_type: Option<String>,
    pub lot_no: Option<String>,
    pub sample_qty: Option<Decimal>,
    pub defect_qty: Option<Decimal>,
    pub measured_value: Option<Decimal>,
    pub verdict: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quality_normalizers_validate_enums() {
        assert_eq!(normalize_inspection_type(None).unwrap(), "IQC");
        assert_eq!(normalize_inspection_type(Some("oqc")).unwrap(), "OQC");
        assert!(normalize_inspection_type(Some("BAD")).is_err());

        assert_eq!(normalize_inspection_verdict("pass").unwrap(), "PASS");
        assert!(normalize_inspection_verdict("MAYBE").is_err());

        assert_eq!(normalize_capa_status("in_progress").unwrap(), "IN_PROGRESS");
        assert!(normalize_capa_status("DELETED").is_err());
    }

    #[test]
    fn spc_cp_cpk_calculation() {
        let (cp, cpk) = compute_cp_cpk(10.6, 9.4, 10.0, 0.1);
        assert!((cp.unwrap() - 2.0).abs() < 1e-9);
        assert!((cpk.unwrap() - 2.0).abs() < 1e-9);

        let (cp2, cpk2) = compute_cp_cpk(10.6, 9.4, 10.2, 0.1);
        assert!((cp2.unwrap() - 2.0).abs() < 1e-9);
        assert!((cpk2.unwrap() - (0.4 / 0.3)).abs() < 1e-9);

        assert_eq!(compute_cp_cpk(10.0, 10.0, 10.0, 0.1), (None, None));
        assert_eq!(compute_cp_cpk(10.6, 9.4, 10.0, 0.0), (None, None));
    }
}
