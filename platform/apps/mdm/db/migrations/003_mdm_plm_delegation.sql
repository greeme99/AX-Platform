-- 003. PLM→MDM 위임 계약 (ADR-023, Project_document/23 §2)
-- 멱등 DDL. 반복 실행해도 안전하다.
-- 목적. PLM Revision 릴리즈 결과를 MDM 품목 원장에 투영하면서
--       MDM의 식별자 채번권(uuidv7)을 유지하고 PLM UUID를 원천 상관키로 보존한다.

-- ---------------------------------------------------------------------------
-- 1. mdm.items 원천 상관 컬럼
--    기존 행은 source_system 기본값 'MANUAL'로 남아 영향이 없다.
-- ---------------------------------------------------------------------------
ALTER TABLE mdm.items
  ADD COLUMN IF NOT EXISTS source_system   varchar(20) NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS source_ref_id   varchar(64),
  ADD COLUMN IF NOT EXISTS source_revision varchar(20);

COMMENT ON COLUMN mdm.items.source_system   IS 'PLM | MANUAL | LEGACY. 품목 원천 시스템 (ADR-023 W-2)';
COMMENT ON COLUMN mdm.items.source_ref_id   IS '원천 시스템의 식별자. PLM의 경우 Product.id (UUID 문자열)';
COMMENT ON COLUMN mdm.items.source_revision IS '마지막으로 반영된 원천 개정코드. 단조 검사 근거 (ADR-023 W-3)';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ck_items_source_system'
  ) THEN
    ALTER TABLE mdm.items
      ADD CONSTRAINT ck_items_source_system
      CHECK (source_system IN ('PLM', 'MANUAL', 'LEGACY'));
  END IF;
END $$;

-- 원천이 있는 품목만 유일. 수기 등록(source_ref_id IS NULL)은 제약을 받지 않는다.
CREATE UNIQUE INDEX IF NOT EXISTS ux_items_source
  ON mdm.items (source_system, source_ref_id)
  WHERE source_ref_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. 멱등 레코드 — 인메모리 Map에서 DB로 승격 (문서 23 §2.2)
--    같은 key + 같은 request_hash  -> 저장된 응답 재생
--    같은 key + 다른 request_hash  -> 409 (키 재사용 오류)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS mdm.idempotency_record (
  key          varchar(128) PRIMARY KEY,
  endpoint     varchar(200) NOT NULL,
  request_hash varchar(64)  NOT NULL,
  status_code  smallint     NOT NULL,
  response     jsonb        NOT NULL,
  created_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_idem_created ON mdm.idempotency_record (created_at);

COMMENT ON TABLE mdm.idempotency_record IS 'Idempotency-Key 응답 저장소. 보존 7일 (문서 23 §2.2, 배치 삭제 미구현 — 23 §7-3)';
