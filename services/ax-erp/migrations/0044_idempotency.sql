-- 1. API 멱등성 키 테이블 (수주 생성 등)
CREATE TABLE IF NOT EXISTS erp.idempotency_keys (
    key           TEXT         PRIMARY KEY,
    resource_type VARCHAR(50)  NOT NULL,
    resource_id   UUID         NOT NULL,
    request_hash  TEXT         NOT NULL,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 2. billing_dues에 WMS 원장 ID 컬럼 추가 (비즈니스 수준 중복 방지)
ALTER TABLE erp.billing_dues ADD COLUMN IF NOT EXISTS wms_ledger_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_dues_wms_ledger
    ON erp.billing_dues (wms_ledger_id) WHERE wms_ledger_id IS NOT NULL;

-- 3. 같은 CloudEvent ID로 billing_dues 이중 생성 방지
CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_dues_source_event
    ON erp.billing_dues (source_event_id);
