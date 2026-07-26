-- ERP Outbox의 Event Archive 보관 완료 시각을 업무 전달 상태와 분리해 기록한다 (ADR-024, 문서 26 §8-3).
-- P-B9. archived_at은 보관 여부일 뿐 소비 실적이 아니다.
ALTER TABLE erp.outbox
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE INDEX IF NOT EXISTS outbox_archived_at_created_at_idx
  ON erp.outbox (archived_at, created_at);
