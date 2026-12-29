// Sprint 1-2 API: 결재 상태머신, 월마감 역분개, 시리얼 계보 역추적, MFDS 우선 UDI 메타
use std::collections::{HashSet, VecDeque};

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::{auth::Actor, next_code, AppError};
use erp_domain::{
    finance::{JournalEntry, JournalEntryLine, JournalEntryWithLines},
    platform_ext::{
        assert_approval_decidable, normalize_approval_decision, normalize_udi_authority,
        swap_debit_credit, ApprovalRequest, CreateApprovalDto, CreateGenealogyLinkDto,
        CreateUdiRecordDto, DecideApprovalDto, GenealogyLink, GenealogyTraceResult, UdiRecord,
    },
};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::AppState;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextQuery {
    pub company_code: Option<String>,
    pub plant_code: Option<String>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/approvals", get(list_approvals).post(create_approval))
        .route("/approvals/:id/decide", post(decide_approval))
        .route(
            "/finance/journal-entries/:id/reverse",
            post(reverse_journal_entry),
        )
        .route("/trace/genealogy", post(create_genealogy_link))
        .route("/trace/genealogy/:ref_key", get(trace_genealogy))
        .route("/trace/udi", get(list_udi_records).post(create_udi_record))
        .route("/if-monitor/outbox", get(if_monitor_outbox))
        .route("/if-monitor/outbox/:id/retry", post(if_monitor_retry_outbox))
        .route("/if-monitor/inbox", get(if_monitor_inbox))
        .route("/mdm/snapshot", get(mdm_snapshot))
        .route("/items", get(list_items))
        .route("/warehouses", get(list_warehouses))
        .route("/hr/summary", get(hr_summary))
        .route("/system/audit-logs", get(list_audit_logs))
        .route("/finance/periods", get(list_fiscal_periods))
        .route("/finance/periods/:period_key/close", post(close_fiscal_period))
}

async fn list_approvals(
    State(state): State<AppState>,
    Query(q): Query<ContextQuery>,
) -> Result<Json<Vec<ApprovalRequest>>, AppError> {
    let items: Vec<ApprovalRequest> = match (q.company_code, q.plant_code) {
        (Some(cc), Some(pc)) => {
            sqlx::query_as(
                "SELECT * FROM erp.approval_requests WHERE company_code = $1 AND plant_code = $2 ORDER BY requested_at DESC",
            )
            .bind(cc)
            .bind(pc)
            .fetch_all(&state.pool)
            .await?
        }
        (Some(cc), None) => {
            sqlx::query_as(
                "SELECT * FROM erp.approval_requests WHERE company_code = $1 ORDER BY requested_at DESC",
            )
            .bind(cc)
            .fetch_all(&state.pool)
            .await?
        }
        _ => {
            sqlx::query_as("SELECT * FROM erp.approval_requests ORDER BY requested_at DESC")
                .fetch_all(&state.pool)
                .await?
        }
    };
    Ok(Json(items))
}

async fn create_approval(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateApprovalDto>,
) -> Result<(StatusCode, Json<ApprovalRequest>), AppError> {
    let requested_by = actor.map(|Extension(a)| a.actor_id);
    let approval_no = next_code(&state.pool, "APPROVAL").await?;
    let row: ApprovalRequest = sqlx::query_as(
        r#"
        INSERT INTO erp.approval_requests
            (id, approval_no, company_code, plant_code, doc_type, doc_id, requested_by, comment)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(approval_no)
    .bind(dto.company_code.unwrap_or_else(|| "AX".to_string()))
    .bind(dto.plant_code.unwrap_or_else(|| "P01".to_string()))
    .bind(dto.doc_type)
    .bind(dto.doc_id)
    .bind(requested_by)
    .bind(dto.comment)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn decide_approval(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
    Json(dto): Json<DecideApprovalDto>,
) -> Result<Json<ApprovalRequest>, AppError> {
    let decided_by = if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
        Some(a.actor_id)
    } else {
        None
    };
    let decision = normalize_approval_decision(&dto.decision)?;

    let mut tx = state.pool.begin().await?;
    let existing: ApprovalRequest =
        sqlx::query_as("SELECT * FROM erp.approval_requests WHERE id = $1")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or_else(|| AppError::not_found("결재 요청을 찾을 수 없습니다"))?;
    assert_approval_decidable(&existing.status)?;

    let updated: ApprovalRequest = sqlx::query_as(
        r#"
        UPDATE erp.approval_requests
        SET status = $2, decided_by = $3, comment = COALESCE($4, comment), decided_at = NOW()
        WHERE id = $1 AND status = 'PENDING'
        RETURNING *
        "#,
    )
    .bind(id)
    .bind(decision)
    .bind(decided_by)
    .bind(dto.comment)
    .fetch_one(&mut *tx)
    .await?;

    tx.commit().await?;
    Ok(Json(updated))
}

/// Creates a balanced reversal journal entry (swapped DR/CR) linked via `reverses_entry_id`.
async fn reverse_journal_entry(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<(StatusCode, Json<JournalEntryWithLines>), AppError> {
    let created_by = if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
        Some(a.actor_id)
    } else {
        None
    };

    let mut tx = state.pool.begin().await?;
    let orig: JournalEntry = sqlx::query_as("SELECT * FROM erp.journal_entries WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::not_found("원본 전표를 찾을 수 없습니다"))?;
    if orig.status == "REVERSED" {
        return Err(AppError::conflict(
            "Already reversed",
            "이미 역분개된 전표입니다",
        ));
    }

    let orig_lines: Vec<JournalEntryLine> = sqlx::query_as(
        "SELECT * FROM erp.journal_entry_lines WHERE journal_entry_id = $1 ORDER BY line_no ASC",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;

    let swapped = swap_debit_credit(
        &orig_lines
            .iter()
            .map(|l| (l.account_code.clone(), l.debit, l.credit))
            .collect::<Vec<_>>(),
    );

    let now = Utc::now();
    let period_key = now.format("%Y-%m").to_string();
    let entry_no = next_code(&state.pool, "JOURNAL_ENTRY").await?;
    let rev_id = Uuid::now_v7();

    let rev_entry: JournalEntry = sqlx::query_as(
        r#"
        INSERT INTO erp.journal_entries
            (id, entry_no, company_code, entry_date, period_key, currency, description, ref_type, ref_id, reverses_entry_id, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'REVERSAL', $8, $8, $9)
        RETURNING *
        "#,
    )
    .bind(rev_id)
    .bind(entry_no)
    .bind(&orig.company_code)
    .bind(now)
    .bind(period_key)
    .bind(&orig.currency)
    .bind(format!("역분개: {}", orig.entry_no))
    .bind(orig.id)
    .bind(created_by)
    .fetch_one(&mut *tx)
    .await?;

    let mut rev_lines = Vec::with_capacity(swapped.len());
    for (idx, (acc, dr, cr)) in swapped.into_iter().enumerate() {
        let line: JournalEntryLine = sqlx::query_as(
            r#"
            INSERT INTO erp.journal_entry_lines
                (id, journal_entry_id, line_no, account_code, debit, credit, memo)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(rev_id)
        .bind((idx + 1) as i32)
        .bind(acc)
        .bind(dr)
        .bind(cr)
        .bind(format!("Reversal of {}", orig.entry_no))
        .fetch_one(&mut *tx)
        .await?;
        rev_lines.push(line);
    }

    sqlx::query("UPDATE erp.journal_entries SET status = 'REVERSED' WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(JournalEntryWithLines {
            entry: rev_entry,
            lines: rev_lines,
        }),
    ))
}

async fn create_genealogy_link(
    State(state): State<AppState>,
    Json(dto): Json<CreateGenealogyLinkDto>,
) -> Result<(StatusCode, Json<GenealogyLink>), AppError> {
    let row: GenealogyLink = sqlx::query_as(
        r#"
        INSERT INTO erp.genealogy_links
            (id, company_code, plant_code, parent_type, parent_ref, child_type, child_ref, qty)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.company_code.unwrap_or_else(|| "AX".to_string()))
    .bind(dto.plant_code.unwrap_or_else(|| "P01".to_string()))
    .bind(dto.parent_type)
    .bind(dto.parent_ref)
    .bind(dto.child_type)
    .bind(dto.child_ref)
    .bind(dto.qty.unwrap_or(Decimal::ONE))
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn trace_genealogy(
    State(state): State<AppState>,
    Path(ref_key): Path<String>,
) -> Result<Json<GenealogyTraceResult>, AppError> {
    let all_links: Vec<GenealogyLink> =
        sqlx::query_as("SELECT * FROM erp.genealogy_links ORDER BY linked_at ASC")
            .fetch_all(&state.pool)
            .await?;

    let mut upstream = Vec::new();
    let mut visited_up = HashSet::new();
    let mut q_up = VecDeque::new();
    visited_up.insert(ref_key.clone());
    q_up.push_back(ref_key.clone());
    while let Some(cur) = q_up.pop_front() {
        for link in &all_links {
            if link.child_ref == cur && visited_up.insert(link.parent_ref.clone()) {
                upstream.push(link.clone());
                q_up.push_back(link.parent_ref.clone());
            }
        }
    }

    let mut downstream = Vec::new();
    let mut visited_dn = HashSet::new();
    let mut q_dn = VecDeque::new();
    visited_dn.insert(ref_key.clone());
    q_dn.push_back(ref_key.clone());
    while let Some(cur) = q_dn.pop_front() {
        for link in &all_links {
            if link.parent_ref == cur && visited_dn.insert(link.child_ref.clone()) {
                downstream.push(link.clone());
                q_dn.push_back(link.child_ref.clone());
            }
        }
    }

    Ok(Json(GenealogyTraceResult {
        target_ref: ref_key,
        upstream,
        downstream,
    }))
}

async fn list_udi_records(
    State(state): State<AppState>,
) -> Result<Json<Vec<UdiRecord>>, AppError> {
    let items: Vec<UdiRecord> =
        sqlx::query_as("SELECT * FROM erp.udi_records ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_udi_record(
    State(state): State<AppState>,
    Json(dto): Json<CreateUdiRecordDto>,
) -> Result<(StatusCode, Json<UdiRecord>), AppError> {
    let authority = normalize_udi_authority(dto.authority.as_deref())?;
    let row: UdiRecord = sqlx::query_as(
        r#"
        INSERT INTO erp.udi_records
            (id, company_code, plant_code, item_id, serial_no, lot_no, authority, udi_di, udi_pi, manufactured_at, expires_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.company_code.unwrap_or_else(|| "AX".to_string()))
    .bind(dto.plant_code.unwrap_or_else(|| "P01".to_string()))
    .bind(dto.item_id)
    .bind(dto.serial_no)
    .bind(dto.lot_no)
    .bind(authority)
    .bind(dto.udi_di)
    .bind(dto.udi_pi)
    .bind(dto.manufactured_at)
    .bind(dto.expires_at)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(row)))
}

// --- Sprint 5: I/F Monitor (Outbox/Inbox/DLQ) & MDM Snapshot Pull Bootstrap ---

async fn if_monitor_outbox(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (pending, published, dlq): (i64, i64, i64) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE published_at IS NULL AND archived_at IS NULL),
            COUNT(*) FILTER (WHERE published_at IS NOT NULL),
            COUNT(*) FILTER (WHERE archived_at IS NOT NULL)
        FROM erp.outbox
        "#,
    )
    .fetch_one(&state.pool)
    .await?;

    let rows: Vec<(Uuid, String, String, i32, Option<DateTime<Utc>>, Option<DateTime<Utc>>, DateTime<Utc>)> =
        sqlx::query_as(
            r#"
            SELECT id, type, source, attempts, published_at, archived_at, created_at
            FROM erp.outbox
            ORDER BY created_at DESC
            LIMIT 50
            "#,
        )
        .fetch_all(&state.pool)
        .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|(id, event_type, source, attempts, published_at, archived_at, created_at)| {
            json!({
                "id": id,
                "type": event_type,
                "source": source,
                "attempts": attempts,
                "publishedAt": published_at,
                "archivedAt": archived_at,
                "createdAt": created_at,
            })
        })
        .collect();

    Ok(Json(json!({
        "summary": { "pending": pending, "published": published, "dlq": dlq },
        "items": items,
    })))
}

async fn if_monitor_retry_outbox(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<Value>, AppError> {
    if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
    }
    let res = sqlx::query(
        r#"
        UPDATE erp.outbox
        SET published_at = NULL, archived_at = NULL, attempts = 0
        WHERE id = $1
        "#,
    )
    .bind(id)
    .execute(&state.pool)
    .await?;
    if res.rows_affected() == 0 {
        return Err(AppError::not_found("Outbox 이벤트를 찾을 수 없습니다"));
    }
    Ok(Json(json!({ "retried": true, "id": id })))
}

async fn if_monitor_inbox(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (total,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.inbox_events")
        .fetch_one(&state.pool)
        .await?;
    let rows: Vec<(Uuid, String, DateTime<Utc>)> = sqlx::query_as(
        "SELECT event_id, type, processed_at FROM erp.inbox_events ORDER BY processed_at DESC LIMIT 50",
    )
    .fetch_all(&state.pool)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(event_id, event_type, processed_at)| {
            json!({ "eventId": event_id, "type": event_type, "processedAt": processed_at })
        })
        .collect();
    Ok(Json(json!({ "total": total, "items": items })))
}

async fn mdm_snapshot(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let (item_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.item_references")
        .fetch_one(&state.pool)
        .await?;
    let (warehouse_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.warehouse_references")
            .fetch_one(&state.pool)
            .await?;
    let (customer_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.customers")
        .fetch_one(&state.pool)
        .await?;
    let (vendor_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.vendors")
        .fetch_one(&state.pool)
        .await?;
    let (bom_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.bom_items")
        .fetch_one(&state.pool)
        .await?;

    Ok(Json(json!({
        "generatedAt": Utc::now(),
        "counts": {
            "items": item_count,
            "warehouses": warehouse_count,
            "customers": customer_count,
            "vendors": vendor_count,
            "bomItems": bom_count,
        }
    })))
}

async fn list_items(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(Uuid, String, String, String, String)> = sqlx::query_as(
        "SELECT item_id, item_code, item_name, item_type, base_uom FROM erp.item_references ORDER BY item_code LIMIT 200",
    )
    .fetch_all(&state.pool)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(id, code, name, typ, uom)| {
            json!({ "itemId": id, "itemCode": code, "itemName": name, "itemType": typ, "baseUom": uom })
        })
        .collect();
    Ok(Json(json!(items)))
}

async fn list_warehouses(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT warehouse_code, warehouse_name, company_code FROM erp.warehouse_references ORDER BY warehouse_code",
    )
    .fetch_all(&state.pool)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(code, name, cc)| {
            json!({ "warehouseCode": code, "warehouseName": name, "companyCode": cc })
        })
        .collect();
    Ok(Json(json!(items)))
}

async fn hr_summary(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let emps: Vec<(String, String, Option<String>, Option<String>, Option<String>, String)> =
        sqlx::query_as(
            "SELECT emp_no, name, dept_code, position_title, email, status FROM hrp.employees ORDER BY emp_no LIMIT 200",
        )
        .fetch_all(&state.pool)
        .await
        .unwrap_or_default();
    let depts: Vec<(String, String, Option<String>, Option<i32>, bool)> = sqlx::query_as(
        "SELECT dept_code, dept_name, parent_dept_code, current_headcount, is_active FROM hrp.departments ORDER BY dept_code LIMIT 100",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    Ok(Json(json!({
        "employees": emps.into_iter().map(|(emp_no, name, dept_code, position_title, email, status)| {
            json!({ "empNo": emp_no, "name": name, "deptCode": dept_code, "positionTitle": position_title, "email": email, "status": status })
        }).collect::<Vec<_>>(),
        "departments": depts.into_iter().map(|(dept_code, dept_name, parent_dept_code, headcount, is_active)| {
            json!({ "deptCode": dept_code, "deptName": dept_name, "parentDeptCode": parent_dept_code, "headcount": headcount, "isActive": is_active })
        }).collect::<Vec<_>>(),
    })))
}

// --- Wave A (SAP Data Integrity): Audit Log & Fiscal Period Hard Lock ---

#[allow(clippy::too_many_arguments)]
pub async fn write_audit_log(
    pool: &sqlx::PgPool,
    company_code: &str,
    plant_code: &str,
    table_name: &str,
    pk_value: &str,
    action: &str,
    before_json: Option<Value>,
    after_json: Option<Value>,
    actor_sub: Option<&str>,
) {
    let _ = sqlx::query(
        r#"
        INSERT INTO erp.audit_logs
            (id, company_code, plant_code, table_name, pk_value, action, before_json, after_json, actor_sub)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(company_code)
    .bind(plant_code)
    .bind(table_name)
    .bind(pk_value)
    .bind(action)
    .bind(before_json)
    .bind(after_json)
    .bind(actor_sub)
    .execute(pool)
    .await;
}

pub async fn ensure_period_open(
    pool: &sqlx::PgPool,
    company_code: &str,
    period_key: &str,
) -> Result<(), AppError> {
    let closed: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM erp.fiscal_period_closes WHERE company_code = $1 AND period_key = $2 LIMIT 1",
    )
    .bind(company_code)
    .bind(period_key)
    .fetch_optional(pool)
    .await?;
    if closed.is_some() {
        return Err(AppError::conflict(
            "Fiscal Period Closed",
            format!("{company_code} 법인의 {period_key} 기간은 마감 잠금 상태입니다. 역분개 또는 조정 전표로 처리하세요."),
        ));
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuditLogQuery {
    company_code: Option<String>,
    table_name: Option<String>,
}

async fn list_audit_logs(
    State(state): State<AppState>,
    Query(q): Query<AuditLogQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let tn = q.table_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, String, String, Option<Value>, Option<Value>, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, plant_code, table_name, pk_value, action, before_json, after_json, actor_sub, created_at
        FROM erp.audit_logs
        WHERE ($1::text IS NULL OR company_code = $1)
          AND ($2::text IS NULL OR table_name = $2)
        ORDER BY created_at DESC
        LIMIT 200
        "#,
    )
    .bind(cc)
    .bind(tn)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|(id, company_code, plant_code, table_name, pk_value, action, before_json, after_json, actor_sub, created_at)| {
            json!({
                "id": id,
                "companyCode": company_code,
                "plantCode": plant_code,
                "tableName": table_name,
                "pkValue": pk_value,
                "action": action,
                "beforeJson": before_json,
                "afterJson": after_json,
                "actorSub": actor_sub,
                "createdAt": created_at,
            })
        })
        .collect();
    Ok(Json(json!(items)))
}

async fn list_fiscal_periods(
    State(state): State<AppState>,
    Query(q): Query<ContextQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, period_key, closed_by, closed_at
        FROM erp.fiscal_period_closes
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY period_key DESC
        LIMIT 60
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(id, company_code, period_key, closed_by, closed_at)| {
            json!({
                "id": id,
                "companyCode": company_code,
                "periodKey": period_key,
                "closedBy": closed_by,
                "closedAt": closed_at,
            })
        })
        .collect();
    Ok(Json(json!(items)))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClosePeriodBody {
    company_code: Option<String>,
}

async fn close_fiscal_period(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(period_key): Path<String>,
    body: Option<Json<ClosePeriodBody>>,
) -> Result<Json<Value>, AppError> {
    let company_code = body
        .and_then(|Json(b)| b.company_code)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "AX".to_string());
    ensure_period_open(&state.pool, &company_code, &period_key).await?;
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str()).unwrap_or("system");
    let id = Uuid::now_v7();
    let row: (Uuid, String, String, Option<String>, DateTime<Utc>) = sqlx::query_as(
        r#"
        INSERT INTO erp.fiscal_period_closes (id, company_code, period_key, closed_by)
        VALUES ($1, $2, $3, $4)
        RETURNING id, company_code, period_key, closed_by, closed_at
        "#,
    )
    .bind(id)
    .bind(&company_code)
    .bind(&period_key)
    .bind(actor_sub)
    .fetch_one(&state.pool)
    .await?;

    let after = json!({ "companyCode": row.1, "periodKey": row.2, "closedBy": row.3, "closedAt": row.4 });
    write_audit_log(
        &state.pool,
        &company_code,
        "P01",
        "fiscal_period_closes",
        &format!("{}:{}", company_code, period_key),
        "CLOSE_PERIOD",
        None,
        Some(after.clone()),
        Some(actor_sub),
    )
    .await;

    Ok(Json(json!({
        "id": row.0,
        "companyCode": row.1,
        "periodKey": row.2,
        "closedBy": row.3,
        "closedAt": row.4,
    })))
}
