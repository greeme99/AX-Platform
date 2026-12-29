// Ops Wave 3: Period Reopen Approval Requests, Production Scrap Alert Rules & Ops Summary Card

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
        .route(
            "/finance/period-reopen-requests",
            get(list_reopen_requests).post(create_reopen_request),
        )
        .route(
            "/finance/period-reopen-requests/:id/decide",
            post(decide_reopen_request),
        )
        .route("/production/scrap-alerts", get(list_scrap_alerts))
        .route("/production/scrap-alerts/rule", post(upsert_scrap_rule))
        .route("/system/ops-summary", get(get_ops_summary))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
    plant_code: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateReopenInput {
    company_code: String,
    period_key: String,
    reason: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DecideReopenInput {
    decision: String,
    decision_note: Option<String>,
}

async fn list_reopen_requests(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let rows: Vec<(
        Uuid,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        DateTime<Utc>,
        Option<DateTime<Utc>>,
    )> = sqlx::query_as(
        r#"
        SELECT id, company_code, period_key, reason, status,
               requested_by, decided_by, decision_note, requested_at, decided_at
        FROM erp.period_reopen_requests
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY requested_at DESC
        LIMIT 50
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0,
            "companyCode": r.1,
            "periodKey": r.2,
            "reason": r.3,
            "status": r.4,
            "requestedBy": r.5,
            "decidedBy": r.6,
            "decisionNote": r.7,
            "requestedAt": r.8,
            "decidedAt": r.9,
        }))
        .collect::<Vec<_>>())))
}

async fn create_reopen_request(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<CreateReopenInput>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let company_code = input.company_code.trim();
    let period_key = input.period_key.trim();
    let reason = input.reason.trim();
    if company_code.is_empty() || period_key.is_empty() || reason.is_empty() {
        return Err(AppError::bad_request("법인코드, 기간, 사유는 필수입니다"));
    }

    let closed_exists: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM erp.fiscal_period_closes WHERE company_code = $1 AND period_key = $2",
    )
    .bind(company_code)
    .bind(period_key)
    .fetch_optional(&state.pool)
    .await?;
    if closed_exists.is_none() {
        return Err(AppError::bad_request(
            "해당 기간은 마감 상태가 아니므로 재오픈을 요청할 수 없습니다",
        ));
    }

    let dup_pending: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM erp.period_reopen_requests WHERE company_code = $1 AND period_key = $2 AND status = 'PENDING' LIMIT 1",
    )
    .bind(company_code)
    .bind(period_key)
    .fetch_optional(&state.pool)
    .await?;
    if dup_pending.is_some() {
        return Err(AppError::conflict(
            "Conflict",
            "동일 기간에 이미 대기 중인 재오픈 요청이 있습니다",
        ));
    }

    let id = Uuid::now_v7();
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    let (requested_at,): (DateTime<Utc>,) = sqlx::query_as(
        r#"
        INSERT INTO erp.period_reopen_requests (id, company_code, period_key, reason, status, requested_by)
        VALUES ($1, $2, $3, $4, 'PENDING', $5)
        RETURNING requested_at
        "#,
    )
    .bind(id)
    .bind(company_code)
    .bind(period_key)
    .bind(reason)
    .bind(actor_sub)
    .fetch_one(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        company_code,
        "P01",
        "period_reopen_requests",
        &id.to_string(),
        "PERIOD_REOPEN_REQUESTED",
        None,
        Some(json!({ "periodKey": period_key, "reason": reason })),
        actor_sub,
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "companyCode": company_code,
            "periodKey": period_key,
            "reason": reason,
            "status": "PENDING",
            "requestedBy": actor_sub,
            "requestedAt": requested_at,
        })),
    ))
}

async fn decide_reopen_request(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<DecideReopenInput>,
) -> Result<Json<Value>, AppError> {
    let decision = input.decision.trim().to_ascii_uppercase();
    if decision != "APPROVED" && decision != "REJECTED" {
        return Err(AppError::bad_request(
            "decision은 APPROVED 또는 REJECTED 여야 합니다",
        ));
    }
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());

    let row: Option<(String, String, String)> = sqlx::query_as(
        "SELECT company_code, period_key, status FROM erp.period_reopen_requests WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((company_code, period_key, cur_status)) = row else {
        return Err(AppError::not_found("재오픈 요청을 찾을 수 없습니다"));
    };
    if cur_status != "PENDING" {
        return Err(AppError::conflict(
            "Conflict",
            "이미 처리된 재오픈 요청입니다",
        ));
    }

    let (decided_at,): (DateTime<Utc>,) = sqlx::query_as(
        r#"
        UPDATE erp.period_reopen_requests
        SET status = $1, decided_by = $2, decision_note = $3, decided_at = now()
        WHERE id = $4
        RETURNING decided_at
        "#,
    )
    .bind(&decision)
    .bind(actor_sub)
    .bind(input.decision_note.as_deref().map(str::trim))
    .bind(id)
    .fetch_one(&state.pool)
    .await?;

    let mut reopened = false;
    if decision == "APPROVED" {
        let del = sqlx::query(
            "DELETE FROM erp.fiscal_period_closes WHERE company_code = $1 AND period_key = $2",
        )
        .bind(&company_code)
        .bind(&period_key)
        .execute(&state.pool)
        .await?;
        reopened = del.rows_affected() > 0;
    }

    write_audit_log(
        &state.pool,
        &company_code,
        "P01",
        "period_reopen_requests",
        &id.to_string(),
        if decision == "APPROVED" {
            "PERIOD_REOPEN_APPROVED"
        } else {
            "PERIOD_REOPEN_REJECTED"
        },
        None,
        Some(json!({ "periodKey": period_key, "reopened": reopened, "note": input.decision_note })),
        actor_sub,
    )
    .await;

    Ok(Json(json!({
        "id": id,
        "companyCode": company_code,
        "periodKey": period_key,
        "status": decision,
        "reopened": reopened,
        "decidedBy": actor_sub,
        "decidedAt": decided_at,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertScrapRuleInput {
    company_code: String,
    plant_code: String,
    max_scrap_rate_pct: Decimal,
}

async fn upsert_scrap_rule(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<UpsertScrapRuleInput>,
) -> Result<Json<Value>, AppError> {
    let cc = input.company_code.trim();
    let pc = input.plant_code.trim();
    if cc.is_empty() || pc.is_empty() {
        return Err(AppError::bad_request("법인코드와 공장코드는 필수입니다"));
    }
    if input.max_scrap_rate_pct < Decimal::ZERO || input.max_scrap_rate_pct > Decimal::from(100) {
        return Err(AppError::bad_request(
            "임계치(maxScrapRatePct)는 0~100 사이여야 합니다",
        ));
    }

    let id = Uuid::now_v7();
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    let (saved_id, updated_at): (Uuid, DateTime<Utc>) = sqlx::query_as(
        r#"
        INSERT INTO erp.scrap_alert_rules (id, company_code, plant_code, max_scrap_rate_pct, updated_by, updated_at)
        VALUES ($1, $2, $3, $4, $5, now())
        ON CONFLICT (company_code, plant_code)
        DO UPDATE SET max_scrap_rate_pct = EXCLUDED.max_scrap_rate_pct,
                      updated_by = EXCLUDED.updated_by,
                      updated_at = now()
        RETURNING id, updated_at
        "#,
    )
    .bind(id)
    .bind(cc)
    .bind(pc)
    .bind(input.max_scrap_rate_pct)
    .bind(actor_sub)
    .fetch_one(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        cc,
        pc,
        "scrap_alert_rules",
        &saved_id.to_string(),
        "SCRAP_RULE_UPSERT",
        None,
        Some(json!({ "maxScrapRatePct": input.max_scrap_rate_pct })),
        actor_sub,
    )
    .await;

    Ok(Json(json!({
        "id": saved_id,
        "companyCode": cc,
        "plantCode": pc,
        "maxScrapRatePct": input.max_scrap_rate_pct,
        "updatedBy": actor_sub,
        "updatedAt": updated_at,
    })))
}

async fn list_scrap_alerts(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");
    let pc = q
        .plant_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("P01");

    let rule: Option<(Decimal,)> = sqlx::query_as(
        "SELECT max_scrap_rate_pct FROM erp.scrap_alert_rules WHERE company_code = $1 AND plant_code = $2",
    )
    .bind(cc)
    .bind(pc)
    .fetch_optional(&state.pool)
    .await?;
    let max_scrap_rate_pct = rule.map(|r| r.0).unwrap_or(Decimal::from(5));

    let rows: Vec<(
        Uuid,
        String,
        String,
        Decimal,
        Decimal,
        Decimal,
        String,
        Option<String>,
    )> = sqlx::query_as(
        r#"
        SELECT po.id, po.order_no, po.status, po.completed_qty, po.scrap_qty,
               ROUND((po.scrap_qty / NULLIF(po.completed_qty + po.scrap_qty, 0)) * 100, 2) AS scrap_rate_pct,
               po.plant_code, n.cause_note
        FROM erp.production_orders po
        LEFT JOIN erp.scrap_alert_notes n ON n.production_order_id = po.id
        WHERE po.company_code = $1
          AND po.plant_code = $2
          AND (po.completed_qty + po.scrap_qty) > 0
          AND (po.scrap_qty / NULLIF(po.completed_qty + po.scrap_qty, 0)) * 100 >= $3
        ORDER BY scrap_rate_pct DESC, po.created_at DESC
        LIMIT 50
        "#,
    )
    .bind(cc)
    .bind(pc)
    .bind(max_scrap_rate_pct)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.0,
                "orderNo": r.1,
                "status": r.2,
                "completedQty": r.3,
                "scrapQty": r.4,
                "scrapRatePct": r.5,
                "plantCode": r.6,
                "causeNote": r.7,
            })
        })
        .collect();

    Ok(Json(json!({
        "companyCode": cc,
        "plantCode": pc,
        "maxScrapRatePct": max_scrap_rate_pct,
        "alertCount": items.len(),
        "items": items,
    })))
}

async fn get_ops_summary(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX");

    let (outbox_pending,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.outbox WHERE published_at IS NULL AND archived_at IS NULL",
    )
    .fetch_one(&state.pool)
    .await?;

    let (outbox_dlq,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.outbox WHERE archived_at IS NOT NULL")
            .fetch_one(&state.pool)
            .await?;

    let (pending_reopen,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.period_reopen_requests WHERE company_code = $1 AND status = 'PENDING'",
    )
    .bind(cc)
    .fetch_one(&state.pool)
    .await?;

    let last_check: Option<(String, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT overall_status, checked_at
        FROM erp.integrity_check_runs
        WHERE company_code = $1
        ORDER BY checked_at DESC
        LIMIT 1
        "#,
    )
    .bind(cc)
    .fetch_optional(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "outboxPending": outbox_pending,
        "outboxDlq": outbox_dlq,
        "pendingReopen": pending_reopen,
        "lastCheckStatus": last_check.as_ref().map(|x| x.0.as_str()).unwrap_or("NONE"),
        "lastCheckedAt": last_check.as_ref().map(|x| x.1),
    })))
}
