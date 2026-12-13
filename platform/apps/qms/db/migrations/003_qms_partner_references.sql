-- 003. QMS 거래처 참조 Projection (MASTER_DATA_STANDARD v1 G7, ADR-025 §3.2). 멱등 DDL.
-- 공급사 SCAR·고객 클레임에서 partner 참조 정합성을 보장한다. 쓰기는 MDM 이벤트 소비자만.
CREATE TABLE IF NOT EXISTS qms.partner_references (
    partner_id        UUID         PRIMARY KEY,               -- MDM partner UUID
    partner_code      VARCHAR(50)  NOT NULL UNIQUE,
    partner_name      VARCHAR(200) NOT NULL,
    roles             VARCHAR(50)  NOT NULL DEFAULT '',       -- 활성 역할 CSV (CUSTOMER,VENDOR)
    status            VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
    company_code      VARCHAR(32)  NOT NULL DEFAULT 'AX',
    source_version    INT          NOT NULL DEFAULT 0,        -- 단조 가드
    source_updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_qms_partner_refs_company_status ON qms.partner_references (company_code, status);
