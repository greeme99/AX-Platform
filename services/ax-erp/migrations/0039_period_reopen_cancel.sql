-- Ops Wave 7: Allow CANCELLED status on period reopen requests
ALTER TABLE erp.period_reopen_requests
  DROP CONSTRAINT IF EXISTS period_reopen_requests_status_check;

ALTER TABLE erp.period_reopen_requests
  ADD CONSTRAINT period_reopen_requests_status_check
  CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'));
