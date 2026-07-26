-- CRM Outbox의 Event Archive 전달 상태를 업무 소비자 전달 상태와 분리한다.
ALTER TABLE crm.outbox ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS ix_crm_outbox_archived ON crm.outbox (archived_at, created_at) WHERE archived_at IS NULL;
