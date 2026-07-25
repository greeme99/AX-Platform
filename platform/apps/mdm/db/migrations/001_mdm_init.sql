-- MDM 서비스 초기 스키마. 07_MDM_모델설계서 v1.0 (Approved 2026-07-17) §4 기준.
-- 품목·BOM·거래처의 과도기 SSOT (ADR-007). P3에서 제품 계열 원천을 PLM으로 이관한다.

CREATE SCHEMA IF NOT EXISTS mdm;

-- ============ 기준 코드 ============

CREATE TABLE mdm.uoms (
    code        VARCHAR(10) PRIMARY KEY,
    name        VARCHAR(50) NOT NULL,
    category    VARCHAR(20) NOT NULL CHECK (category IN ('COUNT','WEIGHT','LENGTH','VOLUME','TIME'))
);

CREATE TABLE mdm.code_values (
    code_type   VARCHAR(30) NOT NULL,
    code        VARCHAR(30) NOT NULL,
    name        VARCHAR(100) NOT NULL,
    sort_order  INT,
    is_active   BOOLEAN NOT NULL DEFAULT true,
    PRIMARY KEY (code_type, code)
);

CREATE TABLE mdm.code_rules (
    entity      VARCHAR(20) PRIMARY KEY CHECK (entity IN ('ITEM','PARTNER')),
    pattern     VARCHAR(100) NOT NULL,
    last_seq    BIGINT NOT NULL DEFAULT 0
);

-- ============ 품목 Core (D1~D4, D7~D9) ============

CREATE TABLE mdm.items (
    id              UUID PRIMARY KEY,
    item_code       VARCHAR(50) NOT NULL UNIQUE,
    item_name       VARCHAR(200) NOT NULL,
    item_name_en    VARCHAR(200),
    item_type       VARCHAR(20) NOT NULL
                    CHECK (item_type IN ('PRODUCT','SEMI_PRODUCT','RAW_MATERIAL','COMPONENT','CONSUMABLE')),
    item_group      VARCHAR(50),
    base_uom        VARCHAR(10) NOT NULL REFERENCES mdm.uoms(code),
    spec            VARCHAR(500),
    revision        VARCHAR(20) NOT NULL DEFAULT 'A',
    drawing_no      VARCHAR(100),
    status          VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','ACTIVE','INACTIVE','OBSOLETE')),
    company_code    VARCHAR(10) NOT NULL,
    plant_code      VARCHAR(10),
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    created_by      VARCHAR(50),
    updated_at      TIMESTAMP,
    updated_by      VARCHAR(50),
    deleted_at      TIMESTAMP,
    version         INT NOT NULL DEFAULT 1
);

CREATE INDEX idx_items_type ON mdm.items(item_type);
CREATE INDEX idx_items_status ON mdm.items(status) WHERE status = 'ACTIVE';
CREATE INDEX idx_items_company_plant ON mdm.items(company_code, plant_code);

-- ============ BOM (D5, D7) ============

CREATE TABLE mdm.boms (
    id              UUID PRIMARY KEY,
    parent_item_id  UUID NOT NULL REFERENCES mdm.items(id),
    bom_type        VARCHAR(20) NOT NULL DEFAULT 'EBOM',
    version         VARCHAR(20) NOT NULL DEFAULT '1',
    effective_from  DATE NOT NULL,
    effective_to    DATE,
    status          VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','ACTIVE','INACTIVE','OBSOLETE')),
    company_code    VARCHAR(10) NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    created_by      VARCHAR(50),
    updated_at      TIMESTAMP,
    updated_by      VARCHAR(50),
    deleted_at      TIMESTAMP,
    version_no      INT NOT NULL DEFAULT 1,
    UNIQUE (parent_item_id, bom_type, version)
);

CREATE TABLE mdm.bom_lines (
    id                  UUID PRIMARY KEY,
    bom_id              UUID NOT NULL REFERENCES mdm.boms(id) ON DELETE CASCADE,
    sequence            INT NOT NULL,
    component_item_id   UUID NOT NULL REFERENCES mdm.items(id),
    quantity            NUMERIC(15,6) NOT NULL CHECK (quantity > 0),
    scrap_rate          NUMERIC(5,4) NOT NULL DEFAULT 0 CHECK (scrap_rate >= 0 AND scrap_rate < 1),
    note                VARCHAR(500),
    UNIQUE (bom_id, sequence)
);

CREATE INDEX idx_bom_lines_component ON mdm.bom_lines(component_item_id);

-- PP_MRP 소비용 평면 뷰. 최신 유효 ACTIVE 버전만 전개한다.
CREATE VIEW mdm.v_bom_flat AS
SELECT b.parent_item_id, l.component_item_id, l.quantity AS qty_per
FROM mdm.boms b
JOIN mdm.bom_lines l ON l.bom_id = b.id
WHERE b.status = 'ACTIVE'
  AND CURRENT_DATE >= b.effective_from
  AND (b.effective_to IS NULL OR CURRENT_DATE <= b.effective_to);

-- ============ 거래처 (D6) ============

CREATE TABLE mdm.partners (
    id              UUID PRIMARY KEY,
    partner_code    VARCHAR(50) NOT NULL UNIQUE,
    partner_name    VARCHAR(200) NOT NULL,
    biz_reg_no      VARCHAR(20),
    country_code    VARCHAR(2) NOT NULL DEFAULT 'KR',
    contact         VARCHAR(200),
    status          VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                    CHECK (status IN ('DRAFT','ACTIVE','INACTIVE','OBSOLETE')),
    company_code    VARCHAR(10) NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    created_by      VARCHAR(50),
    updated_at      TIMESTAMP,
    updated_by      VARCHAR(50),
    deleted_at      TIMESTAMP,
    version         INT NOT NULL DEFAULT 1
);

-- 중복 검출 키(Q1). 사업자번호는 NULL 허용하되 값이 있으면 유일.
CREATE UNIQUE INDEX uq_partners_biz_reg_no ON mdm.partners(biz_reg_no) WHERE biz_reg_no IS NOT NULL;

CREATE TABLE mdm.partner_roles (
    id              UUID PRIMARY KEY,
    partner_id      UUID NOT NULL REFERENCES mdm.partners(id) ON DELETE CASCADE,
    role            VARCHAR(20) NOT NULL CHECK (role IN ('CUSTOMER','VENDOR')),
    payment_term    VARCHAR(50),
    currency        VARCHAR(3),
    is_active       BOOLEAN NOT NULL DEFAULT true,
    UNIQUE (partner_id, role)
);

-- ERP 호환 뷰
CREATE VIEW mdm.v_customers AS
SELECT p.id, p.partner_code, p.partner_name, p.biz_reg_no, p.country_code, p.contact,
       p.status, p.company_code, r.payment_term, r.currency
FROM mdm.partners p
JOIN mdm.partner_roles r ON r.partner_id = p.id AND r.role = 'CUSTOMER' AND r.is_active;

CREATE VIEW mdm.v_vendors AS
SELECT p.id, p.partner_code, p.partner_name, p.biz_reg_no, p.country_code, p.contact,
       p.status, p.company_code, r.payment_term, r.currency
FROM mdm.partners p
JOIN mdm.partner_roles r ON r.partner_id = p.id AND r.role = 'VENDOR' AND r.is_active;

-- ============ 초기 기준 데이터 ============

INSERT INTO mdm.uoms (code, name, category) VALUES
 ('EA','개','COUNT'), ('SET','세트','COUNT'),
 ('KG','킬로그램','WEIGHT'), ('G','그램','WEIGHT'),
 ('M','미터','LENGTH'), ('MM','밀리미터','LENGTH'),
 ('L','리터','VOLUME'), ('ML','밀리리터','VOLUME'),
 ('HR','시간','TIME'), ('MIN','분','TIME');

INSERT INTO mdm.code_rules (entity, pattern, last_seq) VALUES
 ('ITEM', '{TYPE:2}-{SEQ:6}', 0),
 ('PARTNER', 'PT-{SEQ:5}', 0);
