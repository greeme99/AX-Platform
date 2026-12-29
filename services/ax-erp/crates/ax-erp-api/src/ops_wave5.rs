// Ops Wave 5: Multi-Filter Audit Log Search & Missing/Zero Standard Cost Detection

use axum::{
    extract::{Query, State},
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
        .route("/system/audit-logs/search", get(search_audit_logs))
        .route("/finance/missing-std-costs", get(list_missing_std_costs))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuditSearchQuery {
    company_code: Option<String>,
    table_name: Option<String>,
    action: Option<String>,
    actor_sub: Option<String>,
    from: Option<String>,
    to: Option<String>,
    limit: Option<i64>,
}

async fn search_audit_logs(
    State(state): State<AppState>,
    Query(q): Query<AuditSearchQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let tbl = q
        .table_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let act = q
        .action
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let actor = q
        .actor_sub
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let from = q
        .from
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let to = q.to.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let limit = q.limit.unwrap_or(50).clamp(1, 200);

    let rows: Vec<(
        Uuid,
        String,
        String,
        String,
        String,
        String,
        Option<String>,
        DateTime<Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT id, company_code, plant_code, table_name, pk_value, action, actor_sub, created_at
        FROM erp.audit_logs
        WHERE ($1::text IS NULL OR company_code = $1)
          AND ($2::text IS NULL OR table_name ILIKE '%' || $2 || '%')
          AND ($3::text IS NULL OR action ILIKE '%' || $3 || '%')
          AND ($4::text IS NULL OR actor_sub ILIKE '%' || $4 || '%')
          AND ($5::text IS NULL OR created_at >= ($5 || 'T00:00:00Z')::timestamptz)
          AND ($6::text IS NULL OR created_at <= ($6 || 'T23:59:59Z')::timestamptz)
        ORDER BY created_at DESC
        LIMIT $7
        "#,
    )
    .bind(cc)
    .bind(tbl)
    .bind(act)
    .bind(actor)
    .bind(from)
    .bind(to)
    .bind(limit)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0,
            "companyCode": r.1,
            "plantCode": r.2,
            "tableName": r.3,
            "pkValue": r.4,
            "action": r.5,
            "actorSub": r.6,
            "createdAt": r.7,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MissingStdCostQuery {
    company_code: Option<String>,
    period_key: Option<String>,
}

async fn list_missing_std_costs(
    State(state): State<AppState>,
    Query(q): Query<MissingStdCostQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");
    let pk = q
        .period_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("2026-12");

    let rows: Vec<(Uuid, String, String, String, String, Option<Decimal>)> = sqlx::query_as(
        r#"
        SELECT i.id, i.item_code, i.item_name, i.item_type, i.status, cs.total_std_cost
        FROM mdm.items i
        LEFT JOIN erp.cost_std cs
          ON cs.item_id = i.id
         AND cs.company_code = $1
         AND cs.period_key = $2
        WHERE i.deleted_at IS NULL
          AND (i.company_code = $1 OR $1 = 'AX')
          AND (cs.id IS NULL OR cs.total_std_cost <= 0)
        ORDER BY i.item_code
        LIMIT 200
        "#,
    )
    .bind(cc)
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "itemId": r.0,
                "itemCode": r.1,
                "itemName": r.2,
                "itemType": r.3,
                "status": r.4,
                "totalStdCost": r.5,
                "issueType": if r.5.is_none() { "MISSING" } else { "ZERO_COST" },
            })
        })
        .collect();

    Ok(Json(json!({
        "companyCode": cc,
        "periodKey": pk,
        "missingCount": items.len(),
        "items": items,
    })))
}
