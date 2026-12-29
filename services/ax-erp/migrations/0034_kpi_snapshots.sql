-- Ops Wave 1: Monthly Core Financial & Costing KPI Snapshots (MoM Comparison)

CREATE TABLE IF NOT EXISTS erp.monthly_kpi_snapshots (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    period_key VARCHAR(7) NOT NULL,
    open_ar_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
    open_ap_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
    inventory_qty NUMERIC(18, 2) NOT NULL DEFAULT 0,
    total_cost NUMERIC(18, 2) NOT NULL DEFAULT 0,
    outbox_dlq_count INT NOT NULL DEFAULT 0,
    captured_by VARCHAR(120),
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, period_key)
);

CREATE INDEX IF NOT EXISTS idx_monthly_kpi_snapshots_period
    ON erp.monthly_kpi_snapshots (company_code, period_key DESC);
