// Wave Q (SAP S/4HANA): Fixed Assets (AS01) & Straight-line Depreciation Runs (AFAB)
// Wave R (Younglimwon K-System Ace): Break-Even Point (BEP) Analysis & Segment P&L
// Wave T (Bizentro UniERP): MFDS-first UDI Label Print History & Audit Bundle Export

use axum::{
    extract::{Extension, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, NaiveDate, TimeZone, Utc};
use erp_core::{auth::Actor, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{
    platform_ext::{ensure_period_open, write_audit_log},
    AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        // Wave Q
        .route("/hr/assets", get(list_assets).post(create_asset))
        .route("/finance/depreciation-run", post(run_depreciation))
        // Wave R
        .route("/finance/bep-analysis", post(bep_analysis))
        .route("/finance/segment-pl", get(segment_pl))
        // Wave T
        .route("/quality/udi-labels", get(list_udi_labels).post(create_udi_label))
        .route("/system/audit-bundle", get(audit_bundle))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyPeriodQuery {
    company_code: Option<String>,
    period_key: Option<String>,
}

fn current_period_key() -> String {
    Utc::now().format("%Y-%m").to_string()
}

fn period_bounds(period_key: &str) -> Result<(DateTime<Utc>, DateTime<Utc>), AppError> {
    let parts: Vec<&str> = period_key.split('-').collect();
    if parts.len() != 2 {
        return Err(AppError::bad_request("periodKey는 YYYY-MM 형식이어야 합니다"));
    }
    let year: i32 = parts[0]
        .parse()
        .map_err(|_| AppError::bad_request("periodKey 연도가 올바르지 않습니다"))?;
    let month: u32 = parts[1]
        .parse()
        .map_err(|_| AppError::bad_request("periodKey 월이 올바르지 않습니다"))?;
    let start_date = NaiveDate::from_ymd_opt(year, month, 1)
        .ok_or_else(|| AppError::bad_request("유효하지 않은 periodKey입니다"))?;
    let (ny, nm) = if month == 12 { (year + 1, 1) } else { (year, month + 1) };
    let end_date = NaiveDate::from_ymd_opt(ny, nm, 1)
        .ok_or_else(|| AppError::bad_request("유효하지 않은 periodKey입니다"))?;
    Ok((
        Utc.from_utc_datetime(&start_date.and_hms_opt(0, 0, 0).unwrap()),
        Utc.from_utc_datetime(&end_date.and_hms_opt(0, 0, 0).unwrap()),
    ))
}

// ---------- Wave Q: Fixed Assets & Depreciation ----------

async fn list_assets(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(
        Uuid,
        String,
        String,
        String,
        String,
        String,
        Decimal,
        Decimal,
        i32,
        Decimal,
        String,
        DateTime<Utc>,
    )> = sqlx::query_as(
        r#"
        SELECT id, asset_no, company_code, plant_code, asset_name, category,
               acquisition_cost, salvage_value, useful_life_months, accumulated_depreciation,
               status, acquired_at
        FROM erp.fixed_assets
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
        .map(|r| {
            let book_value = (r.6 - r.9).max(r.7).round_dp(2);
            let monthly_dep = ((r.6 - r.7) / Decimal::from(r.8.max(1))).round_dp(2);
            json!({
                "id": r.0,
                "assetNo": r.1,
                "companyCode": r.2,
                "plantCode": r.3,
                "assetName": r.4,
                "category": r.5,
                "acquisitionCost": r.6,
                "salvageValue": r.7,
                "usefulLifeMonths": r.8,
                "accumulatedDepreciation": r.9,
                "bookValue": book_value,
                "monthlyDepreciation": monthly_dep,
                "status": r.10,
                "acquiredAt": r.11,
            })
        })
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateAssetDto {
    company_code: Option<String>,
    plant_code: Option<String>,
    asset_name: String,
    category: Option<String>,
    acquisition_cost: Decimal,
    salvage_value: Option<Decimal>,
    useful_life_months: i32,
}

async fn create_asset(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateAssetDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let salvage = dto.salvage_value.unwrap_or(Decimal::ZERO);
    if dto.acquisition_cost <= Decimal::ZERO || dto.useful_life_months <= 0 || salvage < Decimal::ZERO || salvage >= dto.acquisition_cost {
        return Err(AppError::bad_request("취득원가/잔존가액/내용연수 입력이 올바르지 않습니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let plant = dto.plant_code.unwrap_or_else(|| "P01".to_string());
    let cat = dto.category.unwrap_or_else(|| "EQUIPMENT".to_string());
    let id = Uuid::now_v7();
    let hex = id.simple().to_string();
    let asset_no = format!("AS-{}-{}", Utc::now().format("%Y%m"), hex[24..].to_ascii_uppercase());

    sqlx::query(
        r#"
        INSERT INTO erp.fixed_assets
            (id, asset_no, company_code, plant_code, asset_name, category, acquisition_cost, salvage_value, useful_life_months)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        "#,
    )
    .bind(id)
    .bind(&asset_no)
    .bind(&cc)
    .bind(&plant)
    .bind(dto.asset_name.trim())
    .bind(&cat)
    .bind(dto.acquisition_cost)
    .bind(salvage)
    .bind(dto.useful_life_months)
    .execute(&state.pool)
    .await?;

    let monthly_dep = ((dto.acquisition_cost - salvage) / Decimal::from(dto.useful_life_months)).round_dp(2);
    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool,
        &cc,
        &plant,
        "fixed_assets",
        &asset_no,
        "CREATED",
        None,
        Some(json!({"assetName": dto.asset_name, "acquisitionCost": dto.acquisition_cost, "usefulLifeMonths": dto.useful_life_months})),
        actor_sub,
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "assetNo": asset_no,
            "companyCode": cc,
            "plantCode": plant,
            "assetName": dto.asset_name.trim(),
            "category": cat,
            "acquisitionCost": dto.acquisition_cost,
            "salvageValue": salvage,
            "usefulLifeMonths": dto.useful_life_months,
            "bookValue": dto.acquisition_cost,
            "monthlyDepreciation": monthly_dep,
            "status": "ACTIVE",
        })),
    ))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DepreciationRunDto {
    company_code: Option<String>,
    period_key: Option<String>,
    dry_run: Option<bool>,
}

async fn run_depreciation(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<DepreciationRunDto>,
) -> Result<Json<Value>, AppError> {
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let period_key = dto.period_key.unwrap_or_else(current_period_key);
    let dry_run = dto.dry_run.unwrap_or(true);
    if !dry_run {
        ensure_period_open(&state.pool, &cc, &period_key).await?;
    }

    let assets: Vec<(Uuid, String, String, Decimal, Decimal, i32, Decimal)> = sqlx::query_as(
        r#"
        SELECT id, asset_no, asset_name, acquisition_cost, salvage_value, useful_life_months, accumulated_depreciation
        FROM erp.fixed_assets
        WHERE company_code = $1 AND status = 'ACTIVE'
        ORDER BY created_at ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let mut total_dep = Decimal::ZERO;
    let mut lines = Vec::new();
    let mut tx = if !dry_run { Some(state.pool.begin().await?) } else { None };

    for (asset_id, asset_no, asset_name, acq, salvage, life, accum) in assets {
        let remaining_depreciable = (acq - salvage - accum).max(Decimal::ZERO);
        if remaining_depreciable <= Decimal::ZERO {
            continue;
        }
        let monthly = ((acq - salvage) / Decimal::from(life)).round_dp(2);
        let amount = monthly.min(remaining_depreciable).round_dp(2);
        let book_after = (acq - accum - amount).max(salvage).round_dp(2);
        total_dep += amount;

        if let Some(ref mut t) = tx {
            let exists: (i64,) = sqlx::query_as(
                "SELECT COUNT(*) FROM erp.asset_depreciation_runs WHERE asset_id = $1 AND period_key = $2",
            )
            .bind(asset_id)
            .bind(&period_key)
            .fetch_one(&mut **t)
            .await?;
            if exists.0 > 0 {
                return Err(AppError::conflict(
                    "Already depreciated",
                    format!("{asset_no} 자산은 {period_key} 기간 상각이 이미 완료되었습니다"),
                ));
            }
            sqlx::query(
                r#"
                INSERT INTO erp.asset_depreciation_runs
                    (id, asset_id, company_code, period_key, depreciation_amount, book_value_after)
                VALUES ($1,$2,$3,$4,$5,$6)
                "#,
            )
            .bind(Uuid::now_v7())
            .bind(asset_id)
            .bind(&cc)
            .bind(&period_key)
            .bind(amount)
            .bind(book_after)
            .execute(&mut **t)
            .await?;
            sqlx::query(
                "UPDATE erp.fixed_assets SET accumulated_depreciation = accumulated_depreciation + $2 WHERE id = $1",
            )
            .bind(asset_id)
            .bind(amount)
            .execute(&mut **t)
            .await?;
        }

        lines.push(json!({
            "assetId": asset_id,
            "assetNo": asset_no,
            "assetName": asset_name,
            "depreciationAmount": amount,
            "bookValueAfter": book_after,
        }));
    }

    if let Some(t) = tx {
        t.commit().await?;
        let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
        write_audit_log(
            &state.pool,
            &cc,
            "P01",
            "asset_depreciation_runs",
            &period_key,
            "POSTED",
            None,
            Some(json!({"assetCount": lines.len(), "totalDepreciation": total_dep})),
            actor_sub,
        )
        .await;
    }

    let preview_je = json!([
        { "side": "DR", "account": "감가상각비 (5180)", "amount": total_dep.round_dp(2) },
        { "side": "CR", "account": "감가상각누계액 (1960)", "amount": total_dep.round_dp(2) },
    ]);

    Ok(Json(json!({
        "companyCode": cc,
        "periodKey": period_key,
        "dryRun": dry_run,
        "assetCount": lines.len(),
        "totalDepreciation": total_dep.round_dp(2),
        "journalPreview": preview_je,
        "lines": lines,
    })))
}

// ---------- Wave R: BEP Analysis & Segment P&L ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BepDto {
    revenue: Decimal,
    variable_cost: Decimal,
    fixed_cost: Decimal,
}

async fn bep_analysis(Json(dto): Json<BepDto>) -> Result<Json<Value>, AppError> {
    if dto.revenue < Decimal::ZERO || dto.variable_cost < Decimal::ZERO || dto.fixed_cost < Decimal::ZERO {
        return Err(AppError::bad_request("매출액·변동비·고정비는 0 이상이어야 합니다"));
    }
    let contribution_margin = (dto.revenue - dto.variable_cost).round_dp(2);
    let cm_ratio = if dto.revenue > Decimal::ZERO {
        (contribution_margin / dto.revenue).round_dp(4)
    } else {
        Decimal::ZERO
    };
    let bep_revenue = if cm_ratio > Decimal::ZERO {
        (dto.fixed_cost / cm_ratio).round_dp(2)
    } else {
        Decimal::ZERO
    };
    let operating_profit = (contribution_margin - dto.fixed_cost).round_dp(2);
    let margin_of_safety_pct = if dto.revenue > Decimal::ZERO && bep_revenue > Decimal::ZERO {
        (((dto.revenue - bep_revenue) / dto.revenue) * Decimal::from(100)).round_dp(2)
    } else {
        Decimal::ZERO
    };
    Ok(Json(json!({
        "revenue": dto.revenue,
        "variableCost": dto.variable_cost,
        "fixedCost": dto.fixed_cost,
        "contributionMargin": contribution_margin,
        "contributionMarginRatioPct": (cm_ratio * Decimal::from(100)).round_dp(2),
        "bepRevenue": bep_revenue,
        "operatingProfit": operating_profit,
        "marginOfSafetyPct": margin_of_safety_pct,
    })))
}

async fn segment_pl(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let period_key = q.period_key.unwrap_or_else(current_period_key);
    let (start_ts, end_ts) = period_bounds(&period_key)?;

    let (revenue,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(total_amount), 0) FROM erp.invoices WHERE ($1::text IS NULL OR company_code = $1) AND issued_at >= $2 AND issued_at < $3",
    )
    .bind(cc)
    .bind(start_ts)
    .bind(end_ts)
    .fetch_one(&state.pool)
    .await?;

    let (variable_cost,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(amount), 0) FROM erp.ap_entries WHERE ($1::text IS NULL OR company_code = $1) AND created_at >= $2 AND created_at < $3",
    )
    .bind(cc)
    .bind(start_ts)
    .bind(end_ts)
    .fetch_one(&state.pool)
    .await?;

    let (depreciation_cost,): (Decimal,) = sqlx::query_as(
        "SELECT COALESCE(SUM(depreciation_amount), 0) FROM erp.asset_depreciation_runs WHERE ($1::text IS NULL OR company_code = $1) AND period_key = $2",
    )
    .bind(cc)
    .bind(&period_key)
    .fetch_one(&state.pool)
    .await?;

    let cm = (revenue - variable_cost).round_dp(2);
    let op_profit = (cm - depreciation_cost).round_dp(2);

    Ok(Json(json!({
        "companyCode": cc.unwrap_or("ALL"),
        "periodKey": period_key,
        "segments": [
            {
                "segment": "제조/영업 부문",
                "revenue": revenue.round_dp(2),
                "variableCost": variable_cost.round_dp(2),
                "contributionMargin": cm,
                "fixedDepreciationCost": depreciation_cost.round_dp(2),
                "operatingProfit": op_profit,
            }
        ],
        "balanced": (revenue - variable_cost - depreciation_cost).round_dp(2) == op_profit,
    })))
}

// ---------- Wave T: MFDS UDI Labels & Audit Bundle Export ----------

async fn list_udi_labels(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let rows: Vec<(Uuid, String, String, String, String, String, Option<String>, i32, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        r#"
        SELECT id, company_code, regulator, udi_code, item_code, lot_no, serial_no, copies, printed_by, printed_at
        FROM erp.udi_label_prints
        WHERE ($1::text IS NULL OR company_code = $1)
        ORDER BY printed_at DESC
        LIMIT 100
        "#,
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!(rows
        .into_iter()
        .map(|r| json!({
            "id": r.0, "companyCode": r.1, "regulator": r.2, "udiCode": r.3,
            "itemCode": r.4, "lotNo": r.5, "serialNo": r.6, "copies": r.7,
            "printedBy": r.8, "printedAt": r.9,
        }))
        .collect::<Vec<_>>())))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateUdiLabelDto {
    company_code: Option<String>,
    regulator: Option<String>,
    udi_code: String,
    item_code: String,
    lot_no: String,
    serial_no: Option<String>,
    copies: Option<i32>,
}

async fn create_udi_label(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Json(dto): Json<CreateUdiLabelDto>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    let reg = dto.regulator.unwrap_or_else(|| "MFDS".to_string()).trim().to_ascii_uppercase();
    if reg != "MFDS" && reg != "FDA" && reg != "EU_MDR" {
        return Err(AppError::bad_request("regulator는 MFDS, FDA, EU_MDR 중 하나여야 합니다"));
    }
    let copies = dto.copies.unwrap_or(1);
    if copies <= 0 {
        return Err(AppError::bad_request("발행 매수는 1 이상이어야 합니다"));
    }
    let cc = dto.company_code.unwrap_or_else(|| "AX".to_string());
    let printed_by = actor.as_ref().map(|Extension(a)| a.actor_id.clone()).unwrap_or_else(|| "system".to_string());
    let id = Uuid::now_v7();

    sqlx::query(
        r#"
        INSERT INTO erp.udi_label_prints
            (id, company_code, regulator, udi_code, item_code, lot_no, serial_no, copies, printed_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(&reg)
    .bind(dto.udi_code.trim())
    .bind(dto.item_code.trim())
    .bind(dto.lot_no.trim())
    .bind(&dto.serial_no)
    .bind(copies)
    .bind(&printed_by)
    .execute(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "udi_label_prints",
        dto.udi_code.trim(),
        &reg,
        None,
        Some(json!({"itemCode": dto.item_code, "lotNo": dto.lot_no, "copies": copies})),
        Some(&printed_by),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "companyCode": cc,
            "regulator": reg,
            "udiCode": dto.udi_code.trim(),
            "itemCode": dto.item_code.trim(),
            "lotNo": dto.lot_no.trim(),
            "serialNo": dto.serial_no,
            "copies": copies,
            "printedBy": printed_by,
        })),
    ))
}

async fn audit_bundle(
    State(state): State<AppState>,
    Query(q): Query<CompanyPeriodQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or("AX");
    let period_key = q.period_key.unwrap_or_else(current_period_key);

    let (audit_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.audit_logs WHERE company_code = $1")
        .bind(cc)
        .fetch_one(&state.pool)
        .await?;
    let (closed_count,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.fiscal_period_closes WHERE company_code = $1 AND period_key = $2",
    )
    .bind(cc)
    .bind(&period_key)
    .fetch_one(&state.pool)
    .await?;
    let (checklist_done, checklist_total): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*) FILTER (WHERE status = 'DONE'), COUNT(*) FROM erp.closing_checklist_items WHERE company_code = $1 AND period_key = $2",
    )
    .bind(cc)
    .bind(&period_key)
    .fetch_one(&state.pool)
    .await?;
    let (udi_count,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM erp.udi_label_prints WHERE company_code = $1")
        .bind(cc)
        .fetch_one(&state.pool)
        .await?;
    let recent_audits: Vec<(String, String, String, Option<String>, DateTime<Utc>)> = sqlx::query_as(
        "SELECT table_name, pk_value, action, actor_sub, created_at FROM erp.audit_logs WHERE company_code = $1 ORDER BY created_at DESC LIMIT 50",
    )
    .bind(cc)
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(json!({
        "bundleVersion": "1.0",
        "exportedAt": Utc::now(),
        "companyCode": cc,
        "periodKey": period_key,
        "summary": {
            "auditLogs": audit_count,
            "periodClosed": closed_count > 0,
            "checklistDone": checklist_done,
            "checklistTotal": checklist_total,
            "udiLabelPrints": udi_count,
        },
        "recentAudits": recent_audits.into_iter().map(|r| json!({
            "entityType": r.0, "entityId": r.1, "action": r.2, "actor": r.3, "createdAt": r.4,
        })).collect::<Vec<_>>(),
    })))
}
