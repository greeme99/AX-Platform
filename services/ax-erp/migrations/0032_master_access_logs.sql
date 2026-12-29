-- Wave AJ (Bizentro UniERP): Sensitive Master Data Access Log

CREATE TABLE IF NOT EXISTS erp.master_access_logs (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    resource_type VARCHAR(64) NOT NULL,
    resource_key VARCHAR(120) NOT NULL,
    access_action VARCHAR(24) NOT NULL DEFAULT 'VIEW',
    actor_sub VARCHAR(120),
    accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_master_access_logs_company
    ON erp.master_access_logs (company_code, accessed_at DESC);
