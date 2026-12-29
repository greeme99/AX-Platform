-- AX-ERP Sprint 3: Multi-currency FX rates, price policies, and standard/actual cost runs
-- Strictly additive (48 -> 51 tables).

CREATE TABLE IF NOT EXISTS erp.exchange_rates (
    id             UUID           PRIMARY KEY,
    base_currency  VARCHAR(3)     NOT NULL,
    quote_currency VARCHAR(3)     NOT NULL,
    rate           NUMERIC(18, 6) NOT NULL,
    rate_date      DATE           NOT NULL,
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_fx_pair_date UNIQUE (base_currency, quote_currency, rate_date)
);

CREATE TABLE IF NOT EXISTS erp.price_policies (
    id           UUID           PRIMARY KEY,
    company_code VARCHAR(10)    NOT NULL DEFAULT 'AX',
    plant_code   VARCHAR(10)    NOT NULL DEFAULT 'P01',
    customer_id  UUID           REFERENCES erp.customers(id),
    item_id      UUID           NOT NULL,
    currency     VARCHAR(3)     NOT NULL DEFAULT 'KRW',
    unit_price   NUMERIC(18, 4) NOT NULL,
    valid_from   DATE           NOT NULL,
    valid_to     DATE,
    created_at   TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_price_policies_item ON erp.price_policies(item_id, company_code);

CREATE TABLE IF NOT EXISTS erp.cost_runs (
    id                  UUID           PRIMARY KEY,
    company_code        VARCHAR(10)    NOT NULL DEFAULT 'AX',
    plant_code          VARCHAR(10)    NOT NULL DEFAULT 'P01',
    period_key          VARCHAR(7)     NOT NULL, -- YYYY-MM
    cost_type           VARCHAR(20)    NOT NULL DEFAULT 'ACTUAL', -- STANDARD | ACTUAL
    total_material_cost NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_labor_cost    NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_overhead_cost NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_cost          NUMERIC(18, 4) NOT NULL DEFAULT 0,
    status              VARCHAR(20)    NOT NULL DEFAULT 'COMPLETED',
    created_at          TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cost_runs_period ON erp.cost_runs(company_code, period_key);
