-- 0018_three_way_match_and_batch_jobs.sql
-- Wave I (SAP Phase 3 Integrity): PO-GR-IV 3-Way Matching + Batch/Schedule Job Monitor

CREATE TABLE IF NOT EXISTS erp.three_way_matches (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    po_no VARCHAR(48) NOT NULL,
    po_qty NUMERIC(18, 3) NOT NULL,
    po_unit_price NUMERIC(18, 4) NOT NULL,
    gr_qty NUMERIC(18, 3) NOT NULL,
    iv_qty NUMERIC(18, 3) NOT NULL,
    iv_unit_price NUMERIC(18, 4) NOT NULL,
    tolerance_pct NUMERIC(6, 2) NOT NULL DEFAULT 2.00,
    qty_diff_pct NUMERIC(8, 2) NOT NULL DEFAULT 0,
    price_diff_pct NUMERIC(8, 2) NOT NULL DEFAULT 0,
    status VARCHAR(24) NOT NULL
        CHECK (status IN ('MATCHED', 'HOLD_PRICE', 'HOLD_QTY', 'HOLD_BOTH')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS erp.batch_job_runs (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    job_name VARCHAR(64) NOT NULL, -- MRP_NIGHTLY, ALERT_SCAN, COST_ROLLUP, BACKUP_CHECK
    status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED',
    summary TEXT,
    triggered_by VARCHAR(128),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_three_way_matches_company
    ON erp.three_way_matches (company_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_batch_job_runs_started
    ON erp.batch_job_runs (started_at DESC);
