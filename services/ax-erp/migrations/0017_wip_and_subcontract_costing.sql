-- 0017_wip_and_subcontract_costing.sql
-- Wave F (Younglimwon Sub-level Costing): Ending WIP valuations + Subcontract (사급/유상) orders

CREATE TABLE IF NOT EXISTS erp.wip_valuations (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    period_key VARCHAR(16) NOT NULL,
    production_order_id UUID,
    item_id UUID,
    incurred_cost NUMERIC(18, 4) NOT NULL DEFAULT 0,
    completion_pct NUMERIC(5, 2) NOT NULL DEFAULT 0
        CHECK (completion_pct >= 0 AND completion_pct <= 100),
    wip_amount NUMERIC(18, 4) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS erp.subcontract_orders (
    id UUID PRIMARY KEY,
    sub_no VARCHAR(48) NOT NULL UNIQUE,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    vendor_id UUID NOT NULL,
    item_id UUID NOT NULL,
    supply_type VARCHAR(16) NOT NULL DEFAULT 'FREE_ISSUE'
        CHECK (supply_type IN ('FREE_ISSUE', 'PAID_ISSUE')),
    qty NUMERIC(18, 3) NOT NULL CHECK (qty > 0),
    processing_fee NUMERIC(18, 2) NOT NULL DEFAULT 0,
    status VARCHAR(24) NOT NULL DEFAULT 'ISSUED'
        CHECK (status IN ('ISSUED', 'RECEIVED', 'SETTLED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wip_valuations_period
    ON erp.wip_valuations (company_code, period_key);

CREATE INDEX IF NOT EXISTS idx_subcontract_orders_company
    ON erp.subcontract_orders (company_code, status);
