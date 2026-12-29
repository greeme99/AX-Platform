-- Wave AB (Bizentro UniERP): Customs HS Code, Country of Origin & Clearance Checklist (LE-003)

CREATE TABLE IF NOT EXISTS erp.customs_hs_codes (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    item_code VARCHAR(80) NOT NULL,
    hs_code VARCHAR(20) NOT NULL,
    origin_country VARCHAR(8) NOT NULL DEFAULT 'KR',
    tariff_rate_pct NUMERIC(6, 2) NOT NULL DEFAULT 0 CHECK (tariff_rate_pct >= 0),
    clearance_status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (clearance_status IN ('PENDING', 'READY', 'CLEARED')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, item_code)
);

CREATE INDEX IF NOT EXISTS idx_customs_hs_company
    ON erp.customs_hs_codes (company_code, clearance_status);
