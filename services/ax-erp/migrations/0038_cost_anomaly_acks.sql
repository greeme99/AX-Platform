-- Ops Wave 6: Cost Anomaly ACK Tracking
CREATE TABLE IF NOT EXISTS erp.cost_anomaly_acks (
  variance_id UUID PRIMARY KEY,
  company_code VARCHAR(16) NOT NULL,
  ack_note TEXT,
  acked_by VARCHAR(100),
  acked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
