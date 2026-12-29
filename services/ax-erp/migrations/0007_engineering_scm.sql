-- AX-ERP Phase 2 Engineering (ECO/BOM) & SCM (Demand Forecast / S&OP), strictly additive

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('ECO',             'ECO-{SEQ:06}', 0),
    ('DEMAND_FORECAST', 'DF-{SEQ:06}',  0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.eco_requests (
    id                UUID           PRIMARY KEY,
    eco_no            VARCHAR(50)    NOT NULL UNIQUE,
    item_id           UUID           NOT NULL,
    component_item_id UUID           NOT NULL,
    change_type       VARCHAR(20)    NOT NULL DEFAULT 'UPDATE', -- ADD | UPDATE | REMOVE
    new_qty_per       NUMERIC(15, 3),
    uom               VARCHAR(10)    NOT NULL DEFAULT 'EA',
    reason            TEXT,
    status            VARCHAR(20)    NOT NULL DEFAULT 'DRAFT',  -- DRAFT | APPROVED | REJECTED
    approved_at       TIMESTAMPTZ,
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_eco_requests_status ON erp.eco_requests(status);

CREATE TABLE IF NOT EXISTS erp.demand_forecasts (
    id           UUID           PRIMARY KEY,
    forecast_no  VARCHAR(50)    NOT NULL UNIQUE,
    item_id      UUID           NOT NULL,
    company_code VARCHAR(10)    NOT NULL,
    period_key   VARCHAR(7)     NOT NULL, -- YYYY-MM
    forecast_qty NUMERIC(15, 3) NOT NULL DEFAULT 0,
    actual_qty   NUMERIC(15, 3),
    created_at   TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_demand_forecasts_period ON erp.demand_forecasts(period_key, item_id);
