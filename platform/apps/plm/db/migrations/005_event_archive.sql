-- PLM Outbox의 Event Archive 보관 완료 시각을 업무 전달 상태와 분리해 기록한다.
ALTER TABLE plm.outbox
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE INDEX IF NOT EXISTS outbox_archived_at_created_at_idx
  ON plm.outbox (archived_at, created_at);
