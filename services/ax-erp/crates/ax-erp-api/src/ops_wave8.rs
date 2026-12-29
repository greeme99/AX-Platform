// Ops Wave 8: Audit Log JSON Diff Detail & Cross-Company KPI Snapshot Comparison

use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::AppError;
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/audit-logs/:id", get(get_audit_log_detail))
        .route("/finance/kpi-snapshots/compare", get(compare_kpi_snapshots))
}

async fn get_audit_log_detail(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, AppError> {
    let row: Option<(
        Uuid,
        String,
        String,
        String,
        String,
        String,
        Option<Value>,
        Option<Value>,
        Option<String>,
        DateTime<Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT id, company_code, plant_code, table_name, pk_value, action,
               before_json, after_json, actor_sub, created_at
        FROM erp.audit_logs
        WHERE id = $1
        "#,
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;

    let Some(r) = row else {
        return Err(AppError::not_found("감사로그를 찾을 수 없습니다"));
    };

    Ok(Json(json!({
        "id": r.0,
        "companyCode": r.1,
        "plantCode": r.2,
        "tableName": r.3,
        "pkValue": r.4,
        "action": r.5,
        "beforeJson": r.6,
        "afterJson": r.7,
        "actorSub": r.8,
        "createdAt": r.9,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompareQuery {
    period_key: Option<String>,
}

async fn compare_kpi_snapshots(
    State(state): State<AppState>,
    Query(q): Query<CompareQuery>,
) -> Result<Json<Value>, AppError> {
    let pk = q
        .period_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("2026-12");

    let rows: Vec<(String, Decimal, Decimal, Decimal, Decimal, i32, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT company_code, open_ar_amount, open_ap_amount, inventory_qty,
               total_cost, outbox_dlq_count, captured_at
        FROM erp.monthly_kpi_snapshots
        WHERE period_key = $1
        ORDER BY company_code
        "#,
    )
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "companyCode": r.0,
                "openArAmount": r.1,
                "openApAmount": r.2,
                "inventoryQty": r.3,
                "totalCost": r.4,
                "outboxDlqCount": r.5,
                "capturedAt": r.6,
            })
        })
        .collect();

    Ok(Json(json!({
        "periodKey": pk,
        "companyCount": items.len(),
        "items": items,
    })))
}
