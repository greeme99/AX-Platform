-- 005. 조직 마스터(회사·사업장) SSOT를 MDM으로 확정한다 (MASTER_DATA_STANDARD v1 결정 1, 2026-12-13 사용자 승인).
-- 멱등 DDL. 표준값: companyCode=AX(STD-ARC-11), plantCode=P01.

CREATE TABLE IF NOT EXISTS mdm.companies (
    company_code  VARCHAR(10)  PRIMARY KEY,
    company_name  VARCHAR(200) NOT NULL,
    country_code  VARCHAR(2)   NOT NULL DEFAULT 'KR',
    currency      VARCHAR(3)   NOT NULL DEFAULT 'KRW',
    status        VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE'
                  CHECK (status IN ('DRAFT','ACTIVE','INACTIVE','OBSOLETE')),
    version       INT          NOT NULL DEFAULT 1,
    created_at    TIMESTAMP    NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMP
);

CREATE TABLE IF NOT EXISTS mdm.plants (
    company_code  VARCHAR(10)  NOT NULL REFERENCES mdm.companies(company_code),
    plant_code    VARCHAR(10)  NOT NULL,
    plant_name    VARCHAR(200) NOT NULL,
    status        VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE'
                  CHECK (status IN ('DRAFT','ACTIVE','INACTIVE','OBSOLETE')),
    version       INT          NOT NULL DEFAULT 1,
    created_at    TIMESTAMP    NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMP,
    PRIMARY KEY (company_code, plant_code)
);

INSERT INTO mdm.companies (company_code, company_name) VALUES ('AX', 'AX 전자')
ON CONFLICT (company_code) DO NOTHING;
INSERT INTO mdm.plants (company_code, plant_code, plant_name) VALUES ('AX', 'P01', 'P01 사업장')
ON CONFLICT (company_code, plant_code) DO NOTHING;
