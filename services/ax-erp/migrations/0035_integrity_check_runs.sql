-- Ops Wave 2: Daily Integrity Check Runs (append-only)
CREATE TABLE IF NOT EXISTS erp.integrity_check_runs (
  id UUID PRIMARY KEY,
  company_code VARCHAR(16) NOT NULL,
  plant_code VARCHAR(16) NOT NULL,
  overall_status VARCHAR(16) NOT NULL CHECK (overall_status IN ('OK', 'WARN', 'ERROR')),
  negative_inventory_count INT NOT NULL DEFAULT 0,
  unbalanced_journal_count INT NOT NULL DEFAULT 0,
  stale_reservation_count INT NOT NULL DEFAULT 0,
  outbox_pending_count INT NOT NULL DEFAULT 0,
  outbox_dlq_count INT NOT NULL DEFAULT 0,
  findings JSONB NOT NULL DEFAULT '[]'::jsonb,
  checked_by VARCHAR(100),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_integrity_check_runs_company_time
  ON erp.integrity_check_runs (company_code, checked_at DESC);
