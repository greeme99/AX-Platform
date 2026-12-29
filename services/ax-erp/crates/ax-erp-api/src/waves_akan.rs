// Wave AK (SAP S/4HANA): Sensitive Master Change Request Approval Queue
// Wave AL (Younglimwon K-System Ace): Equipment Depreciation Allocation & Utilization Report
// Wave AN (Bizentro UniERP): Multi-entity Tax Code Mapping Master (KR_VAT_10 first)

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/change-requests", get(list_change_requests).post(create_change_request))
        .route("/system/change-requests/:id/decide", post(decide_change_request))
        .route("/costing/equipment-allocate", post(equipment_allocate))
        .route("/finance/tax-codes", get(list_tax_codes).post(upsert_tax_code))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

// ---------- Wave AK: Change Requests ----------

async fn list_change_requests(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, String, String, Option<String>, String, String, Option<String>, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, request_no, entity_type, entity_key, field_name,
               old_value, new_value, status, requested_by, decided_by, created_at
        FROM erp.master_change_requests
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY created_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "requestNo": r.2, "entityType": r.3,
            "entityKey": r.4, "fieldName": r.5, "oldValue": r.6, "newValue": r.7,
            "status": r.8, "requestedBy": r.9, "decidedBy": r.10, "createdAt": r.11,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateChangeRequestDto {
    company_code: Option<String>,
    entity_type: String,
    entity_key: String,
    field_name: String,
    old_value: Option<String>,
    new_value: String,
}

async fn create_change_request(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateChangeRequestDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let id = Uuid::now_v7();
    let hex = id.simple().to_string();
    let req_no = format!("MCR-{}-{}", Utc::now().format("%Y%m%d"), hex[24..].to_ascii_uppercase());
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.clone()).unwrap_or_else(|| "system".to_string());

    sqlx::query(
        r#"
        INSERT INTO erp.master_change_requests
            (id, company_code, request_no, entity_type, entity_key, field_name, old_value, new_value, requested_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(&req_no)
    .bind(dto.entity_type.trim())
    .bind(dto.entity_key.trim())
    .bind(dto.field_name.trim())
    .bind(&dto.old_value)
    .bind(dto.new_value.trim())
    .bind(&actor_sub)
    .execute(&state.pool)
    .await?;

    write_audit_log(
        &state.pool, &cc, "P01", "master_change_requests", &req_no, "PENDING",
        dto.old_value.as_ref().map(|v| json!({"value": v})),
        Some(json!({"entityType": dto.entity_type, "fieldName": dto.field_name, "newValue": dto.new_value})),
        Some(&actor_sub),
    ).await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "requestNo": req_no,
            "companyCode": cc,
            "status": "PENDING",
            "requestedBy": actor_sub,
        })),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DecideDto {
    decision: String,
}

async fn decide_change_request(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<DecideDto>,
) -> Result<Json<Value>, AppError> {
    let dec = dto.decision.trim().to_ascii_uppercase();
    if dec != "APPROVED" && dec != "REJECTED" {
        return Err(AppError::bad_request("decision은 APPROVED 또는 REJECTED여야 합니다"));
    }
    let existing: Option<(String, String, String)> = sqlx::query_as(
        "SELECT company_code, request_no, status FROM erp.master_change_requests WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((cc, req_no, status)) = existing else {
        return Err(AppError::not_found("변경 요청을 찾을 수 없습니다"));
    };
    if status != "PENDING" {
        return Err(AppError::conflict("Already decided", "이미 처리된 변경 요청입니다"));
    }
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.clone()).unwrap_or_else(|| "system".to_string());
    sqlx::query(
        "UPDATE erp.master_change_requests SET status = $2, decided_by = $3, decided_at = NOW() WHERE id = $1",
    )
    .bind(id)
    .bind(&dec)
    .bind(&actor_sub)
    .execute(&state.pool)
    .await?;

    write_audit_log(
        &state.pool, &cc, "P01", "master_change_requests", &req_no, &dec, None, None, Some(&actor_sub),
    ).await;

    Ok(Json(json!({
        "id": id,
        "requestNo": req_no,
        "status": dec,
        "decidedBy": actor_sub,
    })))
}

// ---------- Wave AL: Equipment Depreciation Allocation ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WorkcenterInput {
    workcenter: String,
    run_hours: Decimal,
    capacity_hours: Decimal,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EquipAllocDto {
    total_depreciation: Decimal,
    workcenters: Vec<WorkcenterInput>,
}

async fn equipment_allocate(Json(dto): Json<EquipAllocDto>) -> Result<Json<Value>, AppError> {
    if dto.total_depreciation < Decimal::ZERO || dto.workcenters.is_empty() {
        return Err(AppError::bad_request("총 상각비 및 작업장 목록이 올바르지 않습니다"));
    }
    let total_hours: Decimal = dto.workcenters.iter().map(|w| w.run_hours).sum();
    if total_hours <= Decimal::ZERO {
        return Err(AppError::bad_request("총 가동시간은 0보다 커야 합니다"));
    }

    let mut allocated_sum = Decimal::ZERO;
    let mut check_sum = Decimal::ZERO;
    let last_idx = dto.workcenters.len() - 1;
    let mut results = Vec::new();
    for (idx, wc) in dto.workcenters.iter().enumerate() {
        let share = if idx == last_idx {
            (dto.total_depreciation - allocated_sum).round_dp(2)
        } else {
            let v = (dto.total_depreciation * wc.run_hours / total_hours).round_dp(2);
            allocated_sum += v;
            v
        };
        check_sum += share;
        let util_pct = if wc.capacity_hours > Decimal::ZERO {
            ((wc.run_hours / wc.capacity_hours) * Decimal::from(100)).round_dp(2)
        } else {
            Decimal::ZERO
        };
        results.push(json!({
            "workcenter": wc.workcenter,
            "runHours": wc.run_hours,
            "capacityHours": wc.capacity_hours,
            "utilizationPct": util_pct,
            "allocatedDepreciation": share,
        }));
    }

    Ok(Json(json!({
        "totalDepreciation": dto.total_depreciation.round_dp(2),
        "totalRunHours": total_hours,
        "allocatedTotal": check_sum.round_dp(2),
        "balanced": check_sum.round_dp(2) == dto.total_depreciation.round_dp(2),
        "workcenters": results,
    })))
}

// ---------- Wave AN: Tax Code Mappings ----------

async fn list_tax_codes(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, Decimal, String, bool)> = sqlx::query_as(
        r#"
        SELECT id, company_code, tax_code, country_code, rate_pct, description, is_active
        FROM erp.tax_code_mappings
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY country_code ASC, tax_code ASC
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "taxCode": r.2, "countryCode": r.3,
            "ratePct": r.4, "description": r.5, "isActive": r.6,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertTaxCodeDto {
    company_code: Option<String>,
    tax_code: String,
    country_code: Option<String>,
    rate_pct: Decimal,
    description: String,
}

async fn upsert_tax_code(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<UpsertTaxCodeDto>,
) -> Result<Json<Value>, AppError> {
    if dto.rate_pct < Decimal::ZERO {
        return Err(AppError::bad_request("세율은 0 이상이어야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let country = dto.country_code.unwrap_or_else(|| "KR".to_string()).trim().to_ascii_uppercase();
    let code = dto.tax_code.trim().to_ascii_uppercase();

    sqlx::query(
        r#"
        INSERT INTO erp.tax_code_mappings (id, company_code, tax_code, country_code, rate_pct, description, updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,NOW())
        ON CONFLICT (company_code, tax_code) DO UPDATE SET
            country_code = EXCLUDED.country_code,
            rate_pct = EXCLUDED.rate_pct,
            description = EXCLUDED.description,
            updated_at = NOW()
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(&cc)
    .bind(&code)
    .bind(&country)
    .bind(dto.rate_pct)
    .bind(dto.description.trim())
    .execute(&state.pool)
    .await?;

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "tax_code_mappings", &code, "UPSERT", None,
        Some(json!({"countryCode": country, "ratePct": dto.rate_pct})),
        actor_sub,
    ).await;

    Ok(Json(json!({
        "companyCode": cc,
        "taxCode": code,
        "countryCode": country,
        "ratePct": dto.rate_pct,
        "description": dto.description.trim(),
    })))
}
