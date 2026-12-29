-- Ops Wave 4: Integrity Check Resolution Tracking
ALTER TABLE erp.integrity_check_runs
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(100),
  ADD COLUMN IF NOT EXISTS resolution_note TEXT;
