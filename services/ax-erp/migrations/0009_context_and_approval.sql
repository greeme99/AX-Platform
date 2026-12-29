-- AX-ERP Sprint 1: Multi-plant context, separated approval state machine, journal reversal, monotonic version guard
-- Strictly additive to existing axedp.erp schema (45 -> 46 tables).

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('APPROVAL', 'APR-{SEQ:06}', 0)
ON CONFLICT (entity) DO NOTHING;

-- Multi-plant scope (STD-ARC-11 default P01)
ALTER TABLE erp.sales_orders      ADD COLUMN IF NOT EXISTS plant_code VARCHAR(10) NOT NULL DEFAULT 'P01';
ALTER TABLE erp.purchase_orders   ADD COLUMN IF NOT EXISTS plant_code VARCHAR(10) NOT NULL DEFAULT 'P01';
ALTER TABLE erp.production_orders ADD COLUMN IF NOT EXISTS plant_code VARCHAR(10) NOT NULL DEFAULT 'P01';
ALTER TABLE erp.journal_entries   ADD COLUMN IF NOT EXISTS plant_code VARCHAR(10) NOT NULL DEFAULT 'P01';
ALTER TABLE erp.inventory         ADD COLUMN IF NOT EXISTS plant_code VARCHAR(10) NOT NULL DEFAULT 'P01';

-- Document status vs Approval status separation
ALTER TABLE erp.sales_orders      ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'NONE';
ALTER TABLE erp.purchase_orders   ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'NONE';
ALTER TABLE erp.production_orders ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'NONE';
ALTER TABLE erp.journal_entries   ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'NONE';
ALTER TABLE erp.sales_returns     ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'NONE';
ALTER TABLE erp.purchase_requests ADD COLUMN IF NOT EXISTS approval_status VARCHAR(20) NOT NULL DEFAULT 'NONE';

-- Post-close journal reversal link
ALTER TABLE erp.journal_entries   ADD COLUMN IF NOT EXISTS reverses_entry_id UUID REFERENCES erp.journal_entries(id);

-- Monotonic version guard columns (STD-ARC-13 NOOP_STALE readiness)
ALTER TABLE erp.item_references      ADD COLUMN IF NOT EXISTS source_version BIGINT NOT NULL DEFAULT 0;
ALTER TABLE erp.warehouse_references ADD COLUMN IF NOT EXISTS source_version BIGINT NOT NULL DEFAULT 0;

-- Independent approval workflow requests
CREATE TABLE IF NOT EXISTS erp.approval_requests (
    id           UUID         PRIMARY KEY,
    approval_no  VARCHAR(50)  NOT NULL UNIQUE,
    company_code VARCHAR(10)  NOT NULL DEFAULT 'AX',
    plant_code   VARCHAR(10)  NOT NULL DEFAULT 'P01',
    doc_type     VARCHAR(40)  NOT NULL,
    doc_id       UUID         NOT NULL,
    requested_by VARCHAR(100),
    decided_by   VARCHAR(100),
    status       VARCHAR(20)  NOT NULL DEFAULT 'PENDING', -- PENDING | APPROVED | REJECTED
    comment      TEXT,
    requested_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    decided_at   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_approval_requests_doc ON erp.approval_requests(doc_type, doc_id);
CREATE INDEX IF NOT EXISTS idx_approval_requests_status ON erp.approval_requests(status);
