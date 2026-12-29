// Batch 2 Gap Closure:
// - UD01 UDI Compliance (GS1 AI parser, expiry D-day alerts, regulator summary)
// - MD61 S&OP Forecast Accuracy (MAPE / Attainment %, forecast upsert)
// - ME2O Subcontract Lifecycle (ISSUED -> RECEIVED -> SETTLED with audit log)

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, NaiveDate, Utc};
use erp_core::{auth::Actor, AppError};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/quality/udi-compliance", get(get_udi_compliance))
        .route("/quality/udi-parse", post(parse_gs1_udi))
        .route("/scm/sop-accuracy", get(get_sop_accuracy))
        .route("/scm/sop-forecasts", post(upsert_demand_forecast))
        .route(
            "/production/subcontracts/:id/status",
            post(update_subcontract_status),
        )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseUdiReq {
    gs1_string: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertForecastReq {
    company_code: Option<String>,
    item_id: Uuid,
    period_key: String,
    forecast_qty: f64,
    actual_qty: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateSubStatusReq {
    status: String,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn parse_ai_map(raw: &str) -> (Option<String>, Option<String>, Option<String>, Option<String>) {
    let mut di = None;
    let mut exp = None;
    let mut lot = None;
    let mut serial = None;

    let mut i = 0;
    let bytes = raw.as_bytes();
    while i < bytes.len() {
        if bytes[i] == b'(' {
            if let Some(rel_end) = raw[i + 1..].find(')') {
                let ai = &raw[i + 1..i + 1 + rel_end];
                let val_start = i + 2 + rel_end;
                let val_end = raw[val_start..]
                    .find('(')
                    .map(|p| val_start + p)
                    .unwrap_or(raw.len());
                let val = raw[val_start..val_end].trim().to_string();
                match ai {
                    "01" => di = Some(val),
                    "17" => exp = Some(val),
                    "10" => lot = Some(val),
                    "21" => serial = Some(val),
                    _ => {}
                }
                i = val_end;
                continue;
            }
        }
        i += 1;
    }
    (di, exp, lot, serial)
}

async fn parse_gs1_udi(Json(req): Json<ParseUdiReq>) -> Result<Json<Value>, AppError> {
    let s = req.gs1_string.trim();
    if s.is_empty() {
        return Err(AppError::bad_request("gs1String은 비어 있을 수 없습니다."));
    }
    let (di, exp_raw, lot, serial) = parse_ai_map(s);
    let exp_iso = exp_raw.as_deref().and_then(|d| {
        if d.len() == 6 {
            let yy: i32 = d[0..2].parse().ok()?;
            let mm: u32 = d[2..4].parse().ok()?;
            let dd: u32 = d[4..6].parse().ok()?;
            NaiveDate::from_ymd_opt(2000 + yy, mm, dd).map(|dt| dt.format("%Y-%m-%d").to_string())
        } else {
            None
        }
    });
    let valid_di = di
        .as_deref()
        .map(|v| (v.len() == 14 || v.len() == 13) && v.chars().all(|c| c.is_ascii_digit()))
        .unwrap_or(false);

    Ok(Json(json!({
        "raw": s,
        "udiDi": di,
        "validDi": valid_di,
        "expiryRaw": exp_raw,
        "expiryDate": exp_iso,
        "lotNo": lot,
        "serialNo": serial,
    })))
}

async fn get_udi_compliance(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(
        Uuid,
        String,
        Option<String>,
        Option<String>,
        String,
        String,
        Option<String>,
        Option<DateTime<Utc>>,
    )> = sqlx::query_as(
        r#"
        SELECT u.id, COALESCE(i.item_code, u.item_id::text), u.serial_no, u.lot_no,
               u.authority, u.udi_di, u.udi_pi, u.expires_at
        FROM erp.udi_records u
        LEFT JOIN mdm.items i ON i.id = u.item_id
        WHERE u.company_code = $1
        ORDER BY u.expires_at ASC NULLS LAST, u.created_at DESC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let now = Utc::now();
    let mut expired = 0i64;
    let mut warning = 0i64;
    let mut ok = 0i64;
    let mut by_auth: std::collections::BTreeMap<String, i64> = std::collections::BTreeMap::new();

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            *by_auth.entry(r.4.clone()).or_insert(0) += 1;
            let days_left = r.7.map(|exp| (exp - now).num_days());
            let expiry_status = match days_left {
                Some(d) if d < 0 => {
                    expired += 1;
                    "EXPIRED"
                }
                Some(d) if d <= 90 => {
                    warning += 1;
                    "EXPIRING_SOON"
                }
                _ => {
                    ok += 1;
                    "VALID"
                }
            };
            json!({
                "id": r.0,
                "itemCode": r.1,
                "serialNo": r.2,
                "lotNo": r.3,
                "authority": r.4,
                "udiDi": r.5,
                "udiPi": r.6,
                "expiresAt": r.7,
                "daysLeft": days_left,
                "expiryStatus": expiry_status,
            })
        })
        .collect();

    Ok(Json(json!({
        "companyCode": cc,
        "summary": {
            "total": items.len(),
            "valid": ok,
            "expiringSoon": warning,
            "expired": expired,
            "byAuthority": by_auth,
        },
        "items": items,
    })))
}

async fn get_sop_accuracy(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(Uuid, String, String, String, f64, Option<f64>)> = sqlx::query_as(
        r#"
        SELECT f.id, f.forecast_no, f.period_key,
               COALESCE(i.item_code, f.item_id::text) AS item_code,
               f.forecast_qty::float8, f.actual_qty::float8
        FROM erp.demand_forecasts f
        LEFT JOIN mdm.items i ON i.id = f.item_id
        WHERE f.company_code = $1
        ORDER BY f.period_key DESC, f.forecast_no ASC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let mut mape_sum = 0.0;
    let mut mape_cnt = 0i64;
    let mut total_fc = 0.0;
    let mut total_act = 0.0;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            total_fc += r.4;
            let gap = r.5.map(|act| round2(act - r.4));
            let attainment = r.5.and_then(|act| {
                total_act += act;
                if r.4 > 0.0 {
                    Some(round2((act / r.4) * 100.0))
                } else {
                    None
                }
            });
            let ape = r.5.and_then(|act| {
                if act > 0.0 {
                    let e = ((act - r.4).abs() / act) * 100.0;
                    mape_sum += e;
                    mape_cnt += 1;
                    Some(round2(e))
                } else {
                    None
                }
            });
            json!({
                "id": r.0,
                "forecastNo": r.1,
                "periodKey": r.2,
                "itemCode": r.3,
                "forecastQty": r.4,
                "actualQty": r.5,
                "varianceQty": gap,
                "attainmentPct": attainment,
                "apePct": ape,
            })
        })
        .collect();

    let mape = if mape_cnt > 0 {
        round2(mape_sum / mape_cnt as f64)
    } else {
        0.0
    };

    Ok(Json(json!({
        "companyCode": cc,
        "mapePct": mape,
        "evaluatedCount": mape_cnt,
        "totalForecastQty": round2(total_fc),
        "totalActualQty": round2(total_act),
        "items": items,
    })))
}

async fn upsert_demand_forecast(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Json(req): Json<UpsertForecastReq>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    if req.forecast_qty < 0.0 || req.period_key.trim().len() != 7 {
        return Err(AppError::bad_request(
            "periodKey(YYYY-MM) 및 forecastQty >= 0을 확인하세요.",
        ));
    }
    let cc = req.company_code.unwrap_or_else(|| "AX".to_string());
    let id = Uuid::now_v7();
    let fc_no = format!(
        "FC-{}-{}-{}",
        cc,
        req.period_key.replace('-', ""),
        &id.to_string()[..4].to_uppercase()
    );

    sqlx::query(
        r#"
        INSERT INTO erp.demand_forecasts (id, forecast_no, item_id, company_code, period_key, forecast_qty, actual_qty)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(id)
    .bind(&fc_no)
    .bind(req.item_id)
    .bind(&cc)
    .bind(req.period_key.trim())
    .bind(req.forecast_qty)
    .bind(req.actual_qty)
    .execute(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "demand_forecasts",
        &id.to_string(),
        "FORECAST_CREATED",
        None,
        Some(json!({ "forecastNo": fc_no, "periodKey": req.period_key, "forecastQty": req.forecast_qty })),
        Some(&actor.actor_id),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": id, "forecastNo": fc_no })),
    ))
}

async fn update_subcontract_status(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateSubStatusReq>,
) -> Result<Json<Value>, AppError> {
    let next = req.status.trim().to_uppercase();
    if !["ISSUED", "RECEIVED", "SETTLED"].contains(&next.as_str()) {
        return Err(AppError::bad_request(
            "status는 ISSUED, RECEIVED, SETTLED 중 하나여야 합니다.",
        ));
    }

    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT company_code, status FROM erp.subcontract_orders WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((cc, prev)) = row else {
        return Err(AppError::not_found("해당 외주 오더를 찾을 수 없습니다."));
    };

    sqlx::query("UPDATE erp.subcontract_orders SET status = $2 WHERE id = $1")
        .bind(id)
        .bind(&next)
        .execute(&state.pool)
        .await?;

    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "subcontract_orders",
        &id.to_string(),
        "SUBCONTRACT_STATUS_UPDATED",
        Some(json!({ "status": prev })),
        Some(json!({ "status": next })),
        Some(&actor.actor_id),
    )
    .await;

    Ok(Json(json!({ "id": id, "status": next })))
}
