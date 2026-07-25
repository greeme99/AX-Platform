-- 001. Event Archive 초기 스키마 (ADR-024, 문서 26 §3)
-- 멱등 DDL. 반복 실행해도 안전하다.
-- 목적. 전사 이벤트를 append-only로 원문 보관해 P4 EIS의 데이터 소스와 재처리 원본을 만든다.
--
-- ⚠ P-B9. 이 테이블은 이벤트를 "수신"하지만 소비자가 아니다.
--    21 부채대장의 "소비자" 칸에 archive를 적을 수 없다. 아카이브 수신으로 부채 등급은 바뀌지 않는다.

CREATE SCHEMA IF NOT EXISTS archive;

CREATE TABLE IF NOT EXISTS archive.event_log (
  event_id       uuid         PRIMARY KEY,          -- CloudEvent id. 멱등의 유일 근거
  type           varchar(200) NOT NULL,
  source         varchar(100) NOT NULL,
  event_time     timestamptz  NOT NULL,             -- CloudEvent time (발생 시각)
  subject        varchar(200),                      -- 선택. 상관 조회용
  payload        jsonb        NOT NULL,             -- CloudEvent 봉투 전체 (data 포함)
  schema_version varchar(20),                       -- @ax/event-schema 버전
  received_at    timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_event_log_type_time ON archive.event_log (type, event_time DESC);
CREATE INDEX IF NOT EXISTS ix_event_log_time      ON archive.event_log (event_time DESC);
CREATE INDEX IF NOT EXISTS ix_event_log_source    ON archive.event_log (source, event_time DESC);
CREATE INDEX IF NOT EXISTS ix_event_log_payload   ON archive.event_log USING gin (payload jsonb_path_ops);

COMMENT ON TABLE archive.event_log IS
  'Append-only 이벤트 원문 보관 (ADR-024 A-2). UPDATE·DELETE 금지. P-B9 — 소비자로 집계하지 않는다';
