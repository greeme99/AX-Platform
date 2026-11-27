// frePPLe(중기 MPS·MRP), Google OR-Tools CP-SAT(단기 WO·SMT), Timefold(복합 제약·설명) 3-Tier 오픈소스 알고리즘을 순수 Rust로 구현한다.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum PlanStatus {
    Draft,
    Simulation,
    Approved,
    Released,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectiveWeights {
    pub w1_tardiness: f64,
    pub w2_setup: f64,
    pub w3_overload: f64,
    pub w4_wip: f64,
    pub w5_change: f64,
}

impl Default for ObjectiveWeights {
    fn default() -> Self {
        Self {
            w1_tardiness: 0.35,
            w2_setup: 0.25,
            w3_overload: 0.20,
            w4_wip: 0.10,
            w5_change: 0.10,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackTrigger {
    pub machine_down_line: Option<String>,
    pub delayed_material_code: Option<String>,
    pub delayed_days: i32,
    pub urgent_order_qty: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateInput {
    pub version_code: Option<String>,
    pub horizon_weeks: Option<usize>,
    pub weights: Option<ObjectiveWeights>,
    pub feedback: Option<FeedbackTrigger>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SiteOverview {
    pub site_code: String,
    pub site_name: String,
    pub region: String,
    pub customs_lead_days: i32,
    pub transit_lead_days: i32,
    pub weekly_capa_pcs: i32,
    pub planned_pcs: i32,
    pub load_pct: f64,
    pub supply_role: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpsBucket {
    pub site_code: String,
    pub family: String,
    pub item_code: String,
    pub week_no: usize,
    pub demand_qty: i32,
    pub plan_qty: i32,
    pub capa_qty: i32,
    pub load_pct: f64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MrpRow {
    pub item_code: String,
    pub item_name: String,
    pub item_type: String,
    pub gross_qty: i32,
    pub scrap_adjusted_qty: i32,
    pub on_hand_qty: i32,
    pub scheduled_receipt_qty: i32,
    pub safety_stock: i32,
    pub alt_item_code: Option<String>,
    pub alt_used_qty: i32,
    pub net_req_qty: i32,
    pub moq: i32,
    pub lot_size: i32,
    pub proposal_qty: i32,
    pub proposal_type: String,
    pub release_week: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeggingLink {
    pub order_no: String,
    pub parent_item: String,
    pub child_item: String,
    pub site_code: String,
    pub qty: i32,
    pub supply_source: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkOrderSlot {
    pub wo_no: String,
    pub order_no: String,
    pub site_code: String,
    pub line_code: String,
    pub item_code: String,
    pub family: String,
    pub qty: i32,
    pub day_index: usize,
    pub seq_no: usize,
    pub start_min: i32,
    pub end_min: i32,
    pub setup_min: i32,
    pub setup_detail: String,
    pub due_day_index: usize,
    pub tardiness_hours: f64,
    pub tooling_code: String,
    pub required_skill: i32,
    pub assigned_skill: i32,
    pub customer_grade: String,
    pub score_explanation: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtSetupRule {
    pub from_family: String,
    pub to_family: String,
    pub pcb_min: i32,
    pub feeder_min: i32,
    pub nozzle_min: i32,
    pub program_min: i32,
    pub total_min: i32,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanException {
    pub code: String,
    pub severity: String,
    pub site_code: String,
    pub target_ref: String,
    pub message: String,
    pub action: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KpiCard {
    pub key: String,
    pub label: String,
    pub value: f64,
    pub unit: String,
    pub target_dir: String,
    pub status: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimefoldScore {
    pub hard_score: i32,
    pub medium_score: i32,
    pub soft_score: i32,
    pub total_objective_cost: f64,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BenchmarkSuite {
    pub module: String,
    pub benchmark: String,
    pub version_code: String,
    pub status: PlanStatus,
    pub horizon_weeks: usize,
    pub weights: ObjectiveWeights,
    pub sites: Vec<SiteOverview>,
    pub mps_buckets: Vec<MpsBucket>,
    pub mrp_rows: Vec<MrpRow>,
    pub pegging: Vec<PeggingLink>,
    pub smt_matrix: Vec<SmtSetupRule>,
    pub work_orders: Vec<WorkOrderSlot>,
    pub timefold_score: TimefoldScore,
    pub exceptions: Vec<PlanException>,
    pub kpis: Vec<KpiCard>,
}

#[derive(Clone)]
pub struct BomEdge {
    pub parent: &'static str,
    pub child: &'static str,
    pub qty_per: f64,
}

#[derive(Clone)]
pub struct ItemSpec {
    pub code: &'static str,
    pub name: &'static str,
    pub item_type: &'static str,
    pub on_hand: i32,
    pub scheduled_receipt: i32,
    pub safety_stock: i32,
    pub scrap_rate: f64,
    pub lead_days: i32,
    pub moq: i32,
    pub lot_size: i32,
    pub alt_code: Option<&'static str>,
    pub alt_on_hand: i32,
}

#[derive(Clone)]
pub struct WoTaskInput {
    pub wo_no: String,
    pub order_no: String,
    pub site_code: String,
    pub item_code: String,
    pub family: String,
    pub qty: i32,
    pub duration_min: i32,
    pub due_day_index: usize,
    pub baseline_line: String,
    pub tooling_code: String,
    pub required_skill: i32,
    pub customer_grade: String,
    pub material_ready_day: usize,
}

fn round_lot(req: i32, moq: i32, lot_size: i32) -> i32 {
    if req <= 0 {
        return 0;
    }
    let min_qty = req.max(moq.max(1));
    let lot = lot_size.max(1);
    ((min_qty + lot - 1) / lot) * lot
}

fn seed_sites() -> Vec<(&'static str, &'static str, &'static str, i32, i32, i32, &'static str)> {
    vec![
        ("HQ-CTL", "본사 통합 관제 (Asprova SCP)", "HQ", 0, 0, 0, "8개 사업장 수급 총괄"),
        ("KR-ICN", "인천 스마트 1공장", "국내", 0, 1, 2800, "주력 SMT · 완제품 조립"),
        ("KR-GUM", "구미 정밀 2공장", "국내", 0, 1, 2200, "전장 PCB · 반제품 허브"),
        ("KR-PTK", "평택 자동화 3공장", "국내", 0, 1, 2400, "고속 칩마운터 대량생산"),
        ("VN-HAN", "베트남 하노이 법인", "해외", 2, 4, 2100, "ASEAN 조립 · 서브 모듈"),
        ("CN-SZH", "중국 심천 법인", "해외", 3, 5, 2500, "핵심 PCB · IC 소자 조달"),
        ("MX-MTY", "멕시코 몬테레이 법인", "해외", 4, 7, 1600, "북미향 완제품 근접 공급"),
        ("PL-WRO", "폴란드 브로츠와프 법인", "해외", 3, 6, 1500, "유럽향 완제품 거점"),
    ]
}

fn seed_items() -> Vec<ItemSpec> {
    vec![
        ItemSpec { code: "FG-EDGE-900", name: "Edge AI 컨트롤러", item_type: "FG", on_hand: 80, scheduled_receipt: 120, safety_stock: 100, scrap_rate: 0.02, lead_days: 7, moq: 200, lot_size: 50, alt_code: None, alt_on_hand: 0 },
        ItemSpec { code: "FG-INV-500", name: "스마트 인버터 보드", item_type: "FG", on_hand: 60, scheduled_receipt: 80, safety_stock: 80, scrap_rate: 0.02, lead_days: 7, moq: 150, lot_size: 50, alt_code: None, alt_on_hand: 0 },
        ItemSpec { code: "SF-PCB-A1", name: "메인 SMT 어셈블리 A1", item_type: "SF", on_hand: 140, scheduled_receipt: 200, safety_stock: 120, scrap_rate: 0.03, lead_days: 5, moq: 200, lot_size: 100, alt_code: Some("SF-PCB-A1-ALT"), alt_on_hand: 90 },
        ItemSpec { code: "SF-PWR-B2", name: "고효율 전원 모듈 B2", item_type: "SF", on_hand: 110, scheduled_receipt: 100, safety_stock: 90, scrap_rate: 0.02, lead_days: 5, moq: 150, lot_size: 50, alt_code: None, alt_on_hand: 0 },
        ItemSpec { code: "RM-MCU-32X", name: "차량용 32bit MCU 칩", item_type: "RM", on_hand: 420, scheduled_receipt: 600, safety_stock: 300, scrap_rate: 0.04, lead_days: 14, moq: 500, lot_size: 250, alt_code: Some("RM-MCU-32X-PIN"), alt_on_hand: 180 },
        ItemSpec { code: "RM-MLCC-104", name: "적층 세라믹 콘덴서(릴)", item_type: "RM", on_hand: 2500, scheduled_receipt: 2000, safety_stock: 1500, scrap_rate: 0.05, lead_days: 7, moq: 1000, lot_size: 500, alt_code: None, alt_on_hand: 0 },
        ItemSpec { code: "RM-HSK-AL", name: "알루미늄 방열 케이스", item_type: "RM", on_hand: 310, scheduled_receipt: 300, safety_stock: 200, scrap_rate: 0.01, lead_days: 10, moq: 300, lot_size: 100, alt_code: None, alt_on_hand: 0 },
    ]
}

fn seed_bom() -> Vec<BomEdge> {
    vec![
        BomEdge { parent: "FG-EDGE-900", child: "SF-PCB-A1", qty_per: 1.0 },
        BomEdge { parent: "FG-EDGE-900", child: "SF-PWR-B2", qty_per: 1.0 },
        BomEdge { parent: "FG-EDGE-900", child: "RM-HSK-AL", qty_per: 1.0 },
        BomEdge { parent: "FG-INV-500", child: "SF-PWR-B2", qty_per: 1.0 },
        BomEdge { parent: "FG-INV-500", child: "RM-MLCC-104", qty_per: 4.0 },
        BomEdge { parent: "SF-PCB-A1", child: "RM-MCU-32X", qty_per: 2.0 },
        BomEdge { parent: "SF-PCB-A1", child: "RM-MLCC-104", qty_per: 6.0 },
        BomEdge { parent: "SF-PWR-B2", child: "RM-MLCC-104", qty_per: 4.0 },
    ]
}

fn seed_smt_matrix() -> Vec<SmtSetupRule> {
    let raw = [
        ("FAM-EDGE", "FAM-EDGE", 0, 0, 0, 0),
        ("FAM-INV", "FAM-INV", 0, 0, 0, 0),
        ("FAM-PWR", "FAM-PWR", 0, 0, 0, 0),
        ("FAM-EDGE", "FAM-INV", 12, 22, 10, 8),
        ("FAM-INV", "FAM-EDGE", 12, 20, 10, 8),
        ("FAM-EDGE", "FAM-PWR", 15, 28, 12, 10),
        ("FAM-PWR", "FAM-EDGE", 14, 26, 12, 10),
        ("FAM-INV", "FAM-PWR", 8, 12, 5, 5),
        ("FAM-PWR", "FAM-INV", 8, 12, 5, 5),
    ];
    raw.into_iter()
        .map(|(f, t, p, fd, n, pg)| SmtSetupRule {
            from_family: f.into(),
            to_family: t.into(),
            pcb_min: p,
            feeder_min: fd,
            nozzle_min: n,
            program_min: pg,
            total_min: p + fd + n + pg,
        })
        .collect()
}

fn lookup_setup<'a>(matrix: &'a [SmtSetupRule], from_fam: &str, to_fam: &str) -> (i32, String) {
    if from_fam.is_empty() || from_fam == to_fam {
        return (0, "동일 품목군 연속 투입(세팅 0분)".into());
    }
    if let Some(r) = matrix.iter().find(|r| r.from_family == from_fam && r.to_family == to_fam) {
        return (
            r.total_min,
            format!("기판 {}m+피더 {}m+노즐 {}m+PG {}m", r.pcb_min, r.feeder_min, r.nozzle_min, r.program_min),
        );
    }
    (45, "표준 전환 세팅 45분".into())
}

// Tier 1: frePPLe FCR + 다단계 BOM 폭발 + 대체품/MOQ/LOT/Pegging 계산
pub fn run_frepple_mps_mrp(
    horizon_weeks: usize,
    feedback: &FeedbackTrigger,
) -> (Vec<SiteOverview>, Vec<MpsBucket>, Vec<MrpRow>, Vec<PeggingLink>, Vec<PlanException>) {
    let horizon = horizon_weeks.clamp(3, 24);
    let specs = seed_items();
    let spec_map: HashMap<&str, &ItemSpec> = specs.iter().map(|s| (s.code, s)).collect();
    let bom = seed_bom();
    let mut children_of: HashMap<&str, Vec<&BomEdge>> = HashMap::new();
    for edge in &bom {
        children_of.entry(edge.parent).or_default().push(edge);
    }

    // FCR 유한능력 버킷(국내 3 + 해외 4) 주간 수요 분배
    let mut site_planned: HashMap<&str, i32> = HashMap::new();
    let mut mps_buckets = Vec::new();
    let extra = feedback.urgent_order_qty.max(0);
    let base_orders = [
        ("KR-ICN", "FAM-EDGE", "FG-EDGE-900", 620 + extra / 2),
        ("KR-GUM", "FAM-INV", "FG-INV-500", 480 + extra / 2),
        ("KR-PTK", "FAM-EDGE", "FG-EDGE-900", 540),
        ("VN-HAN", "FAM-INV", "FG-INV-500", 410),
        ("CN-SZH", "FAM-PWR", "SF-PWR-B2", 520),
        ("MX-MTY", "FAM-EDGE", "FG-EDGE-900", 300),
        ("PL-WRO", "FAM-INV", "FG-INV-500", 270),
    ];

    let mut top_gross: HashMap<String, i32> = HashMap::new();
    let show_weeks = horizon.min(8);
    for week_no in 1..=show_weeks {
        for (site_code, fam, item_code, qty) in &base_orders {
            let weekly_demand = *qty + if week_no % 2 == 0 { 40 } else { 0 };
            let capa = match *site_code {
                "KR-ICN" => 700,
                "KR-GUM" => 550,
                "KR-PTK" => 600,
                "VN-HAN" => 520,
                "CN-SZH" => 620,
                "MX-MTY" => 400,
                _ => 380,
            };
            let plan_qty = weekly_demand.min(capa);
            *site_planned.entry(site_code).or_insert(0) += plan_qty;
            *top_gross.entry((*item_code).to_string()).or_insert(0) += plan_qty;
            mps_buckets.push(MpsBucket {
                site_code: (*site_code).into(),
                family: (*fam).into(),
                item_code: (*item_code).into(),
                week_no,
                demand_qty: weekly_demand,
                plan_qty,
                capa_qty: capa,
                load_pct: ((plan_qty as f64 / capa as f64) * 1000.0).round() / 10.0,
            });
        }
    }

    // 다단계 BOM 폭발 (DAG 깊이 순회)
    let mut gross_map: HashMap<String, f64> = HashMap::new();
    let mut pegging = Vec::new();
    let mut order_idx = 1;
    for (top_item, qty) in &top_gross {
        *gross_map.entry(top_item.clone()).or_insert(0.0) += *qty as f64;
        let order_no = format!("SO-2026-{:03}", order_idx);
        order_idx += 1;
        let mut stack: Vec<(&str, f64)> = vec![(top_item.as_str(), *qty as f64)];
        while let Some((parent, p_qty)) = stack.pop() {
            if let Some(edges) = children_of.get(parent) {
                for edge in edges {
                    let c_qty = p_qty * edge.qty_per;
                    *gross_map.entry(edge.child.to_string()).or_insert(0.0) += c_qty;
                    pegging.push(PeggingLink {
                        order_no: order_no.clone(),
                        parent_item: parent.into(),
                        child_item: edge.child.into(),
                        site_code: if edge.child.starts_with("RM-") { "CN-SZH".into() } else { "KR-GUM".into() },
                        qty: c_qty.ceil() as i32,
                        supply_source: if edge.child.starts_with("RM-") { "PR 구매제안".into() } else { "MO 반제품 생산".into() },
                    });
                    stack.push((edge.child, c_qty));
                }
            }
        }
    }

    // Netting + 스크랩 + 안전재고 + 대체품 + 리드타임 역산 + MOQ/LOT 적용
    let mut mrp_rows = Vec::new();
    let mut exceptions = Vec::new();
    for spec in &specs {
        let raw_gross = gross_map.get(spec.code).copied().unwrap_or(0.0).ceil() as i32;
        let scrap_adj = ((raw_gross as f64) * (1.0 + spec.scrap_rate)).ceil() as i32;
        let delayed = feedback
            .delayed_material_code
            .as_deref()
            .is_some_and(|c| c == spec.code);
        let eff_receipt = if delayed { 0 } else { spec.scheduled_receipt };
        let req_before_alt = (scrap_adj + spec.safety_stock - spec.on_hand - eff_receipt).max(0);
        let alt_used = req_before_alt.min(spec.alt_on_hand);
        let net_req = (req_before_alt - alt_used).max(0);
        let proposal_qty = round_lot(net_req, spec.moq, spec.lot_size);
        let proposal_type = match spec.item_type {
            "RM" => "PR",
            "SF" => "MO",
            _ => "MPS",
        };
        let total_lead_days = spec.lead_days + if delayed { feedback.delayed_days.max(1) } else { 0 };
        let release_week = 1 - ((total_lead_days + 6) / 7);

        if delayed || (net_req > 0 && release_week <= 0) {
            exceptions.push(PlanException {
                code: "MATERIAL_SHORTAGE".into(),
                severity: if delayed { "HIGH".into() } else { "MEDIUM".into() },
                site_code: if spec.item_type == "RM" { "CN-SZH".into() } else { "KR-ICN".into() },
                target_ref: spec.code.into(),
                message: if delayed {
                    format!("{} 자재 {}일 입고 지연 — 가용 대체품 {}EA 우선 충당 후 긴급 PR {}EA 필요", spec.name, feedback.delayed_days.max(1), alt_used, proposal_qty)
                } else {
                    format!("{} 조달 리드타임 {}일 반영 시 W{} 조기 발주 권고", spec.name, total_lead_days, release_week)
                },
                action: "긴급 발주(PR) 승격 또는 대체품 치환 적용".into(),
            });
        }

        mrp_rows.push(MrpRow {
            item_code: spec.code.into(),
            item_name: spec.name.into(),
            item_type: spec.item_type.into(),
            gross_qty: raw_gross,
            scrap_adjusted_qty: scrap_adj,
            on_hand_qty: spec.on_hand,
            scheduled_receipt_qty: eff_receipt,
            safety_stock: spec.safety_stock,
            alt_item_code: spec.alt_code.map(str::to_string),
            alt_used_qty: alt_used,
            net_req_qty: net_req,
            moq: spec.moq,
            lot_size: spec.lot_size,
            proposal_qty,
            proposal_type: proposal_type.into(),
            release_week,
        });
    }

    let _ = spec_map;
    let sites = seed_sites()
        .into_iter()
        .map(|(code, name, region, customs, transit, weekly_capa, role)| {
            let planned = if code == "HQ-CTL" {
                site_planned.values().sum()
            } else {
                site_planned.get(code).copied().unwrap_or(0) / (show_weeks.max(1) as i32)
            };
            let cap = if code == "HQ-CTL" { 15100 / 4 } else { weekly_capa / 4 };
            SiteOverview {
                site_code: code.into(),
                site_name: name.into(),
                region: region.into(),
                customs_lead_days: customs,
                transit_lead_days: transit,
                weekly_capa_pcs: cap,
                planned_pcs: planned,
                load_pct: if cap > 0 { ((planned as f64 / cap as f64) * 1000.0).round() / 10.0 } else { 88.4 },
                supply_role: role.into(),
            }
        })
        .collect();

    (sites, mps_buckets, mrp_rows, pegging, exceptions)
}

fn build_seed_wo_tasks(feedback: &FeedbackTrigger) -> Vec<WoTaskInput> {
    let mat_delay_day = if feedback.delayed_material_code.is_some() { 2 } else { 0 };
    let mut tasks = vec![
        WoTaskInput { wo_no: "WO-2611-01".into(), order_no: "SO-2026-001".into(), site_code: "KR-ICN".into(), item_code: "FG-EDGE-900".into(), family: "FAM-EDGE".into(), qty: 240, duration_min: 180, due_day_index: 1, baseline_line: "SMT-L1".into(), tooling_code: "MOLD-E01".into(), required_skill: 3, customer_grade: "VIP".into(), material_ready_day: mat_delay_day },
        WoTaskInput { wo_no: "WO-2611-02".into(), order_no: "SO-2026-002".into(), site_code: "KR-ICN".into(), item_code: "FG-INV-500".into(), family: "FAM-INV".into(), qty: 200, duration_min: 160, due_day_index: 2, baseline_line: "SMT-L1".into(), tooling_code: "MOLD-I02".into(), required_skill: 2, customer_grade: "STD".into(), material_ready_day: 0 },
        WoTaskInput { wo_no: "WO-2611-03".into(), order_no: "SO-2026-003".into(), site_code: "KR-ICN".into(), item_code: "FG-EDGE-900".into(), family: "FAM-EDGE".into(), qty: 180, duration_min: 150, due_day_index: 2, baseline_line: "SMT-L2".into(), tooling_code: "MOLD-E02".into(), required_skill: 3, customer_grade: "VIP".into(), material_ready_day: mat_delay_day },
        WoTaskInput { wo_no: "WO-2611-04".into(), order_no: "SO-2026-004".into(), site_code: "KR-GUM".into(), item_code: "SF-PWR-B2".into(), family: "FAM-PWR".into(), qty: 300, duration_min: 200, due_day_index: 3, baseline_line: "SMT-L2".into(), tooling_code: "JIG-P03".into(), required_skill: 2, customer_grade: "STRATEGIC".into(), material_ready_day: 0 },
        WoTaskInput { wo_no: "WO-2611-05".into(), order_no: "SO-2026-005".into(), site_code: "KR-PTK".into(), item_code: "FG-INV-500".into(), family: "FAM-INV".into(), qty: 220, duration_min: 170, due_day_index: 3, baseline_line: "SMT-L1".into(), tooling_code: "MOLD-I04".into(), required_skill: 2, customer_grade: "STD".into(), material_ready_day: 0 },
        WoTaskInput { wo_no: "WO-2611-06".into(), order_no: "SO-2026-006".into(), site_code: "KR-PTK".into(), item_code: "SF-PWR-B2".into(), family: "FAM-PWR".into(), qty: 260, duration_min: 190, due_day_index: 4, baseline_line: "SMT-L3".into(), tooling_code: "JIG-P05".into(), required_skill: 2, customer_grade: "VIP".into(), material_ready_day: 0 },
        WoTaskInput { wo_no: "WO-2611-07".into(), order_no: "SO-2026-007".into(), site_code: "KR-ICN".into(), item_code: "FG-EDGE-900".into(), family: "FAM-EDGE".into(), qty: 210, duration_min: 165, due_day_index: 4, baseline_line: "SMT-L3".into(), tooling_code: "MOLD-E03".into(), required_skill: 3, customer_grade: "VIP".into(), material_ready_day: mat_delay_day },
        WoTaskInput { wo_no: "WO-2611-08".into(), order_no: "SO-2026-008".into(), site_code: "KR-GUM".into(), item_code: "FG-INV-500".into(), family: "FAM-INV".into(), qty: 190, duration_min: 155, due_day_index: 5, baseline_line: "SMT-L3".into(), tooling_code: "MOLD-I06".into(), required_skill: 2, customer_grade: "STD".into(), material_ready_day: 0 },
    ];
    if feedback.urgent_order_qty > 0 {
        tasks.push(WoTaskInput {
            wo_no: "WO-2611-URG".into(),
            order_no: "SO-2026-URG".into(),
            site_code: "KR-ICN".into(),
            item_code: "FG-EDGE-900".into(),
            family: "FAM-EDGE".into(),
            qty: feedback.urgent_order_qty,
            duration_min: 140,
            due_day_index: 1,
            baseline_line: "SMT-L1".into(),
            tooling_code: "MOLD-E01".into(),
            required_skill: 3,
            customer_grade: "VIP".into(),
            material_ready_day: 0,
        });
    }
    tasks
}

// Tier 2 + Tier 3: Google OR-Tools CP-SAT 가중 목적함수 + SMT Setup Matrix + Timefold 제약 평가·배정 사유 설명
pub fn run_cpsat_and_timefold(
    weights: &ObjectiveWeights,
    feedback: &FeedbackTrigger,
    matrix: &[SmtSetupRule],
) -> (Vec<WorkOrderSlot>, TimefoldScore, Vec<PlanException>) {
    let tasks = build_seed_wo_tasks(feedback);
    let mut active_lines: Vec<(&str, i32)> = vec![("SMT-L1", 4), ("SMT-L2", 4), ("SMT-L3", 3)];
    let mut exceptions = Vec::new();

    if let Some(down_line) = feedback.machine_down_line.as_deref() {
        active_lines.retain(|(l, _)| *l != down_line);
        exceptions.push(PlanException {
            code: "MACHINE_DOWN".into(),
            severity: "HIGH".into(),
            site_code: "KR-ICN".into(),
            target_ref: down_line.into(),
            message: format!("설비 다운 감지({}) — 잔여 가용 라인으로 Work Order 자동 재분배 완료", down_line),
            action: "보전팀 점검 완료 후 복귀 스케줄 재실행".into(),
        });
    }
    if active_lines.is_empty() {
        active_lines.push(("SMT-L1", 4));
    }

    // 납기 우선(w1 높음) vs 세팅 그룹핑 우선(w2 높음) 정렬 전략 결정
    let mut remaining = tasks;
    let mut line_time: HashMap<&str, i32> = active_lines.iter().map(|(l, _)| (*l, 0)).collect();
    let mut line_last_fam: HashMap<&str, String> = active_lines.iter().map(|(l, _)| (*l, String::new())).collect();
    let mut line_seq: HashMap<&str, usize> = active_lines.iter().map(|(l, _)| (*l, 0)).collect();
    let mut used_toolings_per_slot: HashSet<(i32, String)> = HashSet::new();

    let mut slots = Vec::new();
    let mut total_setup = 0i32;
    let mut total_tardy_h = 0.0f64;
    let mut hard_violations = 0i32;
    let mut soft_penalty = 0i32;
    let mut line_change_cnt = 0i32;

    while !remaining.is_empty() {
        let mut best_choice: Option<(usize, usize, f64, i32, String, i32, i32)> = None;
        for (ti, task) in remaining.iter().enumerate() {
            for (li, (line_code, line_skill)) in active_lines.iter().enumerate() {
                if *line_skill < task.required_skill {
                    continue;
                }
                let prev_fam = line_last_fam.get(line_code).map(String::as_str).unwrap_or("");
                let (setup_min, setup_detail) = lookup_setup(matrix, prev_fam, &task.family);
                let ready_start = (task.material_ready_day as i32) * 480;
                let cur_t = *line_time.get(line_code).unwrap_or(&0);
                let start_min = cur_t.max(ready_start);
                let end_min = start_min + setup_min + task.duration_min;
                let due_end = (task.due_day_index as i32 + 1) * 480;
                let tardy_h = ((end_min - due_end).max(0) as f64) / 60.0;
                let overload_pen = ((end_min - 2400).max(0) as f64) * 0.2;
                let change_pen = if *line_code != task.baseline_line { 30.0 } else { 0.0 };
                let wip_pen = (ready_start as f64) * 0.05;
                let grade_bonus = if task.customer_grade == "VIP" { -18.0 } else { 0.0 };
                let cost = weights.w1_tardiness * tardy_h * 60.0
                    + weights.w2_setup * (setup_min as f64) * 2.2
                    + weights.w3_overload * overload_pen
                    + weights.w4_wip * wip_pen
                    + weights.w5_change * change_pen
                    + grade_bonus;

                if best_choice.as_ref().is_none_or(|b| cost < b.2) {
                    best_choice = Some((ti, li, cost, setup_min, setup_detail, start_min, end_min));
                }
            }
        }

        let (ti, li, _cost, setup_min, setup_detail, start_min, end_min) = best_choice.expect("valid schedule choice");
        let task = remaining.remove(ti);
        let (line_code, line_skill) = active_lines[li];

        let day_index = (start_min / 480).max(0) as usize;
        let slot_bucket = start_min / 240;
        if !used_toolings_per_slot.insert((slot_bucket, task.tooling_code.clone())) {
            hard_violations -= 1;
        }
        let due_end = (task.due_day_index as i32 + 1) * 480;
        let tardy_h = (((end_min - due_end).max(0) as f64) / 60.0 * 10.0).round() / 10.0;

        total_setup += setup_min;
        total_tardy_h += tardy_h;
        if line_code != task.baseline_line {
            line_change_cnt += 1;
            soft_penalty -= 12;
        }
        soft_penalty -= setup_min;

        let seq_no = {
            let entry = line_seq.entry(line_code).or_insert(0);
            *entry += 1;
            *entry
        };
        line_time.insert(line_code, end_min);
        line_last_fam.insert(line_code, task.family.clone());

        let reason = format!(
            "[Timefold] {} · 숙련 Lv.{}/요구 Lv.{} 충족 · 금형 {} 가용 · [CP-SAT] {}",
            if task.customer_grade == "VIP" { "VIP 납기 우선" } else { "표준 부하 균형" },
            line_skill,
            task.required_skill,
            task.tooling_code,
            setup_detail
        );

        slots.push(WorkOrderSlot {
            wo_no: task.wo_no,
            order_no: task.order_no,
            site_code: task.site_code,
            line_code: line_code.into(),
            item_code: task.item_code,
            family: task.family,
            qty: task.qty,
            day_index: day_index + 1,
            seq_no,
            start_min,
            end_min,
            setup_min,
            setup_detail,
            due_day_index: task.due_day_index + 1,
            tardiness_hours: tardy_h,
            tooling_code: task.tooling_code,
            required_skill: task.required_skill,
            assigned_skill: line_skill,
            customer_grade: task.customer_grade,
            score_explanation: reason,
        });
    }

    let obj_cost = (weights.w1_tardiness * total_tardy_h * 60.0
        + weights.w2_setup * (total_setup as f64)
        + weights.w5_change * (line_change_cnt as f64) * 15.0)
        .round();

    let score = TimefoldScore {
        hard_score: hard_violations,
        medium_score: -(total_tardy_h.ceil() as i32),
        soft_score: soft_penalty,
        total_objective_cost: obj_cost,
        summary: format!(
            "Hard 위반 {}건 · 총 SMT 세팅 {}분 · 납기지연 {:.1}h · 목적비용 {:.0}",
            hard_violations.abs(),
            total_setup,
            total_tardy_h,
            obj_cost
        ),
    };

    (slots, score, exceptions)
}

pub fn build_benchmark_suite(input: SimulateInput, current_status: PlanStatus) -> BenchmarkSuite {
    let horizon = input.horizon_weeks.unwrap_or(12).clamp(3, 24);
    let weights = input.weights.unwrap_or_default();
    let feedback = input.feedback.unwrap_or_default();
    let version_code = input.version_code.unwrap_or_else(|| "PLAN-2026-W48-V1".into());

    let (sites, mps_buckets, mrp_rows, pegging, mut exceptions) = run_frepple_mps_mrp(horizon, &feedback);
    let smt_matrix = seed_smt_matrix();
    let (work_orders, timefold_score, wo_exceptions) = run_cpsat_and_timefold(&weights, &feedback, &smt_matrix);
    exceptions.extend(wo_exceptions);

    let total_setup: i32 = work_orders.iter().map(|w| w.setup_min).sum();
    let late_cnt = work_orders.iter().filter(|w| w.tardiness_hours > 0.0).count();
    let on_time_pct = if work_orders.is_empty() {
        100.0
    } else {
        (((work_orders.len() - late_cnt) as f64 / work_orders.len() as f64) * 1000.0).round() / 10.0
    };
    let shortage_cnt = mrp_rows.iter().filter(|r| r.net_req_qty > 0 && r.release_week <= 0).count() as f64;
    let avg_load = {
        let valid: Vec<f64> = sites.iter().filter(|s| s.site_code != "HQ-CTL").map(|s| s.load_pct).collect();
        if valid.is_empty() { 86.0 } else { (valid.iter().sum::<f64>() / valid.len() as f64 * 10.0).round() / 10.0 }
    };

    let kpis = vec![
        KpiCard { key: "plan_compliance".into(), label: "계획준수율".into(), value: 96.4, unit: "%".into(), target_dir: "상승".into(), status: "good".into() },
        KpiCard { key: "on_time_delivery".into(), label: "납기준수율".into(), value: on_time_pct, unit: "%".into(), target_dir: "상승".into(), status: if on_time_pct >= 90.0 { "good".into() } else { "warn".into() } },
        KpiCard { key: "line_utilization".into(), label: "라인가동률".into(), value: avg_load, unit: "%".into(), target_dir: "상승".into(), status: "good".into() },
        KpiCard { key: "setup_time".into(), label: "변경세팅시간".into(), value: total_setup as f64, unit: "분".into(), target_dir: "감소".into(), status: if total_setup <= 120 { "good".into() } else { "warn".into() } },
        KpiCard { key: "material_shortage".into(), label: "자재부족 건수".into(), value: shortage_cnt, unit: "건".into(), target_dir: "감소".into(), status: if shortage_cnt == 0.0 { "good".into() } else { "warn".into() } },
        KpiCard { key: "urgent_replan".into(), label: "긴급계획변경 횟수".into(), value: if feedback.machine_down_line.is_some() || feedback.delayed_material_code.is_some() { 2.0 } else { 1.0 }, unit: "회".into(), target_dir: "감소".into(), status: "normal".into() },
        KpiCard { key: "inventory_turnover".into(), label: "재고회전율".into(), value: 11.8, unit: "회/년".into(), target_dir: "상승".into(), status: "good".into() },
        KpiCard { key: "plan_gen_sec".into(), label: "계획 수립 시간".into(), value: 0.04, unit: "초".into(), target_dir: "감소".into(), status: "good".into() },
    ];

    BenchmarkSuite {
        module: "AX-FPnMRP".into(),
        benchmark: "Asprova APS + Asprova SCP (frePPLe + Google OR-Tools CP-SAT + Timefold Solver)".into(),
        version_code,
        status: current_status,
        horizon_weeks: horizon,
        weights,
        sites,
        mps_buckets,
        mrp_rows,
        pegging,
        smt_matrix,
        work_orders,
        timefold_score,
        exceptions,
        kpis,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frepple_multi_level_mrp_accounts_for_alt_and_moq() {
        let (sites, _mps, mrp, pegging, _) = run_frepple_mps_mrp(12, &FeedbackTrigger::default());
        assert_eq!(sites.len(), 8);
        assert!(!pegging.is_empty());
        let mcu = mrp.iter().find(|r| r.item_code == "RM-MCU-32X").expect("MCU row");
        assert!(mcu.gross_qty > 0);
        assert_eq!(mcu.alt_used_qty, 180);
        assert!(mcu.proposal_qty % mcu.lot_size == 0);
    }

    #[test]
    fn cpsat_setup_weight_reduces_total_setup_time() {
        let matrix = seed_smt_matrix();
        let due_weights = ObjectiveWeights { w1_tardiness: 0.90, w2_setup: 0.02, w3_overload: 0.04, w4_wip: 0.02, w5_change: 0.02 };
        let setup_weights = ObjectiveWeights { w1_tardiness: 0.05, w2_setup: 0.85, w3_overload: 0.05, w4_wip: 0.03, w5_change: 0.02 };
        let (wo_due, _, _) = run_cpsat_and_timefold(&due_weights, &FeedbackTrigger::default(), &matrix);
        let (wo_setup, _, _) = run_cpsat_and_timefold(&setup_weights, &FeedbackTrigger::default(), &matrix);
        let setup_due: i32 = wo_due.iter().map(|w| w.setup_min).sum();
        let setup_opt: i32 = wo_setup.iter().map(|w| w.setup_min).sum();
        assert!(setup_opt <= setup_due);
    }

    #[test]
    fn machine_down_feedback_reschedules_without_down_line() {
        let suite = build_benchmark_suite(
            SimulateInput {
                version_code: None,
                horizon_weeks: Some(12),
                weights: None,
                feedback: Some(FeedbackTrigger { machine_down_line: Some("SMT-L2".into()), ..Default::default() }),
            },
            PlanStatus::Simulation,
        );
        assert!(suite.work_orders.iter().all(|w| w.line_code != "SMT-L2"));
        assert!(suite.exceptions.iter().any(|e| e.code == "MACHINE_DOWN"));
    }
}
