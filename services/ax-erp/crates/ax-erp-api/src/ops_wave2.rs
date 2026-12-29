// Ops Wave 2: Daily Integrity Check Runs, Cost Anomaly Detection & Multi-Company Health

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    routing::get,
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
            "/system/integrity-checks",
            get(list_integrity_checks).post(run_integrity_check),
        )
        .route("/finance/cost-anomalies", get(list_cost_anomalies))
        .route("/system/company-health", get(get_company_health))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IntegrityQuery {
    company_code: Option<String>,
    limit: Option<i64>,
    only_unresolved: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IntegrityRunInput {
    company_code: Option<String>,
    plant_code: Option<String>,
}

async fn list_integrity_checks(
    State(state): State<AppState>,
    Query(q): Query<IntegrityQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let limit = q.limit.unwrap_or(15).clamp(1, 50);
    let only_unresolved = q.only_unresolved.unwrap_or(false);

    let rows: Vec<(
        Uuid,
        String,
        String,
        String,
        i32,
        i32,
        i32,
        i32,
        i32,
        Value,
        Option<String>,
        DateTime<Utc>,
        Option<DateTime<Utc>>,
        Option<String>,
        Option<String>,
    )> = sqlx::query_as(
        r#"
        SELECT id, company_code, plant_code, overall_status,
               negative_inventory_count, unbalanced_journal_count,
               stale_reservation_count, outbox_pending_count, outbox_dlq_count,
               findings, checked_by, checked_at,
               resolved_at, resolved_by, resolution_note
        FROM erp.integrity_check_runs
        WHERE ($1::text IS NULL OR company_code = $1)
          AND ($3::bool = false OR (overall_status IN ('WARN', 'ERROR') AND resolved_at IS NULL))
        ORDER BY checked_at DESC
        LIMIT $2
        "#,
    )
    .bind(cc)
    .bind(limit)
    .bind(only_unresolved)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0,
            "companyCode": r.1,
            "plantCode": r.2,
            "overallStatus": r.3,
            "negativeInventoryCount": r.4,
            "unbalancedJournalCount": r.5,
            "staleReservationCount": r.6,
            "outboxPendingCount": r.7,
            "outboxDlqCount": r.8,
            "findings": r.9,
            "checkedBy": r.10,
            "checkedAt": r.11,
            "resolvedAt": r.12,
            "resolvedBy": r.13,
            "resolutionNote": r.14,
        }))
        .collect::<Vec<_>>())))
}

async fn run_integrity_check(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(input): Json<IntegrityRunInput>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let company_code = input
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("AX")
        .to_string();
    let plant_code = input
        .plant_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("P01")
        .to_string();

    let (neg_inv,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*) FROM (
            SELECT warehouse_code, item_id
            FROM erp.inventory_tx
            GROUP BY warehouse_code, item_id
            HAVING SUM(qty_delta) < 0
        ) t
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let (unbal_je,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*) FROM (
            SELECT je.id
            FROM erp.journal_entries je
            LEFT JOIN erp.journal_entry_lines jl ON jl.journal_entry_id = je.id
            WHERE je.company_code = $1
            GROUP BY je.id
            HAVING ABS(COALESCE(SUM(jl.debit), 0) - COALESCE(SUM(jl.credit), 0)) > 0.01
        ) t
        "#,
    )
    .bind(&company_code)
    .fetch_one(&state.pool)
    .await?;

    let (stale_res,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*)
        FROM erp.shipment_line_lot_reservations
        WHERE status IN ('RESERVED', 'DISPATCH_STARTED', 'RECONCILIATION_REQUIRED')
          AND lease_expires_at < now()
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let (outbox_pending,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.outbox WHERE published_at IS NULL AND archived_at IS NULL",
    )
    .fetch_one(&state.pool)
    .await?;

    let (outbox_dlq,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.outbox WHERE archived_at IS NOT NULL")
            .fetch_one(&state.pool)
            .await?;

    let mut findings = Vec::<Value>::new();
    if unbal_je > 0 {
        findings.push(json!({ "severity": "ERROR", "code": "UNBALANCED_JE", "message": format!("차대 불균형 전표 {unbal_je}건") }));
    }
    if neg_inv > 0 {
        findings.push(json!({ "severity": "WARN", "code": "NEG_INVENTORY", "message": format!("음수 재고(창고·품목) {neg_inv}건") }));
    }
    if stale_res > 0 {
        findings.push(json!({ "severity": "WARN", "code": "STALE_RESERVATION", "message": format!("만료된 출하 예약 {stale_res}건") }));
    }
    if outbox_dlq > 0 {
        findings.push(json!({ "severity": "WARN", "code": "OUTBOX_DLQ", "message": format!("Outbox DLQ 적체 {outbox_dlq}건") }));
    }
    if outbox_pending > 0 {
        findings.push(json!({ "severity": "INFO", "code": "OUTBOX_PENDING", "message": format!("Outbox 발행 대기 {outbox_pending}건") }));
    }

    let overall_status = if unbal_je > 0 {
        "ERROR"
    } else if neg_inv > 0 || stale_res > 0 || outbox_dlq > 0 {
        "WARN"
    } else {
        "OK"
    };

    let id = Uuid::now_v7();
    let findings_json = Value::Array(findings);
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());

    let (checked_at,): (DateTime<Utc>,) = sqlx::query_as(
        r#"
        INSERT INTO erp.integrity_check_runs (
            id, company_code, plant_code, overall_status,
            negative_inventory_count, unbalanced_journal_count,
            stale_reservation_count, outbox_pending_count, outbox_dlq_count,
            findings, checked_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING checked_at
        "#,
    )
    .bind(id)
    .bind(&company_code)
    .bind(&plant_code)
    .bind(overall_status)
    .bind(neg_inv as i32)
    .bind(unbal_je as i32)
    .bind(stale_res as i32)
    .bind(outbox_pending as i32)
    .bind(outbox_dlq as i32)
    .bind(&findings_json)
    .bind(actor_sub)
    .fetch_one(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        &company_code,
        &plant_code,
        "integrity_check_runs",
        &id.to_string(),
        "INTEGRITY_CHECK_RUN",
        None,
        Some(json!({ "overallStatus": overall_status })),
        actor_sub,
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "companyCode": company_code,
            "plantCode": plant_code,
            "overallStatus": overall_status,
            "negativeInventoryCount": neg_inv,
            "unbalancedJournalCount": unbal_je,
            "staleReservationCount": stale_res,
            "outboxPendingCount": outbox_pending,
            "outboxDlqCount": outbox_dlq,
            "findings": findings_json,
            "checkedBy": actor_sub,
            "checkedAt": checked_at,
        })),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CostAnomalyQuery {
    company_code: Option<String>,
    threshold_pct: Option<f64>,
    only_unacked: Option<bool>,
    period_key: Option<String>,
}

async fn list_cost_anomalies(
    State(state): State<AppState>,
    Query(q): Query<CostAnomalyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q
        .company_code
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let pk = q
        .period_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let threshold_pct = q.threshold_pct.unwrap_or(10.0).clamp(0.0, 500.0);
    let only_unacked = q.only_unacked.unwrap_or(false);

    let rows: Vec<(
        Uuid,
        String,
        String,
        Uuid,
        Decimal,
        Decimal,
        Decimal,
        Decimal,
        Decimal,
        Option<DateTime<Utc>>,
        Option<String>,
        Option<String>,
    )> = sqlx::query_as(
        r#"
        SELECT v.id, v.company_code, v.period_key, v.item_id,
               v.std_qty, v.std_price, v.actual_price, v.total_variance,
               CASE
                 WHEN (v.std_qty * v.std_price) > 0
                   THEN ROUND((ABS(v.total_variance) / (v.std_qty * v.std_price)) * 100, 2)
                 ELSE 0
               END AS variance_pct,
               a.acked_at, a.acked_by, a.ack_note
        FROM erp.cost_variances v
        LEFT JOIN erp.cost_anomaly_acks a ON a.variance_id = v.id
        WHERE ($1::text IS NULL OR v.company_code = $1)
          AND ($2::bool = false OR a.variance_id IS NULL)
          AND ($3::text IS NULL OR v.period_key = $3)
        ORDER BY v.created_at DESC
        LIMIT 200
        "#,
    )
    .bind(cc)
    .bind(only_unacked)
    .bind(pk)
    .fetch_all(&state.pool)
    .await?;

    let threshold_dec = Decimal::try_from(threshold_pct).unwrap_or(Decimal::from(10));
    let mut items = Vec::new();
    for r in rows {
        let is_over_threshold = r.8 >= threshold_dec;
        let is_negative_margin = r.6 > r.5 && r.5 > Decimal::ZERO;
        if is_over_threshold || is_negative_margin {
            items.push(json!({
                "id": r.0,
                "companyCode": r.1,
                "periodKey": r.2,
                "itemId": r.3,
                "stdQty": r.4,
                "stdPrice": r.5,
                "actualPrice": r.6,
                "totalVariance": r.7,
                "variancePct": r.8,
                "ackedAt": r.9,
                "ackedBy": r.10,
                "ackNote": r.11,
                "anomalyType": if is_over_threshold && is_negative_margin {
                    "VARIANCE_AND_OVERRUN"
                } else if is_over_threshold {
                    "VARIANCE_THRESHOLD"
                } else {
                    "PRICE_OVERRUN"
                },
            }));
        }
    }

    Ok(Json(json!({
        "thresholdPct": threshold_pct,
        "anomalyCount": items.len(),
        "items": items,
    })))
}

async fn get_company_health(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let companies: Vec<(String,)> = sqlx::query_as(
        r#"
        SELECT DISTINCT company_code FROM (
            SELECT company_code FROM erp.customers
            UNION SELECT company_code FROM erp.sales_orders
            UNION SELECT company_code FROM erp.ap_entries
            UNION SELECT company_code FROM erp.journal_entries
            UNION SELECT company_code FROM erp.integrity_check_runs
        ) c
        WHERE company_code IS NOT NULL AND company_code <> ''
        ORDER BY company_code
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let (neg_inv_global,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*) FROM (
            SELECT warehouse_code, item_id
            FROM erp.inventory_tx
            GROUP BY warehouse_code, item_id
            HAVING SUM(qty_delta) < 0
        ) t
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let (outbox_pending,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.outbox WHERE published_at IS NULL AND archived_at IS NULL",
    )
    .fetch_one(&state.pool)
    .await?;

    let (outbox_dlq,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.outbox WHERE archived_at IS NOT NULL")
            .fetch_one(&state.pool)
            .await?;

    let mut result = Vec::new();
    for (cc,) in companies {
        let (open_ar,): (Decimal,) = sqlx::query_as(
            r#"
            SELECT COALESCE(SUM(ar.amount), 0)
            FROM erp.ar_entries ar
            JOIN erp.customers c ON c.id = ar.customer_id
            WHERE c.company_code = $1 AND ar.status = 'OPEN'
            "#,
        )
        .bind(&cc)
        .fetch_one(&state.pool)
        .await?;

        let (open_ap,): (Decimal,) = sqlx::query_as(
            r#"
            SELECT COALESCE(SUM(amount), 0)
            FROM erp.ap_entries
            WHERE company_code = $1 AND status = 'OPEN'
            "#,
        )
        .bind(&cc)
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
        .bind(&cc)
        .fetch_optional(&state.pool)
        .await?;

        result.push(json!({
            "companyCode": cc,
            "openArAmount": open_ar,
            "openApAmount": open_ap,
            "negativeInventoryCount": neg_inv_global,
            "outboxPendingCount": outbox_pending,
            "outboxDlqCount": outbox_dlq,
            "lastCheckStatus": last_check.as_ref().map(|x| x.0.as_str()).unwrap_or("NONE"),
            "lastCheckedAt": last_check.as_ref().map(|x| x.1),
        }));
    }

    Ok(Json(json!(result)))
}
