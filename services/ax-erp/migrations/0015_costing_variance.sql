-- 0015_costing_variance.sql
-- Wave C (Younglimwon Manufacturing Costing: Standard Cost, Allocation, Price/Usage Variance)

CREATE TABLE IF NOT EXISTS erp.cost_std (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    plant_code VARCHAR(16) NOT NULL DEFAULT 'P01',
    item_id UUID NOT NULL,
    period_key VARCHAR(16) NOT NULL,
    mat_cost NUMERIC(18, 4) NOT NULL DEFAULT 0,
    labor_cost NUMERIC(18, 4) NOT NULL DEFAULT 0,
    oh_cost NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_std_cost NUMERIC(18, 4) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, plant_code, item_id, period_key)
);

CREATE TABLE IF NOT EXISTS erp.cost_allocations (
    id UUID PRIMARY KEY,
    cost_run_id UUID NOT NULL,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    period_key VARCHAR(16) NOT NULL,
    allocation_basis VARCHAR(24) NOT NULL DEFAULT 'LABOR_HOUR'
        CHECK (allocation_basis IN ('LABOR_HOUR', 'QTY')),
    pool_overhead NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_driver NUMERIC(18, 4) NOT NULL DEFAULT 0,
    rate_per_unit NUMERIC(18, 4) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS erp.cost_variances (
    id UUID PRIMARY KEY,
    cost_run_id UUID NOT NULL,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    period_key VARCHAR(16) NOT NULL,
    item_id UUID NOT NULL,
    std_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
    actual_qty NUMERIC(18, 4) NOT NULL DEFAULT 0,
    std_price NUMERIC(18, 4) NOT NULL DEFAULT 0,
    actual_price NUMERIC(18, 4) NOT NULL DEFAULT 0,
    price_variance NUMERIC(18, 4) NOT NULL DEFAULT 0,
    usage_variance NUMERIC(18, 4) NOT NULL DEFAULT 0,
    total_variance NUMERIC(18, 4) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cost_variances_period
    ON erp.cost_variances (company_code, period_key);
