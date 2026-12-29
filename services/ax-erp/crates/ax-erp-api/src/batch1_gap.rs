// Batch 1 Gap Closure: VX01 Customs Declarations (Landed Cost), MCE1 Procurement Analytics, VK11 Price Condition Tiers & Simulator

use axum::{
    extract::{Extension, Path, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use chrono::{DateTime, Utc};
use erp_core::{auth::Actor, AppError};
use serde::Deserialize;
use serde_json::{json, Value};
use sqlx::Row;
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/procurement/customs-declarations",
            get(list_customs_declarations).post(create_customs_declaration),
        )
        .route(
            "/procurement/customs-declarations/:id/status",
            post(update_customs_status),
        )
        .route("/procurement/analytics", get(get_procurement_analytics))
        .route(
            "/sales/price-conditions",
            get(list_price_conditions).post(create_price_condition),
        )
        .route("/sales/price-simulate", post(simulate_price))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyQuery {
    company_code: Option<String>,
    policy_id: Option<Uuid>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateCustomsReq {
    company_code: Option<String>,
    po_id: Option<Uuid>,
    declaration_no: Option<String>,
    bl_no: Option<String>,
    hs_code: String,
    origin_country: Option<String>,
    currency: Option<String>,
    cif_amount: f64,
    tariff_rate_pct: f64,
    freight_fee: Option<f64>,
    insurance_fee: Option<f64>,
    brokerage_fee: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCustomsStatusReq {
    status: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateConditionReq {
    price_policy_id: Uuid,
    min_qty: f64,
    discount_pct: f64,
    promo_code: Option<String>,
    priority: Option<i32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SimulatePriceReq {
    company_code: Option<String>,
    customer_id: Option<Uuid>,
    item_id: Uuid,
    qty: f64,
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

async fn list_customs_declarations(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows = sqlx::query(
        r#"
        SELECT d.id, d.company_code, d.po_id, po.po_no, d.declaration_no, d.bl_no,
               d.hs_code, d.origin_country, d.currency,
               d.cif_amount::float8 AS cif_amount, d.tariff_rate_pct::float8 AS tariff_rate_pct,
               d.duty_amount::float8 AS duty_amount, d.vat_amount::float8 AS vat_amount,
               d.freight_fee::float8 AS freight_fee, d.insurance_fee::float8 AS insurance_fee,
               d.brokerage_fee::float8 AS brokerage_fee, d.landed_cost::float8 AS landed_cost,
               d.status, d.declared_at, d.cleared_at
        FROM erp.customs_declarations d
        LEFT JOIN erp.purchase_orders po ON po.id = d.po_id
        WHERE d.company_code = $1
        ORDER BY d.declared_at DESC
        LIMIT 100
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            json!({
                "id": r.get::<Uuid, _>("id"),
                "companyCode": r.get::<String, _>("company_code"),
                "poId": r.get::<Option<Uuid>, _>("po_id"),
                "poNo": r.get::<Option<String>, _>("po_no"),
                "declarationNo": r.get::<String, _>("declaration_no"),
                "blNo": r.get::<Option<String>, _>("bl_no"),
                "hsCode": r.get::<String, _>("hs_code"),
                "originCountry": r.get::<String, _>("origin_country"),
                "currency": r.get::<String, _>("currency"),
                "cifAmount": r.get::<f64, _>("cif_amount"),
                "tariffRatePct": r.get::<f64, _>("tariff_rate_pct"),
                "dutyAmount": r.get::<f64, _>("duty_amount"),
                "vatAmount": r.get::<f64, _>("vat_amount"),
                "freightFee": r.get::<f64, _>("freight_fee"),
                "insuranceFee": r.get::<f64, _>("insurance_fee"),
                "brokerageFee": r.get::<f64, _>("brokerage_fee"),
                "landedCost": r.get::<f64, _>("landed_cost"),
                "status": r.get::<String, _>("status"),
                "declaredAt": r.get::<DateTime<Utc>, _>("declared_at"),
                "clearedAt": r.get::<Option<DateTime<Utc>>, _>("cleared_at"),
            })
        })
        .collect();

    Ok(Json(json!({ "items": items })))
}

async fn create_customs_declaration(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Json(req): Json<CreateCustomsReq>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    if req.hs_code.trim().is_empty() {
        return Err(AppError::bad_request("HS 코드 필수: hsCode는 비어 있을 수 없습니다."));
    }
    if req.cif_amount < 0.0 || req.tariff_rate_pct < 0.0 {
        return Err(AppError::bad_request("CIF 과세가격 및 관세율은 0 이상이어야 합니다."));
    }
    let cc = req.company_code.unwrap_or_else(|| "AX".to_string());
    let origin = req.origin_country.unwrap_or_else(|| "US".to_string()).to_uppercase();
    let currency = req.currency.unwrap_or_else(|| "USD".to_string()).to_uppercase();
    let freight = req.freight_fee.unwrap_or(0.0).max(0.0);
    let insurance = req.insurance_fee.unwrap_or(0.0).max(0.0);
    let brokerage = req.brokerage_fee.unwrap_or(0.0).max(0.0);

    let duty = round2(req.cif_amount * (req.tariff_rate_pct / 100.0));
    let vat = round2((req.cif_amount + duty) * 0.10);
    let landed = round2(req.cif_amount + duty + vat + freight + insurance + brokerage);

    let id = Uuid::now_v7();
    let decl_no = req
        .declaration_no
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("CD-{}-{}", Utc::now().format("%y%m%d"), &id.to_string()[..6].to_uppercase()));

    sqlx::query(
        r#"
        INSERT INTO erp.customs_declarations
          (id, company_code, po_id, declaration_no, bl_no, hs_code, origin_country, currency,
           cif_amount, tariff_rate_pct, duty_amount, vat_amount, freight_fee, insurance_fee,
           brokerage_fee, landed_cost, status)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'DECLARED')
        "#,
    )
    .bind(id)
    .bind(&cc)
    .bind(req.po_id)
    .bind(&decl_no)
    .bind(req.bl_no.as_deref())
    .bind(req.hs_code.trim())
    .bind(&origin)
    .bind(&currency)
    .bind(req.cif_amount)
    .bind(req.tariff_rate_pct)
    .bind(duty)
    .bind(vat)
    .bind(freight)
    .bind(insurance)
    .bind(brokerage)
    .bind(landed)
    .execute(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "customs_declarations",
        &id.to_string(),
        "CUSTOMS_DECLARED",
        None,
        Some(json!({ "declarationNo": decl_no, "hsCode": req.hs_code.trim(), "landedCost": landed })),
        Some(&actor.actor_id),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({
            "id": id,
            "declarationNo": decl_no,
            "dutyAmount": duty,
            "vatAmount": vat,
            "landedCost": landed,
            "status": "DECLARED",
        })),
    ))
}

async fn update_customs_status(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Path(id): Path<Uuid>,
    Json(req): Json<UpdateCustomsStatusReq>,
) -> Result<Json<Value>, AppError> {
    let next = req.status.trim().to_uppercase();
    if !["DECLARED", "INSPECTED", "CLEARED"].contains(&next.as_str()) {
        return Err(AppError::bad_request("status는 DECLARED, INSPECTED, CLEARED 중 하나여야 합니다."));
    }

    let row: Option<(String, String)> = sqlx::query_as(
        "SELECT company_code, status FROM erp.customs_declarations WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((cc, prev)) = row else {
        return Err(AppError::not_found("해당 통관 신고 건을 찾을 수 없습니다."));
    };

    sqlx::query(
        r#"
        UPDATE erp.customs_declarations
        SET status = $2,
            cleared_at = CASE WHEN $2 = 'CLEARED' THEN now() ELSE cleared_at END,
            updated_at = now()
        WHERE id = $1
        "#,
    )
    .bind(id)
    .bind(&next)
    .execute(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        &cc,
        "P01",
        "customs_declarations",
        &id.to_string(),
        "CUSTOMS_STATUS_UPDATED",
        Some(json!({ "status": prev })),
        Some(json!({ "status": next })),
        Some(&actor.actor_id),
    )
    .await;

    Ok(Json(json!({ "id": id, "status": next })))
}

async fn get_procurement_analytics(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());

    let vendor_rows: Vec<(String, String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT v.vendor_code, v.vendor_name,
               COUNT(DISTINCT po.id) AS po_count,
               COALESCE(SUM(pol.ordered_qty * pol.unit_price), 0)::float8 AS total_amount
        FROM erp.purchase_orders po
        JOIN erp.vendors v ON v.id = po.vendor_id
        LEFT JOIN erp.purchase_order_lines pol ON pol.purchase_order_id = po.id
        WHERE po.company_code = $1
        GROUP BY v.vendor_code, v.vendor_name
        ORDER BY total_amount DESC, po_count DESC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let currency_rows: Vec<(String, i64, f64)> = sqlx::query_as(
        r#"
        SELECT po.currency,
               COUNT(DISTINCT po.id) AS po_count,
               COALESCE(SUM(pol.ordered_qty * pol.unit_price), 0)::float8 AS total_amount
        FROM erp.purchase_orders po
        LEFT JOIN erp.purchase_order_lines pol ON pol.purchase_order_id = po.id
        WHERE po.company_code = $1
        GROUP BY po.currency
        ORDER BY total_amount DESC
        "#,
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let type_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT po_type, COUNT(*) FROM erp.purchase_orders WHERE company_code = $1 GROUP BY po_type ORDER BY po_type",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let pr_rows: Vec<(String, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*) FROM erp.purchase_requests WHERE company_code = $1 GROUP BY status ORDER BY status",
    )
    .bind(&cc)
    .fetch_all(&state.pool)
    .await?;

    let (avg_eval, eval_count): (Option<f64>, i64) = sqlx::query_as(
        r#"
        SELECT AVG(ve.total_score)::float8, COUNT(*)
        FROM erp.vendor_evaluations ve
        JOIN erp.vendors v ON v.id = ve.vendor_id
        WHERE v.company_code = $1
        "#,
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    let (decl_count, total_landed): (i64, f64) = sqlx::query_as(
        "SELECT COUNT(*), COALESCE(SUM(landed_cost), 0)::float8 FROM erp.customs_declarations WHERE company_code = $1",
    )
    .bind(&cc)
    .fetch_one(&state.pool)
    .await?;

    Ok(Json(json!({
        "companyCode": cc,
        "byVendor": vendor_rows.into_iter().map(|r| json!({
            "vendorCode": r.0, "vendorName": r.1, "poCount": r.2, "totalAmount": round2(r.3)
        })).collect::<Vec<_>>(),
        "byCurrency": currency_rows.into_iter().map(|r| json!({
            "currency": r.0, "poCount": r.1, "totalAmount": round2(r.2)
        })).collect::<Vec<_>>(),
        "byPoType": type_rows.into_iter().map(|r| json!({
            "poType": r.0, "count": r.1
        })).collect::<Vec<_>>(),
        "byPrStatus": pr_rows.into_iter().map(|r| json!({
            "status": r.0, "count": r.1
        })).collect::<Vec<_>>(),
        "avgVendorScore": round2(avg_eval.unwrap_or(0.0)),
        "vendorEvalCount": eval_count,
        "customsCount": decl_count,
        "totalLandedCost": round2(total_landed),
    })))
}

async fn list_price_conditions(
    State(state): State<AppState>,
    Query(q): Query<CompanyQuery>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let rows: Vec<(Uuid, Uuid, String, String, f64, f64, f64, Option<String>, i32, bool)> =
        sqlx::query_as(
            r#"
            SELECT c.id, c.price_policy_id, p.currency,
                   COALESCE(i.item_code, p.item_id::text) AS item_code,
                   p.unit_price::float8,
                   c.min_qty::float8, c.discount_pct::float8,
                   c.promo_code, c.priority, c.is_active
            FROM erp.price_condition_tiers c
            JOIN erp.price_policies p ON p.id = c.price_policy_id
            LEFT JOIN mdm.items i ON i.id = p.item_id
            WHERE p.company_code = $1
              AND ($2::uuid IS NULL OR c.price_policy_id = $2)
            ORDER BY c.priority ASC, c.min_qty DESC
            "#,
        )
        .bind(&cc)
        .bind(q.policy_id)
        .fetch_all(&state.pool)
        .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|r| {
            let net = round2(r.4 * (1.0 - r.6 / 100.0));
            json!({
                "id": r.0,
                "pricePolicyId": r.1,
                "currency": r.2,
                "itemCode": r.3,
                "baseUnitPrice": r.4,
                "minQty": r.5,
                "discountPct": r.6,
                "netUnitPrice": net,
                "promoCode": r.7,
                "priority": r.8,
                "isActive": r.9,
            })
        })
        .collect();

    Ok(Json(json!({ "items": items })))
}

async fn create_price_condition(
    State(state): State<AppState>,
    Extension(actor): Extension<Actor>,
    Json(req): Json<CreateConditionReq>,
) -> Result<(StatusCode, Json<Value>), AppError> {
    if req.min_qty < 0.0 || req.discount_pct < 0.0 || req.discount_pct > 100.0 {
        return Err(AppError::bad_request("minQty >= 0, 0 <= discountPct <= 100 이어야 합니다."));
    }
    let cc: Option<(String,)> =
        sqlx::query_as("SELECT company_code FROM erp.price_policies WHERE id = $1")
            .bind(req.price_policy_id)
            .fetch_optional(&state.pool)
            .await?;
    let Some((company_code,)) = cc else {
        return Err(AppError::not_found("해당 pricePolicyId를 찾을 수 없습니다."));
    };

    let id = Uuid::now_v7();
    let prio = req.priority.unwrap_or(10);
    sqlx::query(
        r#"
        INSERT INTO erp.price_condition_tiers (id, price_policy_id, min_qty, discount_pct, promo_code, priority, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, true)
        "#,
    )
    .bind(id)
    .bind(req.price_policy_id)
    .bind(req.min_qty)
    .bind(req.discount_pct)
    .bind(req.promo_code.as_deref())
    .bind(prio)
    .execute(&state.pool)
    .await?;

    write_audit_log(
        &state.pool,
        &company_code,
        "P01",
        "price_condition_tiers",
        &id.to_string(),
        "PRICE_CONDITION_CREATED",
        None,
        Some(json!({ "minQty": req.min_qty, "discountPct": req.discount_pct, "promoCode": req.promo_code })),
        Some(&actor.actor_id),
    )
    .await;

    Ok((
        StatusCode::CREATED,
        Json(json!({ "id": id, "minQty": req.min_qty, "discountPct": req.discount_pct })),
    ))
}

async fn simulate_price(
    State(state): State<AppState>,
    Json(req): Json<SimulatePriceReq>,
) -> Result<Json<Value>, AppError> {
    if req.qty <= 0.0 {
        return Err(AppError::bad_request("qty는 0보다 커야 합니다."));
    }
    let cc = req.company_code.unwrap_or_else(|| "AX".to_string());

    let policy: Option<(Uuid, f64, String)> = sqlx::query_as(
        r#"
        SELECT id, unit_price::float8, currency
        FROM erp.price_policies
        WHERE company_code = $1
          AND item_id = $2
          AND ($3::uuid IS NULL OR customer_id = $3 OR customer_id IS NULL)
        ORDER BY (CASE WHEN customer_id = $3 THEN 0 ELSE 1 END), valid_from DESC
        LIMIT 1
        "#,
    )
    .bind(&cc)
    .bind(req.item_id)
    .bind(req.customer_id)
    .fetch_optional(&state.pool)
    .await?;

    let Some((policy_id, base_price, currency)) = policy else {
        return Err(AppError::not_found("해당 조건에 일치하는 가격정책이 없습니다."));
    };

    let tier: Option<(f64, f64, Option<String>)> = sqlx::query_as(
        r#"
        SELECT min_qty::float8, discount_pct::float8, promo_code
        FROM erp.price_condition_tiers
        WHERE price_policy_id = $1
          AND is_active = true
          AND min_qty <= $2
        ORDER BY priority ASC, min_qty DESC, discount_pct DESC
        LIMIT 1
        "#,
    )
    .bind(policy_id)
    .bind(req.qty)
    .fetch_optional(&state.pool)
    .await?;

    let (applied_min_qty, discount_pct, promo_code) = tier.unwrap_or((0.0, 0.0, None));
    let net_unit_price = round2(base_price * (1.0 - discount_pct / 100.0));
    let line_total = round2(net_unit_price * req.qty);

    Ok(Json(json!({
        "pricePolicyId": policy_id,
        "currency": currency,
        "qty": req.qty,
        "baseUnitPrice": base_price,
        "appliedMinQty": applied_min_qty,
        "discountPct": discount_pct,
        "promoCode": promo_code,
        "netUnitPrice": net_unit_price,
        "lineTotal": line_total,
    })))
}
