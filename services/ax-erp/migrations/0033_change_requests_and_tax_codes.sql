-- Wave AK (SAP S/4HANA): Sensitive Master Change Request Approval Queue
-- Wave AN (Bizentro UniERP): Multi-entity Tax Code Mapping Master (KR_VAT_10 first)

CREATE TABLE IF NOT EXISTS erp.master_change_requests (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    request_no VARCHAR(40) NOT NULL UNIQUE,
    entity_type VARCHAR(64) NOT NULL,
    entity_key VARCHAR(120) NOT NULL,
    field_name VARCHAR(80) NOT NULL,
    old_value TEXT,
    new_value TEXT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    requested_by VARCHAR(120),
    decided_by VARCHAR(120),
    decided_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_master_change_requests_status
    ON erp.master_change_requests (company_code, status, created_at DESC);

CREATE TABLE IF NOT EXISTS erp.tax_code_mappings (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    tax_code VARCHAR(32) NOT NULL,
    country_code VARCHAR(8) NOT NULL DEFAULT 'KR',
    rate_pct NUMERIC(6, 2) NOT NULL CHECK (rate_pct >= 0),
    description VARCHAR(160) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, tax_code)
);
