-- 004. MDM Outbox 멀티 타깃 Fan-Out 배달 추적 테이블 (ADR-025, EDP-MDM-032 §3.1)
-- 멱등 DDL. 반복 실행해도 안전하다.
-- 목적. 1건의 MDM 이벤트를 복수 소비 모듈로 독립 팬아웃하고, 부분 실패 시 실패 타깃만 재시도한다.

CREATE TABLE IF NOT EXISTS mdm.outbox_deliveries (
  outbox_id    uuid         NOT NULL REFERENCES mdm.outbox(id) ON DELETE CASCADE,
  target_name  varchar(40)  NOT NULL,
  target_url   varchar(300) NOT NULL,
  status       varchar(20)  NOT NULL DEFAULT 'PENDING',
  attempts     integer      NOT NULL DEFAULT 0,
  last_error   varchar(500),
  delivered_at timestamptz,
  updated_at   timestamptz  NOT NULL DEFAULT now(),
  PRIMARY KEY (outbox_id, target_name)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_outbox_deliveries_status'
  ) THEN
    ALTER TABLE mdm.outbox_deliveries
      ADD CONSTRAINT ck_outbox_deliveries_status
      CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS ix_outbox_deliveries_pending
  ON mdm.outbox_deliveries (status, attempts, updated_at)
  WHERE status <> 'DELIVERED';

COMMENT ON TABLE mdm.outbox_deliveries IS 'MDM Outbox 멀티 타깃 Fan-Out 소비자별 배달 상태 추적 (ADR-025)';
