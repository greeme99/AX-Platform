use axum::{
    extract::{Extension, Path, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use erp_core::{auth::Actor, enqueue_outbox, event_types, next_code, AppError};
use erp_domain::finance::{
    assert_journal_balanced, ApEntry, ArEntryView, CloseFiscalPeriodDto, CreateApEntryDto,
    CreateJournalEntryDto, FiscalPeriodClose, GlAccount, JournalEntry, JournalEntryLine,
    JournalEntryWithLines, TrialBalanceRow,
};
use rust_decimal::Decimal;
use serde_json::json;
use sqlx::{Postgres, Transaction};
use uuid::Uuid;

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/finance/gl-accounts", get(list_gl_accounts))
        .route(
            "/finance/journal-entries",
            get(list_journal_entries).post(create_journal_entry),
        )
        .route("/finance/trial-balance", get(trial_balance))
        .route("/finance/ar", get(list_ar_entries))
        .route("/finance/ar/:id/collect", post(collect_ar))
        .route("/finance/ap", get(list_ap_entries).post(create_ap_entry))
        .route("/finance/ap/:id/pay", post(pay_ap))
        .route(
            "/finance/closes",
            get(list_fiscal_closes).post(close_fiscal_period),
        )
}

async fn assert_fiscal_period_open(
    tx: &mut Transaction<'_, Postgres>,
    company_code: &str,
    period_key: &str,
) -> Result<(), AppError> {
    let closed: Option<(Uuid,)> = sqlx::query_as(
        "SELECT id FROM erp.fiscal_period_closes WHERE company_code = $1 AND period_key = $2",
    )
    .bind(company_code)
    .bind(period_key)
    .fetch_optional(&mut **tx)
    .await?;
    if closed.is_some() {
        return Err(AppError::conflict(
            "Fiscal period closed",
            format!("회계 마감된 기간({period_key})에는 전표를 기표할 수 없습니다"),
        ));
    }
    Ok(())
}

async fn list_gl_accounts(
    State(state): State<AppState>,
) -> Result<Json<Vec<GlAccount>>, AppError> {
    let items: Vec<GlAccount> =
        sqlx::query_as("SELECT * FROM erp.gl_accounts ORDER BY account_code ASC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn list_journal_entries(
    State(state): State<AppState>,
) -> Result<Json<Vec<JournalEntry>>, AppError> {
    let items: Vec<JournalEntry> = sqlx::query_as(
        "SELECT * FROM erp.journal_entries ORDER BY entry_date DESC, created_at DESC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

async fn create_journal_entry(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateJournalEntryDto>,
) -> Result<(StatusCode, Json<JournalEntryWithLines>), AppError> {
    let created_by = if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
        Some(a.actor_id)
    } else {
        None
    };

    let pairs: Vec<(Decimal, Decimal)> = dto.lines.iter().map(|l| (l.debit, l.credit)).collect();
    let total = assert_journal_balanced(&pairs)?;

    let entry_date = dto.entry_date.unwrap_or_else(Utc::now);
    let period_key = entry_date.format("%Y-%m").to_string();
    let entry_no = next_code(&state.pool, "JOURNAL_ENTRY").await?;
    let entry_id = Uuid::now_v7();

    let mut tx = state.pool.begin().await?;
    assert_fiscal_period_open(&mut tx, &dto.company_code, &period_key).await?;

    let entry: JournalEntry = sqlx::query_as(
        r#"
        INSERT INTO erp.journal_entries
            (id, entry_no, company_code, entry_date, period_key, currency, description, ref_type, ref_id, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *
        "#,
    )
    .bind(entry_id)
    .bind(&entry_no)
    .bind(&dto.company_code)
    .bind(entry_date)
    .bind(&period_key)
    .bind(dto.currency.unwrap_or_else(|| "KRW".to_string()))
    .bind(&dto.description)
    .bind(&dto.ref_type)
    .bind(dto.ref_id)
    .bind(created_by)
    .fetch_one(&mut *tx)
    .await?;

    let mut lines = Vec::with_capacity(dto.lines.len());
    for (idx, l) in dto.lines.into_iter().enumerate() {
        let line: JournalEntryLine = sqlx::query_as(
            r#"
            INSERT INTO erp.journal_entry_lines
                (id, journal_entry_id, line_no, account_code, debit, credit, memo)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            RETURNING *
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(entry_id)
        .bind((idx + 1) as i32)
        .bind(l.account_code)
        .bind(l.debit)
        .bind(l.credit)
        .bind(l.memo)
        .fetch_one(&mut *tx)
        .await?;
        lines.push(line);
    }

    enqueue_outbox(
        &mut tx,
        event_types::JOURNAL_ENTRY_POSTED,
        &json!({
            "journalEntryId": entry.id,
            "entryNo": entry.entry_no,
            "companyCode": entry.company_code,
            "periodKey": entry.period_key,
            "totalAmount": total.to_string(),
        }),
    )
    .await?;

    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(JournalEntryWithLines { entry, lines }),
    ))
}

async fn trial_balance(
    State(state): State<AppState>,
) -> Result<Json<Vec<TrialBalanceRow>>, AppError> {
    let raw: Vec<(String, String, String, Decimal, Decimal)> = sqlx::query_as(
        r#"
        SELECT a.account_code,
               a.account_name,
               a.account_type,
               COALESCE(SUM(l.debit), 0) AS total_debit,
               COALESCE(SUM(l.credit), 0) AS total_credit
        FROM erp.gl_accounts a
        LEFT JOIN erp.journal_entry_lines l ON l.account_code = a.account_code
        GROUP BY a.account_code, a.account_name, a.account_type
        ORDER BY a.account_code ASC
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let rows = raw
        .into_iter()
        .map(
            |(account_code, account_name, account_type, total_debit, total_credit)| {
                let balance = match account_type.as_str() {
                    "ASSET" | "EXPENSE" => total_debit - total_credit,
                    _ => total_credit - total_debit,
                };
                TrialBalanceRow {
                    account_code,
                    account_name,
                    account_type,
                    total_debit,
                    total_credit,
                    balance,
                }
            },
        )
        .collect();

    Ok(Json(rows))
}

async fn list_ar_entries(
    State(state): State<AppState>,
) -> Result<Json<Vec<ArEntryView>>, AppError> {
    let items: Vec<ArEntryView> =
        sqlx::query_as("SELECT * FROM erp.ar_entries ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn collect_ar(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<ArEntryView>, AppError> {
    let created_by = if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
        Some(a.actor_id)
    } else {
        None
    };

    let mut tx = state.pool.begin().await?;
    let ar: ArEntryView = sqlx::query_as(
        r#"
        UPDATE erp.ar_entries
        SET status = 'COLLECTED'
        WHERE id = $1 AND status = 'OPEN'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "OPEN 상태의 매출채권(AR)만 수금 처리할 수 있습니다",
        )
    })?;

    let now = Utc::now();
    let period_key = now.format("%Y-%m").to_string();
    let company_code: (String,) =
        sqlx::query_as("SELECT company_code FROM erp.invoices WHERE id = $1")
            .bind(ar.invoice_id)
            .fetch_one(&mut *tx)
            .await?;
    assert_fiscal_period_open(&mut tx, &company_code.0, &period_key).await?;

    let entry_no = next_code(&state.pool, "JOURNAL_ENTRY").await?;
    let je_id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO erp.journal_entries
            (id, entry_no, company_code, entry_date, period_key, currency, description, ref_type, ref_id, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, 'AR 수금', 'AR_ENTRY', $7, $8)
        "#,
    )
    .bind(je_id)
    .bind(entry_no)
    .bind(&company_code.0)
    .bind(now)
    .bind(period_key)
    .bind(&ar.currency)
    .bind(ar.id)
    .bind(created_by)
    .execute(&mut *tx)
    .await?;

    // DR 1100 Cash / CR 1200 AR
    sqlx::query(
        r#"
        INSERT INTO erp.journal_entry_lines (id, journal_entry_id, line_no, account_code, debit, credit, memo)
        VALUES ($1, $2, 1, '1100', $3, 0, 'AR 수금 입금'),
               ($4, $2, 2, '1200', 0, $3, '매출채권 회수')
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(je_id)
    .bind(ar.amount)
    .bind(Uuid::now_v7())
    .execute(&mut *tx)
    .await?;

    enqueue_outbox(
        &mut tx,
        event_types::AR_COLLECTED,
        &json!({
            "arEntryId": ar.id,
            "invoiceId": ar.invoice_id,
            "amount": ar.amount.to_string(),
            "journalEntryId": je_id,
        }),
    )
    .await?;

    tx.commit().await?;
    Ok(Json(ar))
}

async fn list_ap_entries(State(state): State<AppState>) -> Result<Json<Vec<ApEntry>>, AppError> {
    let items: Vec<ApEntry> =
        sqlx::query_as("SELECT * FROM erp.ap_entries ORDER BY created_at DESC")
            .fetch_all(&state.pool)
            .await?;
    Ok(Json(items))
}

async fn create_ap_entry(
    State(state): State<AppState>,
    Json(dto): Json<CreateApEntryDto>,
) -> Result<(StatusCode, Json<ApEntry>), AppError> {
    if dto.amount <= Decimal::ZERO {
        return Err(AppError::bad_request("매입채무 금액은 0보다 커야 합니다"));
    }
    let ap_no = next_code(&state.pool, "AP_ENTRY").await?;
    let ap: ApEntry = sqlx::query_as(
        r#"
        INSERT INTO erp.ap_entries
            (id, ap_no, vendor_id, purchase_order_id, company_code, amount, currency, due_date)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(ap_no)
    .bind(dto.vendor_id)
    .bind(dto.purchase_order_id)
    .bind(dto.company_code)
    .bind(dto.amount)
    .bind(dto.currency.unwrap_or_else(|| "KRW".to_string()))
    .bind(dto.due_date)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(ap)))
}

async fn pay_ap(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Path(id): Path<Uuid>,
) -> Result<Json<ApEntry>, AppError> {
    let created_by = if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
        Some(a.actor_id)
    } else {
        None
    };

    let mut tx = state.pool.begin().await?;
    let ap: ApEntry = sqlx::query_as(
        r#"
        UPDATE erp.ap_entries
        SET status = 'PAID', paid_at = NOW()
        WHERE id = $1 AND status = 'OPEN'
        RETURNING *
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| {
        AppError::conflict(
            "Invalid state transition",
            "OPEN 상태의 매입채무(AP)만 지급 처리할 수 있습니다",
        )
    })?;

    let now = Utc::now();
    let period_key = now.format("%Y-%m").to_string();
    assert_fiscal_period_open(&mut tx, &ap.company_code, &period_key).await?;

    let entry_no = next_code(&state.pool, "JOURNAL_ENTRY").await?;
    let je_id = Uuid::now_v7();
    sqlx::query(
        r#"
        INSERT INTO erp.journal_entries
            (id, entry_no, company_code, entry_date, period_key, currency, description, ref_type, ref_id, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, 'AP 지급', 'AP_ENTRY', $7, $8)
        "#,
    )
    .bind(je_id)
    .bind(entry_no)
    .bind(&ap.company_code)
    .bind(now)
    .bind(period_key)
    .bind(&ap.currency)
    .bind(ap.id)
    .bind(created_by)
    .execute(&mut *tx)
    .await?;

    // DR 2100 AP / CR 1100 Cash
    sqlx::query(
        r#"
        INSERT INTO erp.journal_entry_lines (id, journal_entry_id, line_no, account_code, debit, credit, memo)
        VALUES ($1, $2, 1, '2100', $3, 0, '매입채무 결제'),
               ($4, $2, 2, '1100', 0, $3, 'AP 지급 출금')
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(je_id)
    .bind(ap.amount)
    .bind(Uuid::now_v7())
    .execute(&mut *tx)
    .await?;

    enqueue_outbox(
        &mut tx,
        event_types::AP_PAID,
        &json!({
            "apEntryId": ap.id,
            "vendorId": ap.vendor_id,
            "amount": ap.amount.to_string(),
            "journalEntryId": je_id,
        }),
    )
    .await?;

    tx.commit().await?;
    Ok(Json(ap))
}

async fn list_fiscal_closes(
    State(state): State<AppState>,
) -> Result<Json<Vec<FiscalPeriodClose>>, AppError> {
    let items: Vec<FiscalPeriodClose> = sqlx::query_as(
        "SELECT * FROM erp.fiscal_period_closes ORDER BY period_key DESC, company_code ASC",
    )
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(items))
}

async fn close_fiscal_period(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CloseFiscalPeriodDto>,
) -> Result<(StatusCode, Json<FiscalPeriodClose>), AppError> {
    let closed_by = if let Some(Extension(a)) = actor {
        a.require_any_role(&["erp:supervisor", "erp:admin"])?;
        Some(a.actor_id)
    } else {
        None
    };

    let close: FiscalPeriodClose = sqlx::query_as(
        r#"
        INSERT INTO erp.fiscal_period_closes (id, company_code, period_key, closed_by)
        VALUES ($1, $2, $3, $4)
        RETURNING *
        "#,
    )
    .bind(Uuid::now_v7())
    .bind(dto.company_code)
    .bind(dto.period_key)
    .bind(closed_by)
    .fetch_one(&state.pool)
    .await?;

    Ok((StatusCode::CREATED, Json(close)))
}
