-- Ops Wave 3: Period Reopen Approval Requests & Production Scrap Alert Rules
CREATE TABLE IF NOT EXISTS erp.period_reopen_requests (
  id UUID PRIMARY KEY,
  company_code VARCHAR(16) NOT NULL,
  period_key VARCHAR(16) NOT NULL,
  reason TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  requested_by VARCHAR(100),
  decided_by VARCHAR(100),
  decision_note TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_period_reopen_company_status
  ON erp.period_reopen_requests (company_code, status, requested_at DESC);

CREATE TABLE IF NOT EXISTS erp.scrap_alert_rules (
  id UUID PRIMARY KEY,
  company_code VARCHAR(16) NOT NULL,
  plant_code VARCHAR(16) NOT NULL,
  max_scrap_rate_pct NUMERIC(6,2) NOT NULL DEFAULT 5.00 CHECK (max_scrap_rate_pct >= 0 AND max_scrap_rate_pct <= 100),
  updated_by VARCHAR(100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (company_code, plant_code)
);
