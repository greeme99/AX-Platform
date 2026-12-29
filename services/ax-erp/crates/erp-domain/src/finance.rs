use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Validates double-entry balance: must have >= 2 lines, non-negative debit/credit,
/// positive total, and SUM(debit) == SUM(credit).
pub fn assert_journal_balanced(lines: &[(Decimal, Decimal)]) -> Result<Decimal, AppError> {
    if lines.len() < 2 {
        return Err(AppError::bad_request(
            "복식부기 전표는 최소 2개 이상의 분개 라인이 필요합니다",
        ));
    }
    let mut total_debit = Decimal::ZERO;
    let mut total_credit = Decimal::ZERO;
    for (dr, cr) in lines {
        if *dr < Decimal::ZERO || *cr < Decimal::ZERO {
            return Err(AppError::bad_request("차변/대변 금액은 0 이상이어야 합니다"));
        }
        if *dr > Decimal::ZERO && *cr > Decimal::ZERO {
            return Err(AppError::bad_request(
                "단일 라인에 차변과 대변을 동시에 입력할 수 없습니다",
            ));
        }
        total_debit += *dr;
        total_credit += *cr;
    }
    if total_debit <= Decimal::ZERO {
        return Err(AppError::bad_request("전표 합계 금액은 0보다 커야 합니다"));
    }
    if total_debit != total_credit {
        return Err(AppError::bad_request(format!(
            "차변({total_debit})과 대변({total_credit}) 합계가 일치하지 않습니다"
        )));
    }
    Ok(total_debit)
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct GlAccount {
    pub account_code: String,
    pub account_name: String,
    pub account_type: String,
    pub active: bool,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntry {
    pub id: Uuid,
    pub entry_no: String,
    pub company_code: String,
    pub entry_date: DateTime<Utc>,
    pub period_key: String,
    pub currency: String,
    pub description: String,
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    pub status: String,
    pub created_by: Option<String>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntryLine {
    pub id: Uuid,
    pub journal_entry_id: Uuid,
    pub line_no: i32,
    pub account_code: String,
    pub debit: Decimal,
    pub credit: Decimal,
    pub memo: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalEntryWithLines {
    #[serde(flatten)]
    pub entry: JournalEntry,
    pub lines: Vec<JournalEntryLine>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateJournalLineDto {
    pub account_code: String,
    #[serde(default)]
    pub debit: Decimal,
    #[serde(default)]
    pub credit: Decimal,
    pub memo: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateJournalEntryDto {
    pub company_code: String,
    pub entry_date: Option<DateTime<Utc>>,
    pub currency: Option<String>,
    pub description: String,
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    pub lines: Vec<CreateJournalLineDto>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ApEntry {
    pub id: Uuid,
    pub ap_no: String,
    pub vendor_id: Uuid,
    pub purchase_order_id: Option<Uuid>,
    pub company_code: String,
    pub amount: Decimal,
    pub currency: String,
    pub due_date: Option<DateTime<Utc>>,
    pub status: String,
    pub paid_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateApEntryDto {
    pub vendor_id: Uuid,
    pub purchase_order_id: Option<Uuid>,
    pub company_code: String,
    pub amount: Decimal,
    pub currency: Option<String>,
    pub due_date: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct ArEntryView {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub customer_id: Uuid,
    pub amount: Decimal,
    pub currency: String,
    pub due_date: Option<DateTime<Utc>>,
    pub status: String,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct FiscalPeriodClose {
    pub id: Uuid,
    pub company_code: String,
    pub period_key: String,
    pub closed_by: Option<String>,
    pub closed_at: DateTime<Utc>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseFiscalPeriodDto {
    pub company_code: String,
    pub period_key: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialBalanceRow {
    pub account_code: String,
    pub account_name: String,
    pub account_type: String,
    pub total_debit: Decimal,
    pub total_credit: Decimal,
    pub balance: Decimal,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn double_entry_balance_validation() {
        let d100 = Decimal::from_str("100").unwrap();
        let d60 = Decimal::from_str("60").unwrap();
        let d40 = Decimal::from_str("40").unwrap();
        let d0 = Decimal::ZERO;

        assert_eq!(assert_journal_balanced(&[(d100, d0), (d0, d100)]).unwrap(), d100);
        assert_eq!(assert_journal_balanced(&[(d60, d0), (d40, d0), (d0, d100)]).unwrap(), d100);

        assert!(assert_journal_balanced(&[(d100, d0)]).is_err()); // < 2 lines
        assert!(assert_journal_balanced(&[(d100, d0), (d0, d60)]).is_err()); // unbalanced
        assert!(assert_journal_balanced(&[(d100, d100), (d0, d0)]).is_err()); // both sides on 1 line
        assert!(assert_journal_balanced(&[(d0, d0), (d0, d0)]).is_err()); // zero total
    }
}
