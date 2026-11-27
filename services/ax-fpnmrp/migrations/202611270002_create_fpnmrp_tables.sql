-- AX-FPnMRP 9대 핵심 도메인 및 4단계 계획 버전 테이블을 생성한다.
CREATE TABLE IF NOT EXISTS fpnmrp.plan_versions (
    version_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_code VARCHAR(32) NOT NULL UNIQUE,
    status VARCHAR(16) NOT NULL DEFAULT 'DRAFT', -- DRAFT | SIMULATION | APPROVED | RELEASED
    horizon_weeks INT NOT NULL DEFAULT 12,
    w1_tardiness DOUBLE PRECISION NOT NULL DEFAULT 0.35,
    w2_setup DOUBLE PRECISION NOT NULL DEFAULT 0.25,
    w3_overload DOUBLE PRECISION NOT NULL DEFAULT 0.20,
    w4_wip DOUBLE PRECISION NOT NULL DEFAULT 0.10,
    w5_change DOUBLE PRECISION NOT NULL DEFAULT 0.10,
    hard_score INT NOT NULL DEFAULT 0,
    soft_score INT NOT NULL DEFAULT 0,
    approved_by VARCHAR(64),
    released_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fpnmrp.sites (
    site_code VARCHAR(16) PRIMARY KEY, -- 국내 3 + 해외 4 + 본사 통합 8개 사업장
    site_name VARCHAR(64) NOT NULL,
    region VARCHAR(16) NOT NULL, -- HQ | DOMESTIC | OVERSEAS
    customs_lead_days INT NOT NULL DEFAULT 0,
    transit_lead_days INT NOT NULL DEFAULT 1,
    weekly_capa_pcs INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS fpnmrp.lines (
    line_code VARCHAR(24) PRIMARY KEY,
    site_code VARCHAR(16) NOT NULL REFERENCES fpnmrp.sites(site_code),
    line_name VARCHAR(64) NOT NULL,
    is_smt BOOLEAN NOT NULL DEFAULT TRUE,
    daily_avail_min INT NOT NULL DEFAULT 960,
    shift_count INT NOT NULL DEFAULT 2,
    planned_downtime_min INT NOT NULL DEFAULT 30,
    bottleneck_weight DOUBLE PRECISION NOT NULL DEFAULT 1.0
);

CREATE TABLE IF NOT EXISTS fpnmrp.toolings (
    tooling_code VARCHAR(24) PRIMARY KEY,
    tooling_name VARCHAR(64) NOT NULL,
    max_concurrent INT NOT NULL DEFAULT 1,
    maint_remain_hours INT NOT NULL DEFAULT 200,
    required_skill_level INT NOT NULL DEFAULT 2
);

CREATE TABLE IF NOT EXISTS fpnmrp.items (
    item_code VARCHAR(32) PRIMARY KEY,
    item_name VARCHAR(96) NOT NULL,
    item_type VARCHAR(8) NOT NULL, -- FG | SF | RM
    product_family VARCHAR(24) NOT NULL,
    pcb_type VARCHAR(24) NOT NULL DEFAULT 'STANDARD',
    feeder_group VARCHAR(24) NOT NULL DEFAULT 'FG-A',
    nozzle_type VARCHAR(24) NOT NULL DEFAULT 'NZ-01',
    lead_time_days INT NOT NULL DEFAULT 3,
    safety_stock INT NOT NULL DEFAULT 0,
    moq INT NOT NULL DEFAULT 1,
    lot_size INT NOT NULL DEFAULT 1,
    scrap_rate DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    alt_item_code VARCHAR(32),
    std_cycle_sec DOUBLE PRECISION NOT NULL DEFAULT 30.0
);

CREATE TABLE IF NOT EXISTS fpnmrp.bom_lines (
    parent_item_code VARCHAR(32) NOT NULL REFERENCES fpnmrp.items(item_code),
    child_item_code VARCHAR(32) NOT NULL REFERENCES fpnmrp.items(item_code),
    qty_per DOUBLE PRECISION NOT NULL,
    scrap_rate DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    alt_child_code VARCHAR(32),
    PRIMARY KEY (parent_item_code, child_item_code)
);

CREATE TABLE IF NOT EXISTS fpnmrp.smt_setup_matrix (
    from_family VARCHAR(24) NOT NULL,
    to_family VARCHAR(24) NOT NULL,
    pcb_change_min INT NOT NULL DEFAULT 0,
    feeder_change_min INT NOT NULL DEFAULT 0,
    nozzle_change_min INT NOT NULL DEFAULT 0,
    program_verify_min INT NOT NULL DEFAULT 0,
    PRIMARY KEY (from_family, to_family)
);

CREATE TABLE IF NOT EXISTS fpnmrp.mps_plans (
    mps_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES fpnmrp.plan_versions(version_id) ON DELETE CASCADE,
    site_code VARCHAR(16) NOT NULL REFERENCES fpnmrp.sites(site_code),
    item_code VARCHAR(32) NOT NULL REFERENCES fpnmrp.items(item_code),
    week_no INT NOT NULL,
    plan_qty INT NOT NULL,
    capa_qty INT NOT NULL,
    load_pct DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS fpnmrp.mrp_results (
    mrp_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES fpnmrp.plan_versions(version_id) ON DELETE CASCADE,
    item_code VARCHAR(32) NOT NULL REFERENCES fpnmrp.items(item_code),
    gross_qty INT NOT NULL,
    on_hand_qty INT NOT NULL,
    scheduled_receipt_qty INT NOT NULL,
    safety_stock INT NOT NULL,
    alt_used_qty INT NOT NULL DEFAULT 0,
    net_req_qty INT NOT NULL,
    proposal_qty INT NOT NULL,
    proposal_type VARCHAR(16) NOT NULL, -- PR | MO | TRANSFER
    release_week INT NOT NULL
);

CREATE TABLE IF NOT EXISTS fpnmrp.work_orders (
    wo_no VARCHAR(32) PRIMARY KEY,
    version_id UUID NOT NULL REFERENCES fpnmrp.plan_versions(version_id) ON DELETE CASCADE,
    site_code VARCHAR(16) NOT NULL REFERENCES fpnmrp.sites(site_code),
    line_code VARCHAR(24) NOT NULL REFERENCES fpnmrp.lines(line_code),
    item_code VARCHAR(32) NOT NULL REFERENCES fpnmrp.items(item_code),
    qty INT NOT NULL,
    seq_no INT NOT NULL,
    day_index INT NOT NULL,
    start_min INT NOT NULL,
    end_min INT NOT NULL,
    setup_min INT NOT NULL DEFAULT 0,
    tardiness_hours DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    tooling_code VARCHAR(24),
    required_skill INT NOT NULL DEFAULT 2,
    score_explanation TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fpnmrp.pegging_links (
    pegging_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES fpnmrp.plan_versions(version_id) ON DELETE CASCADE,
    order_no VARCHAR(32) NOT NULL,
    parent_item_code VARCHAR(32) NOT NULL,
    child_item_code VARCHAR(32) NOT NULL,
    site_code VARCHAR(16) NOT NULL,
    req_qty INT NOT NULL,
    supply_source VARCHAR(32) NOT NULL
);

CREATE TABLE IF NOT EXISTS fpnmrp.plan_exceptions (
    exception_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_id UUID NOT NULL REFERENCES fpnmrp.plan_versions(version_id) ON DELETE CASCADE,
    exception_type VARCHAR(32) NOT NULL, -- MATERIAL_SHORTAGE | MACHINE_DOWN | LATE_DELIVERY | CAPACITY_OVER
    severity VARCHAR(16) NOT NULL, -- HIGH | MEDIUM | LOW
    site_code VARCHAR(16) NOT NULL,
    target_ref VARCHAR(64) NOT NULL,
    message TEXT NOT NULL,
    recommended_action TEXT NOT NULL
);
