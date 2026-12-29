use rust_decimal::prelude::ToPrimitive;
use rust_decimal::Decimal;
use serde::{Deserialize, Serialize};

/// Computes yield / quality rate (%) = good / (good + scrap) * 100.
/// Returns None if total produced qty is 0.
pub fn compute_quality_rate_pct(good_qty: Decimal, scrap_qty: Decimal) -> Option<f64> {
    let total = good_qty + scrap_qty;
    if total <= Decimal::ZERO {
        return None;
    }
    let g = good_qty.to_f64()?;
    let t = total.to_f64()?;
    Some(((g / t) * 10000.0).round() / 100.0)
}

/// Computes quality inspection pass rate (%) = pass_count / total_count * 100.
pub fn compute_pass_rate_pct(pass_count: i64, total_count: i64) -> Option<f64> {
    if total_count <= 0 {
        return None;
    }
    Some(((pass_count as f64 / total_count as f64) * 10000.0).round() / 100.0)
}

/// Classifies the user's Korean/English copilot query into a deterministic data topic.
pub fn classify_copilot_intent(question: &str) -> &'static str {
    let q = question.to_ascii_lowercase();
    if q.contains("매출") || q.contains("수주") || q.contains("송장") || q.contains("revenue") || q.contains("sales") {
        "SALES"
    } else if q.contains("재고") || q.contains("lot") || q.contains("창고") || q.contains("inventory") {
        "INVENTORY"
    } else if q.contains("부족") || q.contains("자재") || q.contains("mrp") || q.contains("공급") || q.contains("scm") || q.contains("위험") || q.contains("risk") {
        "SCM_RISK"
    } else if q.contains("생산") || q.contains("oee") || q.contains("양품") || q.contains("불량") || q.contains("재작업") || q.contains("production") {
        "PRODUCTION"
    } else if q.contains("품질") || q.contains("검사") || q.contains("capa") || q.contains("quality") {
        "QUALITY"
    } else if q.contains("채권") || q.contains("채무") || q.contains("미수") || q.contains("미지급") || q.contains("재무") || q.contains("ar") || q.contains("ap") || q.contains("finance") {
        "FINANCE"
    } else {
        "BRIEFING"
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutiveDashboard {
    pub total_revenue: Decimal,
    pub open_ar_amount: Decimal,
    pub open_ap_amount: Decimal,
    pub total_inventory_qty: Decimal,
    pub open_sales_orders: i64,
    pub open_purchase_orders: i64,
    pub open_production_orders: i64,
    pub quality_pass_rate_pct: Option<f64>,
    pub open_capa_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScmControlTower {
    pub shortage_item_count: usize,
    pub overdue_open_po_count: i64,
    pub forecast_evaluated_count: usize,
    pub forecast_mape_pct: Option<f64>,
    pub risk_level: String,
    pub top_shortages: Vec<ShortageAlert>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortageAlert {
    pub component_item_id: uuid::Uuid,
    pub shortage_qty: Decimal,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionControlTower {
    pub planned_orders: i64,
    pub released_orders: i64,
    pub partially_completed_orders: i64,
    pub completed_orders: i64,
    pub total_good_qty: Decimal,
    pub total_scrap_qty: Decimal,
    pub quality_rate_pct: Option<f64>,
    pub open_rework_orders: i64,
    pub pending_mes_reviews: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryDashboard {
    pub warehouse_count: i64,
    pub sku_count: i64,
    pub total_qty_on_hand: Decimal,
    pub active_lot_count: i64,
    pub inconsistent_lot_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendPoint {
    pub period: String,
    pub value: Decimal,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardTrends {
    pub sales_trend: Vec<TrendPoint>,
    pub inventory_movement_trend: Vec<TrendPoint>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotAlert {
    pub severity: String, // HIGH | MEDIUM
    pub category: String, // SCM | QUALITY | INVENTORY | MES
    pub message: String,
    pub ref_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PilotKpiSummary {
    pub data_accuracy_pct: f64,
    pub active_risk_count: usize,
    pub open_capa_count: i64,
    pub quality_fail_count: i64,
    pub inconsistent_lot_count: usize,
    pub pending_mes_reviews: i64,
    pub system_status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotBriefing {
    pub mode: String,
    pub summary: String,
    pub risks: Vec<String>,
    pub executive: ExecutiveDashboard,
    pub scm: ScmControlTower,
    pub production: ProductionControlTower,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotAskDto {
    pub question: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotAnswer {
    pub mode: String,
    pub intent: String,
    pub answer: String,
    pub supporting_facts: serde_json::Value,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::str::FromStr;

    #[test]
    fn rate_calculations_handle_zero_safely() {
        let d90 = Decimal::from_str("90").unwrap();
        let d10 = Decimal::from_str("10").unwrap();
        assert_eq!(compute_quality_rate_pct(d90, d10), Some(90.0));
        assert_eq!(compute_quality_rate_pct(Decimal::ZERO, Decimal::ZERO), None);
        assert_eq!(compute_pass_rate_pct(19, 20), Some(95.0));
        assert_eq!(compute_pass_rate_pct(0, 0), None);
    }

    #[test]
    fn copilot_intent_classification() {
        assert_eq!(classify_copilot_intent("이번 달 매출 현황 알려줘"), "SALES");
        assert_eq!(classify_copilot_intent("부족 자재 리스크 요약"), "SCM_RISK");
        assert_eq!(classify_copilot_intent("라인 OEE 양품률 어때?"), "PRODUCTION");
        assert_eq!(classify_copilot_intent("재고 LOT 현황"), "INVENTORY");
        assert_eq!(classify_copilot_intent("미수금 AR 얼마야"), "FINANCE");
        assert_eq!(classify_copilot_intent("오늘 브리핑"), "BRIEFING");
    }
}
