use std::collections::HashMap;

use axum::{
    extract::State,
    routing::{get, post},
    Json, Router,
};
use erp_core::AppError;
use erp_domain::{
    dashboard::{
        classify_copilot_intent, compute_pass_rate_pct, compute_quality_rate_pct, CopilotAnswer,
        CopilotAskDto, CopilotBriefing, DashboardTrends, ExecutiveDashboard, InventoryDashboard,
        PilotAlert, PilotKpiSummary, ProductionControlTower, ScmControlTower, ShortageAlert,
        TrendPoint,
    },
    engineering_scm::compute_forecast_mape,
    inventory::is_lot_reconciliation_ok,
    production::compute_mrp_shortage,
};
use rust_decimal::Decimal;
use serde_json::json;
use sqlx::PgPool;
use uuid::Uuid;

use crate::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/dashboard/executive", get(executive_dashboard))
        .route("/dashboard/scm-control-tower", get(scm_control_tower))
        .route(
            "/dashboard/production-control-tower",
            get(production_control_tower),
        )
        .route("/dashboard/inventory", get(inventory_dashboard))
        .route("/dashboard/trends", get(dashboard_trends))
        .route("/pilot/alerts", get(pilot_alerts))
        .route("/pilot/kpi", get(pilot_kpi))
        .route("/copilot/briefing", get(copilot_briefing))
        .route("/copilot/ask", post(copilot_ask))
}

async fn load_executive(pool: &PgPool) -> Result<ExecutiveDashboard, AppError> {
    let (total_revenue,): (Decimal,) =
        sqlx::query_as("SELECT COALESCE(SUM(total_amount), 0) FROM erp.invoices")
            .fetch_one(pool)
            .await?;
    let (open_ar_amount,): (Decimal,) =
        sqlx::query_as("SELECT COALESCE(SUM(amount), 0) FROM erp.ar_entries WHERE status = 'OPEN'")
            .fetch_one(pool)
            .await?;
    let (open_ap_amount,): (Decimal,) =
        sqlx::query_as("SELECT COALESCE(SUM(amount), 0) FROM erp.ap_entries WHERE status = 'OPEN'")
            .fetch_one(pool)
            .await?;
    let (total_inventory_qty,): (Decimal,) =
        sqlx::query_as("SELECT COALESCE(SUM(qty_on_hand), 0) FROM erp.inventory")
            .fetch_one(pool)
            .await?;
    let (open_sales_orders,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.sales_orders WHERE status IN ('DRAFT', 'CONFIRMED', 'PARTIALLY_ISSUED')",
    )
    .fetch_one(pool)
    .await?;
    let (open_purchase_orders,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.purchase_orders WHERE status IN ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED')",
    )
    .fetch_one(pool)
    .await?;
    let (open_production_orders,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.production_orders WHERE status IN ('PLANNED', 'RELEASED', 'PARTIALLY_COMPLETED')",
    )
    .fetch_one(pool)
    .await?;
    let (total_inspections, pass_inspections): (i64, i64) = sqlx::query_as(
        "SELECT COUNT(*), COUNT(*) FILTER (WHERE verdict = 'PASS') FROM erp.quality_inspections",
    )
    .fetch_one(pool)
    .await?;
    let (open_capa_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.capa_actions WHERE status IN ('OPEN', 'IN_PROGRESS')")
            .fetch_one(pool)
            .await?;

    Ok(ExecutiveDashboard {
        total_revenue,
        open_ar_amount,
        open_ap_amount,
        total_inventory_qty,
        open_sales_orders,
        open_purchase_orders,
        open_production_orders,
        quality_pass_rate_pct: compute_pass_rate_pct(pass_inspections, total_inspections),
        open_capa_count,
    })
}

async fn load_scm(pool: &PgPool) -> Result<ScmControlTower, AppError> {
    let gross_rows: Vec<(Uuid, Decimal)> = sqlx::query_as(
        r#"
        SELECT b.component_item_id,
               COALESCE(SUM(GREATEST(po.planned_qty - po.completed_qty, 0) * b.qty_per), 0)
        FROM erp.production_orders po
        JOIN erp.bom_items b ON b.parent_item_id = po.item_id
        WHERE po.status IN ('PLANNED', 'RELEASED', 'PARTIALLY_COMPLETED')
        GROUP BY b.component_item_id
        "#,
    )
    .fetch_all(pool)
    .await?;

    let on_hand: HashMap<Uuid, Decimal> = sqlx::query_as::<_, (Uuid, Decimal)>(
        "SELECT item_id, COALESCE(SUM(qty_on_hand), 0) FROM erp.inventory GROUP BY item_id",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();

    let on_order: HashMap<Uuid, Decimal> = sqlx::query_as::<_, (Uuid, Decimal)>(
        r#"
        SELECT pol.item_id, COALESCE(SUM(GREATEST(pol.ordered_qty - pol.received_qty, 0)), 0)
        FROM erp.purchase_order_lines pol
        JOIN erp.purchase_orders po ON po.id = pol.purchase_order_id
        WHERE po.status IN ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED')
        GROUP BY pol.item_id
        "#,
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .collect();

    let mut shortages: Vec<ShortageAlert> = gross_rows
        .into_iter()
        .filter_map(|(comp_id, gross)| {
            let s = compute_mrp_shortage(
                gross,
                on_hand.get(&comp_id).copied().unwrap_or(Decimal::ZERO),
                on_order.get(&comp_id).copied().unwrap_or(Decimal::ZERO),
            );
            if s > Decimal::ZERO {
                Some(ShortageAlert {
                    component_item_id: comp_id,
                    shortage_qty: s,
                })
            } else {
                None
            }
        })
        .collect();
    shortages.sort_by(|a, b| b.shortage_qty.cmp(&a.shortage_qty));
    let shortage_item_count = shortages.len();
    shortages.truncate(10);

    let (overdue_open_po_count,): (i64,) = sqlx::query_as(
        r#"
        SELECT COUNT(*)
        FROM erp.purchase_orders
        WHERE status IN ('DRAFT', 'APPROVED', 'PARTIALLY_RECEIVED')
          AND expected_delivery_at IS NOT NULL
          AND expected_delivery_at < NOW()
        "#,
    )
    .fetch_one(pool)
    .await?;

    let pairs: Vec<(Decimal, Decimal)> = sqlx::query_as(
        "SELECT forecast_qty, actual_qty FROM erp.demand_forecasts WHERE actual_qty IS NOT NULL AND actual_qty > 0",
    )
    .fetch_all(pool)
    .await?;

    let risk_level = if shortage_item_count >= 5 || overdue_open_po_count >= 3 {
        "HIGH"
    } else if shortage_item_count > 0 || overdue_open_po_count > 0 {
        "MEDIUM"
    } else {
        "LOW"
    }
    .to_string();

    Ok(ScmControlTower {
        shortage_item_count,
        overdue_open_po_count,
        forecast_evaluated_count: pairs.len(),
        forecast_mape_pct: compute_forecast_mape(&pairs),
        risk_level,
        top_shortages: shortages,
    })
}

async fn load_production(pool: &PgPool) -> Result<ProductionControlTower, AppError> {
    let (planned_orders, released_orders, partially_completed_orders, completed_orders): (
        i64,
        i64,
        i64,
        i64,
    ) = sqlx::query_as(
        r#"
        SELECT
            COUNT(*) FILTER (WHERE status = 'PLANNED'),
            COUNT(*) FILTER (WHERE status = 'RELEASED'),
            COUNT(*) FILTER (WHERE status = 'PARTIALLY_COMPLETED'),
            COUNT(*) FILTER (WHERE status = 'COMPLETED')
        FROM erp.production_orders
        "#,
    )
    .fetch_one(pool)
    .await?;
    let (total_good_qty, total_scrap_qty): (Decimal, Decimal) = sqlx::query_as(
        "SELECT COALESCE(SUM(completed_qty), 0), COALESCE(SUM(scrap_qty), 0) FROM erp.production_orders",
    )
    .fetch_one(pool)
    .await?;
    let (open_rework_orders,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.rework_orders WHERE status = 'OPEN'")
            .fetch_one(pool)
            .await?;
    let (pending_mes_reviews,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.mes_completion_inbox WHERE review_status IN ('UNMATCHED', 'QTY_MISMATCH')",
    )
    .fetch_one(pool)
    .await?;

    Ok(ProductionControlTower {
        planned_orders,
        released_orders,
        partially_completed_orders,
        completed_orders,
        total_good_qty,
        total_scrap_qty,
        quality_rate_pct: compute_quality_rate_pct(total_good_qty, total_scrap_qty),
        open_rework_orders,
        pending_mes_reviews,
    })
}

async fn executive_dashboard(
    State(state): State<AppState>,
) -> Result<Json<ExecutiveDashboard>, AppError> {
    Ok(Json(load_executive(&state.pool).await?))
}

async fn scm_control_tower(
    State(state): State<AppState>,
) -> Result<Json<ScmControlTower>, AppError> {
    Ok(Json(load_scm(&state.pool).await?))
}

async fn production_control_tower(
    State(state): State<AppState>,
) -> Result<Json<ProductionControlTower>, AppError> {
    Ok(Json(load_production(&state.pool).await?))
}

async fn inventory_dashboard(
    State(state): State<AppState>,
) -> Result<Json<InventoryDashboard>, AppError> {
    let (warehouse_count, sku_count, total_qty_on_hand): (i64, i64, Decimal) = sqlx::query_as(
        "SELECT COUNT(DISTINCT warehouse_code), COUNT(DISTINCT item_id), COALESCE(SUM(qty_on_hand), 0) FROM erp.inventory",
    )
    .fetch_one(&state.pool)
    .await?;
    let (active_lot_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM erp.lots WHERE remaining_qty > 0")
            .fetch_one(&state.pool)
            .await?;
    let inv_rows: Vec<(String, Uuid, Decimal)> =
        sqlx::query_as("SELECT warehouse_code, item_id, qty_on_hand FROM erp.inventory")
            .fetch_all(&state.pool)
            .await?;
    let lot_sums: HashMap<(String, Uuid), Decimal> = sqlx::query_as::<_, (String, Uuid, Decimal)>(
        "SELECT warehouse_code, item_id, COALESCE(SUM(remaining_qty), 0) FROM erp.lots WHERE remaining_qty > 0 GROUP BY warehouse_code, item_id",
    )
    .fetch_all(&state.pool)
    .await?
    .into_iter()
    .map(|(w, i, s)| ((w, i), s))
    .collect();

    let inconsistent_lot_count = inv_rows
        .into_iter()
        .filter(|(w, i, on_hand)| {
            let active = lot_sums.get(&(w.clone(), *i)).copied().unwrap_or(Decimal::ZERO);
            !is_lot_reconciliation_ok(*on_hand, active)
        })
        .count();

    Ok(Json(InventoryDashboard {
        warehouse_count,
        sku_count,
        total_qty_on_hand,
        active_lot_count,
        inconsistent_lot_count,
    }))
}

async fn dashboard_trends(State(state): State<AppState>) -> Result<Json<DashboardTrends>, AppError> {
    let sales_rows: Vec<(String, Decimal)> = sqlx::query_as(
        r#"
        SELECT TO_CHAR(issued_at AT TIME ZONE 'UTC', 'YYYY-MM') AS period,
               COALESCE(SUM(total_amount), 0) AS total
        FROM erp.invoices
        GROUP BY period
        ORDER BY period ASC
        LIMIT 12
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    let inv_rows: Vec<(String, Decimal)> = sqlx::query_as(
        r#"
        SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS period,
               COALESCE(SUM(qty_delta), 0) AS total
        FROM erp.inventory_tx
        GROUP BY period
        ORDER BY period ASC
        LIMIT 12
        "#,
    )
    .fetch_all(&state.pool)
    .await?;

    Ok(Json(DashboardTrends {
        sales_trend: sales_rows
            .into_iter()
            .map(|(period, value)| TrendPoint { period, value })
            .collect(),
        inventory_movement_trend: inv_rows
            .into_iter()
            .map(|(period, value)| TrendPoint { period, value })
            .collect(),
    }))
}

async fn count_inconsistent_lots(pool: &PgPool) -> Result<(usize, usize), AppError> {
    let inv_rows: Vec<(String, Uuid, Decimal)> =
        sqlx::query_as("SELECT warehouse_code, item_id, qty_on_hand FROM erp.inventory")
            .fetch_all(pool)
            .await?;
    let total = inv_rows.len();
    let lot_sums: HashMap<(String, Uuid), Decimal> = sqlx::query_as::<_, (String, Uuid, Decimal)>(
        "SELECT warehouse_code, item_id, COALESCE(SUM(remaining_qty), 0) FROM erp.lots WHERE remaining_qty > 0 GROUP BY warehouse_code, item_id",
    )
    .fetch_all(pool)
    .await?
    .into_iter()
    .map(|(w, i, s)| ((w, i), s))
    .collect();
    let bad = inv_rows
        .into_iter()
        .filter(|(w, i, on_hand)| {
            let active = lot_sums.get(&(w.clone(), *i)).copied().unwrap_or(Decimal::ZERO);
            !is_lot_reconciliation_ok(*on_hand, active)
        })
        .count();
    Ok((total, bad))
}

async fn pilot_alerts(State(state): State<AppState>) -> Result<Json<Vec<PilotAlert>>, AppError> {
    let scm = load_scm(&state.pool).await?;
    let prod = load_production(&state.pool).await?;
    let (_, bad_lots) = count_inconsistent_lots(&state.pool).await?;

    let mut alerts = Vec::new();
    for s in scm.top_shortages {
        alerts.push(PilotAlert {
            severity: "HIGH".to_string(),
            category: "SCM".to_string(),
            message: format!("자재 부족 감지 (부족수량: {})", s.shortage_qty),
            ref_id: Some(s.component_item_id.to_string()),
        });
    }
    if scm.overdue_open_po_count > 0 {
        alerts.push(PilotAlert {
            severity: "MEDIUM".to_string(),
            category: "SCM".to_string(),
            message: format!("납기 지연 미입고 발주 {}건", scm.overdue_open_po_count),
            ref_id: None,
        });
    }
    let fail_rows: Vec<(Uuid, String)> = sqlx::query_as(
        "SELECT id, inspection_no FROM erp.quality_inspections WHERE verdict IN ('FAIL', 'HOLD') ORDER BY inspected_at DESC LIMIT 10",
    )
    .fetch_all(&state.pool)
    .await?;
    for (id, no) in fail_rows {
        alerts.push(PilotAlert {
            severity: "HIGH".to_string(),
            category: "QUALITY".to_string(),
            message: format!("품질 이상(FAIL/HOLD) 발생: {no}"),
            ref_id: Some(id.to_string()),
        });
    }
    if bad_lots > 0 {
        alerts.push(PilotAlert {
            severity: "HIGH".to_string(),
            category: "INVENTORY".to_string(),
            message: format!("LOT 재고 정합성 불일치 {}건", bad_lots),
            ref_id: None,
        });
    }
    if prod.pending_mes_reviews > 0 {
        alerts.push(PilotAlert {
            severity: "MEDIUM".to_string(),
            category: "MES".to_string(),
            message: format!("MES 완료실적 대사 대기 {}건", prod.pending_mes_reviews),
            ref_id: None,
        });
    }
    Ok(Json(alerts))
}

async fn pilot_kpi(State(state): State<AppState>) -> Result<Json<PilotKpiSummary>, AppError> {
    let exec = load_executive(&state.pool).await?;
    let scm = load_scm(&state.pool).await?;
    let prod = load_production(&state.pool).await?;
    let (total_inv, bad_lots) = count_inconsistent_lots(&state.pool).await?;
    let (quality_fail_count,): (i64,) = sqlx::query_as(
        "SELECT COUNT(*) FROM erp.quality_inspections WHERE verdict IN ('FAIL', 'HOLD')",
    )
    .fetch_one(&state.pool)
    .await?;

    let data_accuracy_pct = if total_inv == 0 {
        100.0
    } else {
        (((total_inv - bad_lots) as f64 / total_inv as f64) * 10000.0).round() / 100.0
    };
    let active_risk_count = scm.shortage_item_count
        + scm.overdue_open_po_count as usize
        + quality_fail_count as usize
        + bad_lots
        + prod.pending_mes_reviews as usize;

    Ok(Json(PilotKpiSummary {
        data_accuracy_pct,
        active_risk_count,
        open_capa_count: exec.open_capa_count,
        quality_fail_count,
        inconsistent_lot_count: bad_lots,
        pending_mes_reviews: prod.pending_mes_reviews,
        system_status: "HEALTHY".to_string(),
    }))
}

async fn copilot_briefing(
    State(state): State<AppState>,
) -> Result<Json<CopilotBriefing>, AppError> {
    let exec = load_executive(&state.pool).await?;
    let scm = load_scm(&state.pool).await?;
    let prod = load_production(&state.pool).await?;

    let mut risks = Vec::new();
    if scm.shortage_item_count > 0 {
        risks.push(format!("자재 부족 품목 {}건 발생", scm.shortage_item_count));
    }
    if scm.overdue_open_po_count > 0 {
        risks.push(format!("납기 지연 미입고 발주 {}건", scm.overdue_open_po_count));
    }
    if exec.open_capa_count > 0 {
        risks.push(format!("미완료 품질 CAPA {}건", exec.open_capa_count));
    }
    if prod.pending_mes_reviews > 0 {
        risks.push(format!("MES 완료실적 대사 대기 {}건", prod.pending_mes_reviews));
    }

    let summary = format!(
        "누적 매출 {}, 미수 AR {}, 미지급 AP {}, 재고 합계 {} / 진행중 수주 {}건·발주 {}건·생산오더 {}건 (공급망 리스크: {}).",
        exec.total_revenue,
        exec.open_ar_amount,
        exec.open_ap_amount,
        exec.total_inventory_qty,
        exec.open_sales_orders,
        exec.open_purchase_orders,
        exec.open_production_orders,
        scm.risk_level
    );

    Ok(Json(CopilotBriefing {
        mode: "rule-based-v1".to_string(),
        summary,
        risks,
        executive: exec,
        scm,
        production: prod,
    }))
}

async fn try_gemini_reply(state: &AppState, prompt: &str) -> Option<String> {
    if state.copilot_mode != "gemini" {
        return None;
    }
    let key = state.gemini_api_key.as_deref()?;
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{}:generateContent",
        state.gemini_model
    );
    let body = json!({
        "contents": [{ "parts": [{ "text": prompt }] }]
    });
    let resp = state
        .http
        .post(url)
        .header("x-goog-api-key", key)
        .json(&body)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        tracing::warn!(status = %resp.status(), "Gemini API returned non-2xx; falling back to rule-based-v1");
        return None;
    }
    let json_val: serde_json::Value = resp.json().await.ok()?;
    json_val
        .pointer("/candidates/0/content/parts/0/text")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

async fn copilot_ask(
    State(state): State<AppState>,
    Json(dto): Json<CopilotAskDto>,
) -> Result<Json<CopilotAnswer>, AppError> {
    let intent = classify_copilot_intent(&dto.question);
    let exec = load_executive(&state.pool).await?;
    let scm = load_scm(&state.pool).await?;
    let prod = load_production(&state.pool).await?;

    let (rule_answer, facts) = match intent {
        "SALES" => (
            format!(
                "누적 매출은 {}이며, 진행 중인 수주는 {}건입니다.",
                exec.total_revenue, exec.open_sales_orders
            ),
            json!({ "totalRevenue": exec.total_revenue, "openSalesOrders": exec.open_sales_orders }),
        ),
        "INVENTORY" => (
            format!("현재 전 창고 재고 수량 합계는 {}입니다.", exec.total_inventory_qty),
            json!({ "totalInventoryQty": exec.total_inventory_qty }),
        ),
        "SCM_RISK" => (
            format!(
                "공급망 리스크 등급은 {}이며, 부족 자재 {}건·납기 지연 발주 {}건입니다.",
                scm.risk_level, scm.shortage_item_count, scm.overdue_open_po_count
            ),
            json!(scm),
        ),
        "PRODUCTION" => (
            format!(
                "진행 중 생산오더 {}건, 누적 양품 {}, 불량 {}, 양품률 {:?}%입니다.",
                exec.open_production_orders,
                prod.total_good_qty,
                prod.total_scrap_qty,
                prod.quality_rate_pct
            ),
            json!(prod),
        ),
        "QUALITY" => (
            format!(
                "품질 검사 합격률 {:?}%, 미완료 CAPA {}건입니다.",
                exec.quality_pass_rate_pct, exec.open_capa_count
            ),
            json!({ "qualityPassRatePct": exec.quality_pass_rate_pct, "openCapaCount": exec.open_capa_count }),
        ),
        "FINANCE" => (
            format!(
                "미수 매출채권(AR) {}, 미지급 매입채무(AP) {}입니다.",
                exec.open_ar_amount, exec.open_ap_amount
            ),
            json!({ "openArAmount": exec.open_ar_amount, "openApAmount": exec.open_ap_amount }),
        ),
        _ => (
            format!(
                "누적 매출 {}, 미수 AR {}, 재고 {}, 공급망 리스크 {} 상태입니다.",
                exec.total_revenue, exec.open_ar_amount, exec.total_inventory_qty, scm.risk_level
            ),
            json!({ "executive": exec, "scmRiskLevel": scm.risk_level }),
        ),
    };

    let prompt = format!(
        "당신은 AX-ERP AI Copilot입니다. 아래 실데이터 근거만 사용하여 한국어로 3문장 이내 간결하게 답하세요.\n질문: {}\n근거 데이터: {}",
        dto.question, facts
    );
    let (mode, answer) = match try_gemini_reply(&state, &prompt).await {
        Some(text) => (format!("gemini:{}", state.gemini_model), text),
        None => ("rule-based-v1".to_string(), rule_answer),
    };

    Ok(Json(CopilotAnswer {
        mode,
        intent: intent.to_string(),
        answer,
        supporting_facts: facts,
    }))
}
