-- Ops Wave 10: Scrap Alert Cause Notes
CREATE TABLE IF NOT EXISTS erp.scrap_alert_notes (
  production_order_id UUID PRIMARY KEY,
  company_code VARCHAR(16) NOT NULL,
  cause_note TEXT NOT NULL,
  updated_by VARCHAR(100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
