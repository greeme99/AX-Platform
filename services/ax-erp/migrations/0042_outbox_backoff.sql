-- Add next_retry_at for exponential backoff scheduling.
-- NULL means "eligible now" (new events, first attempt).
ALTER TABLE erp.outbox ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;
