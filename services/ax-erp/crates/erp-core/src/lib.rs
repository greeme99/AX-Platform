pub mod auth;

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{postgres::PgPoolOptions, PgPool, Postgres, Transaction};
use uuid::Uuid;

pub const ERP_EVENT_SOURCE: &str = "urn:ax:erp";

pub mod event_types {
    pub const SALES_ORDER_CONFIRMED: &str = "com.ax.erp.sales-order.confirmed.v1";
    pub const SALES_ORDER_CANCELLED: &str = "com.ax.erp.sales-order.cancelled.v1";
    pub const SHIPMENT_INSTRUCTION_ISSUED: &str = "com.ax.erp.shipment-instruction.issued.v1";
    pub const SHIPMENT_INSTRUCTION_ISSUED_LEGACY: &str = "erp.shipment-instruction.issued";
    pub const SHIPMENT_LOT_RESERVATION_CREATED: &str = "com.ax.erp.shipment-lot-reservation.created.v1";
    pub const INVOICE_ISSUED: &str = "com.ax.erp.invoice.issued.v1";
    pub const PURCHASE_ORDER_APPROVED: &str = "com.ax.erp.purchase-order.approved.v1";
    pub const GOODS_RECEIPT_POSTED: &str = "com.ax.erp.goods-receipt.posted.v1";
    pub const PRODUCTION_ORDER_RELEASED: &str = "com.ax.erp.production-order.released.v1";
    pub const PRODUCTION_ORDER_COMPLETED: &str = "com.ax.erp.production-order.completed.v1";
    pub const MES_COMPLETION_RECEIVED: &str = "com.ax.erp.mes-completion.received.v1";
    pub const QUALITY_INSPECTION_RECORDED: &str = "com.ax.erp.quality-inspection.recorded.v1";
    pub const JOURNAL_ENTRY_POSTED: &str = "com.ax.erp.journal-entry.posted.v1";
    pub const AR_COLLECTED: &str = "com.ax.erp.ar.collected.v1";
    pub const AP_PAID: &str = "com.ax.erp.ap.paid.v1";
    pub const CUSTOMER_UPDATED: &str = "com.ax.erp.customer.updated.v1";
    pub const CRM_HANDOFF_COMPLETED: &str = "com.ax.erp.crm-handoff.completed.v1";
}

#[derive(Debug, Clone)]
pub struct AppConfig {
    pub database_url: String,
    pub port: u16,
    pub internal_event_secret: Option<String>,
    pub wms_goods_issue_relay_url: Option<String>,
    pub event_archive_url: Option<String>,
    pub eis_invoice_issued_url: Option<String>,
    pub crm_customer_updated_url: Option<String>,
    pub outbox_poll_ms: u64,
    pub outbox_max_attempts: i32,
    pub outbox_backoff_base_ms: u64,
    pub outbox_backoff_cap_ms: u64,
    pub auth_required: bool,
    pub keycloak_issuer: String,
    pub keycloak_jwks_url: Option<String>,
    pub keycloak_audience: Option<String>,
    pub copilot_mode: String,
    pub gemini_api_key: Option<String>,
    pub gemini_model: String,
}

impl AppConfig {
    pub fn from_env() -> Result<Self, String> {
        let database_url = std::env::var("DATABASE_URL")
            .unwrap_or_else(|_| "postgresql://greeme:CHANGE_ME@127.0.0.1:15432/axedp".to_string());
        let port = std::env::var("PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(4020);
        let internal_event_secret = std::env::var("INTERNAL_EVENT_SECRET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let wms_goods_issue_relay_url = std::env::var("WMS_SHIPMENT_INSTRUCTION_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let event_archive_url = std::env::var("EVENT_ARCHIVE_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let eis_invoice_issued_url = std::env::var("EIS_INVOICE_ISSUED_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let crm_customer_updated_url = std::env::var("CRM_CUSTOMER_UPDATED_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let outbox_poll_ms = std::env::var("OUTBOX_POLL_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(2000);
        let outbox_max_attempts = std::env::var("OUTBOX_MAX_ATTEMPTS")
            .ok()
            .and_then(|v| v.parse::<i32>().ok())
            .unwrap_or(0);
        let outbox_backoff_base_ms = std::env::var("OUTBOX_BACKOFF_BASE_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(1000)
            .max(100);
        let outbox_backoff_cap_ms = std::env::var("OUTBOX_BACKOFF_CAP_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .unwrap_or(60_000)
            .max(1000);
        let auth_required = std::env::var("AUTH_REQUIRED")
            .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "false" | "0" | "no"))
            .unwrap_or(true);
        let keycloak_issuer = std::env::var("KEYCLOAK_ISSUER")
            .unwrap_or_else(|_| "http://localhost:8081/realms/ax-enterprise".to_string());
        let keycloak_jwks_url = std::env::var("KEYCLOAK_JWKS_URL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let keycloak_audience = std::env::var("KEYCLOAK_AUDIENCE")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let copilot_mode = std::env::var("COPILOT_MODE")
            .ok()
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "rule-based-v1".to_string());
        let gemini_api_key = std::env::var("GEMINI_API_KEY")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let gemini_model = std::env::var("GEMINI_MODEL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "gemini-2.5-flash".to_string());
        Ok(Self {
            database_url,
            port,
            internal_event_secret,
            wms_goods_issue_relay_url,
            event_archive_url,
            eis_invoice_issued_url,
            crm_customer_updated_url,
            outbox_poll_ms,
            outbox_max_attempts,
            outbox_backoff_base_ms,
            outbox_backoff_cap_ms,
            auth_required,
            keycloak_issuer,
            keycloak_jwks_url,
            keycloak_audience,
            copilot_mode,
            gemini_api_key,
            gemini_model,
        })
    }

    pub fn auth_config(&self) -> auth::AuthConfig {
        auth::AuthConfig::from_issuer(
            self.keycloak_issuer.clone(),
            self.keycloak_jwks_url.clone(),
            self.keycloak_audience.clone(),
        )
    }
}

pub async fn init_db_pool(database_url: &str) -> Result<PgPool, sqlx::Error> {
    PgPoolOptions::new()
        .max_connections(10)
        .connect(database_url)
        .await
}

/// RFC 7807 Problem Details compatible API error.
#[derive(Debug, Serialize)]
pub struct ProblemDetail {
    pub status: u16,
    pub title: String,
    pub detail: String,
}

#[derive(Debug)]
pub struct AppError {
    pub status: StatusCode,
    pub title: String,
    pub detail: String,
}

impl AppError {
    pub fn not_found(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::NOT_FOUND,
            title: "Not Found".to_string(),
            detail: detail.into(),
        }
    }

    pub fn conflict(title: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::CONFLICT,
            title: title.into(),
            detail: detail.into(),
        }
    }

    pub fn bad_request(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            title: "Bad Request".to_string(),
            detail: detail.into(),
        }
    }

    pub fn unauthorized(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::UNAUTHORIZED,
            title: "Unauthorized".to_string(),
            detail: detail.into(),
        }
    }

    pub fn internal(detail: impl Into<String>) -> Self {
        Self {
            status: StatusCode::INTERNAL_SERVER_ERROR,
            title: "Internal Server Error".to_string(),
            detail: detail.into(),
        }
    }
}

impl From<sqlx::Error> for AppError {
    fn from(err: sqlx::Error) -> Self {
        tracing::error!(error = %err, "database error");
        if let sqlx::Error::Database(db_err) = &err {
            if db_err.code().as_deref() == Some("23505") {
                return Self::conflict("Unique constraint violation", db_err.message().to_string());
            }
        }
        Self::internal("데이터베이스 처리 중 오류가 발생했습니다")
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let body = ProblemDetail {
            status: self.status.as_u16(),
            title: self.title,
            detail: self.detail,
        };
        (self.status, Json(body)).into_response()
    }
}

/// Standard AX-Platform CloudEvents-style event envelope.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DomainEventEnvelope<T> {
    pub id: Uuid,
    #[serde(rename = "type")]
    pub event_type: String,
    pub source: String,
    pub time: DateTime<Utc>,
    pub data: T,
}

impl<T> DomainEventEnvelope<T> {
    pub fn new(event_type: impl Into<String>, data: T) -> Self {
        Self {
            id: Uuid::now_v7(),
            event_type: event_type.into(),
            source: ERP_EVENT_SOURCE.to_string(),
            time: Utc::now(),
            data,
        }
    }
}

/// Atomically increments erp.code_rules and formats the sequence number.
pub async fn next_code(pool: &PgPool, entity: &str) -> Result<String, AppError> {
    let row: (String, i64) = sqlx::query_as(
        r#"
        UPDATE erp.code_rules
        SET last_seq = last_seq + 1
        WHERE entity = $1
        RETURNING pattern, last_seq
        "#,
    )
    .bind(entity)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| AppError::internal(format!("채번 규칙을 찾을 수 없습니다: {entity}")))?;

    Ok(format_code(&row.0, row.1))
}

pub fn format_code(pattern: &str, seq: i64) -> String {
    if let Some(start) = pattern.find("{SEQ:") {
        if let Some(end_rel) = pattern[start..].find('}') {
            let end = start + end_rel;
            let spec = &pattern[start + 5..end];
            if let Ok(width) = spec.parse::<usize>() {
                let formatted = format!("{seq:0width$}");
                return format!("{}{formatted}{}", &pattern[..start], &pattern[end + 1..]);
            }
        }
    }
    if pattern.contains("{SEQ}") {
        pattern.replace("{SEQ}", &seq.to_string())
    } else {
        format!("{pattern}{seq:06}")
    }
}

/// Checks and records event_id in erp.inbox_events inside the caller's transaction.
/// Returns Ok(true) if newly recorded, Ok(false) if duplicate (already processed).
pub async fn claim_inbox_event(
    tx: &mut Transaction<'_, Postgres>,
    event_id: Uuid,
    event_type: &str,
) -> Result<bool, AppError> {
    let inserted = sqlx::query(
        r#"
        INSERT INTO erp.inbox_events (event_id, type)
        VALUES ($1, $2)
        ON CONFLICT (event_id) DO NOTHING
        "#,
    )
    .bind(event_id)
    .bind(event_type)
    .execute(&mut **tx)
    .await?;

    Ok(inserted.rows_affected() > 0)
}

/// Enqueues a domain event into erp.outbox inside the caller's transaction.
pub async fn enqueue_outbox<T: Serialize>(
    tx: &mut Transaction<'_, Postgres>,
    event_type: &str,
    payload: &T,
) -> Result<Uuid, AppError> {
    let id = Uuid::now_v7();
    let now = Utc::now();
    let json_payload: Value = serde_json::to_value(payload)
        .map_err(|e| AppError::internal(format!("이벤트 직렬화 실패: {e}")))?;

    sqlx::query(
        r#"
        INSERT INTO erp.outbox (id, type, source, time, payload)
        VALUES ($1, $2, $3, $4, $5)
        "#,
    )
    .bind(id)
    .bind(event_type)
    .bind(if event_type.starts_with("com.ax.erp.") { "/domains/erp" } else { ERP_EVENT_SOURCE })
    .bind(now)
    .bind(json_payload)
    .execute(&mut **tx)
    .await?;

    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_code_rule_with_zero_padding() {
        assert_eq!(format_code("SO-{SEQ:06}", 42), "SO-000042");
        assert_eq!(format_code("SO-{SEQ:8}", 42), "SO-00000042");
        assert_eq!(format_code("INV-{SEQ:08}", 7), "INV-00000007");
        assert_eq!(format_code("PROD-{SEQ:4}-KR", 9), "PROD-0009-KR");
        assert_eq!(format_code("INV-{SEQ}", 7), "INV-7");
        assert_eq!(format_code("DOC-", 12), "DOC-000012");
        assert_eq!(format_code("BAD-{SEQ:abc}", 5), "BAD-{SEQ:abc}000005");
    }
}
