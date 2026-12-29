// Wave AW (SAP S/4HANA): Document Code Rules Next-Sequence Preview
// Wave AX (Younglimwon K-System Ace): Item Gross Margin (GM%) Analysis
// Wave AZ (Bizentro UniERP): Multi-country Tax Code Default Seed (KR/US/JP/VN)

use axum::{
    extract::{Extension, Query, State},
    routing::{get, post},
    Json, Router,
};
use erp_core::{auth::Actor, format_code, AppError};
use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

use crate::{platform_ext::write_audit_log, AppState};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/system/code-rules-preview", get(code_rules_preview))
        .route("/finance/gross-margin", get(gross_margin))
        .route("/finance/tax-codes/seed-defaults", post(seed_default_tax_codes))
}

async fn code_rules_preview(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, String, i64)> = sqlx::query_as(
        "SELECT entity, pattern, last_seq FROM erp.code_rules ORDER BY entity ASC",
    )
    .fetch_all(&state.pool)
    .await?;

    let items: Vec<Value> = rows
        .into_iter()
        .map(|(entity, pattern, last_seq)| {
            let next_seq = last_seq + 1;
            let preview = format_code(&pattern, next_seq);
            json!({
                "entity": entity,
                "pattern": pattern,
                "lastSeq": last_seq,
                "nextSeq": next_seq,
                "nextCodePreview": preview,
            })
        })
        .collect();

    Ok(Json(json!({
        "count": items.len(),
        "items": items,
    })))
}

async fn gross_margin(State(state): State<AppState>) -> Result<Json<Value>, AppError> {
    let rows: Vec<(String, Decimal, Decimal, Decimal)> = sqlx::query_as(
        r#"
        SELECT COALESCE(ir.item_code, il.item_id::text) AS item_code,
               COALESCE(SUM(il.quantity), 0) AS qty,
               COALESCE(SUM(il.amount), 0) AS revenue,
               COALESCE(SUM(il.quantity * COALESCE((
                   SELECT cs.total_std_cost FROM erp.cost_std cs
                   WHERE cs.item_id = il.item_id
                   ORDER BY cs.created_at DESC LIMIT 1
               ), 0)), 0) AS std_cost
        FROM erp.invoice_lines il
        LEFT JOIN erp.item_references ir ON ir.item_id = il.item_id
        GROUP BY ir.item_code, il.item_id
        ORDER BY revenue DESC
        LIMIT 50
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let mut total_rev = Decimal::ZERO;
    let mut total_cost = Decimal::ZERO;
    let items: Vec<Value> = rows
        .into_iter()
        .map(|(item_code, qty, rev, cost)| {
            let gp = (rev - cost).round_dp(2);
            let gm_pct = if rev > Decimal::ZERO {
                ((gp / rev) * Decimal::from(100)).round_dp(2)
            } else {
                Decimal::ZERO
            };
            total_rev += rev;
            total_cost += cost;
            json!({
                "itemCode": item_code,
                "qty": qty.round_dp(2),
                "revenue": rev.round_dp(2),
                "stdCost": cost.round_dp(2),
                "grossProfit": gp,
                "grossMarginPct": gm_pct,
            })
        })
        .collect();

    let total_gp = (total_rev - total_cost).round_dp(2);
    let total_gm = if total_rev > Decimal::ZERO {
        ((total_gp / total_rev) * Decimal::from(100)).round_dp(2)
    } else {
        Decimal::ZERO
    };

    Ok(Json(json!({
        "totalRevenue": total_rev.round_dp(2),
        "totalCost": total_cost.round_dp(2),
        "totalGrossProfit": total_gp,
        "totalGrossMarginPct": total_gm,
        "balanced": (total_rev - total_cost).round_dp(2) == total_gp,
        "items": items,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeedTaxDto {
    company_code: Option<String>,
}

async fn seed_default_tax_codes(
    State(state): State<AppState>,
    actor: Option<Extension<Actor>>,
    Query(q): Query<SeedTaxDto>,
) -> Result<Json<Value>, AppError> {
    let cc = q.company_code.unwrap_or_else(|| "AX".to_string());
    let defaults = [
        ("KR_VAT_10", "KR", Decimal::new(1000, 2), "국내 일반과세 부가세 10%"),
        ("US_SALES_8", "US", Decimal::new(800, 2), "미국 주 판매세 예시 8%"),
        ("JP_CT_10", "JP", Decimal::new(1000, 2), "일본 소비세 10%"),
        ("VN_VAT_8", "VN", Decimal::new(800, 2), "베트남 부가세 8%"),
    ];
    let mut inserted = 0u64;
    for (code, country, rate, desc) in defaults {
        let res = sqlx::query(
            r#"
            INSERT INTO erp.tax_code_mappings (id, company_code, tax_code, country_code, rate_pct, description)
            VALUES ($1,$2,$3,$4,$5,$6)
            ON CONFLICT (company_code, tax_code) DO NOTHING
            "#,
        )
        .bind(Uuid::now_v7())
        .bind(&cc)
        .bind(code)
        .bind(country)
        .bind(rate)
        .bind(desc)
        .execute(&state.pool)
        .await?;
        inserted += res.rows_affected();
    }

    let actor_sub = actor.as_ref().map(|Extension(a)| a.actor_id.as_str());
    write_audit_log(
        &state.pool, &cc, "P01", "tax_code_mappings", "SEED_4COUNTRIES", "SEEDED", None,
        Some(json!({"inserted": inserted})), actor_sub,
    ).await;

    Ok(Json(json!({
        "companyCode": cc,
        "inserted": inserted,
        "countries": ["KR", "US", "JP", "VN"],
    })))
}
