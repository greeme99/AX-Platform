-- 17. MDM 품목 참조 Projection(ADR-025). main의 db/migrations/002_qms_mdm_sync.sql과 같은 테이블을 Prisma 이력에 올린다.
-- 002가 이미 적용된 DB도 있으므로 IF NOT EXISTS로 멱등하게 만든다.
CREATE TABLE IF NOT EXISTS "qms"."item_references" (
    "item_id" UUID NOT NULL,
    "item_code" VARCHAR(50) NOT NULL,
    "item_name" VARCHAR(200) NOT NULL,
    "item_type" VARCHAR(20) NOT NULL DEFAULT 'PRODUCT',
    "base_uom" VARCHAR(10) NOT NULL DEFAULT 'EA',
    "revision" VARCHAR(20) NOT NULL DEFAULT 'A',
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "company_code" VARCHAR(32) NOT NULL DEFAULT 'AX',
    "source_updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "item_references_pkey" PRIMARY KEY ("item_id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "item_references_item_code_key" ON "qms"."item_references"("item_code");
CREATE INDEX IF NOT EXISTS "item_references_company_code_status_idx" ON "qms"."item_references"("company_code", "status");
