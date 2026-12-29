-- 0013_audit_and_period_lock.sql
-- Wave A (SAP Data Integrity): Immutable audit logs + fiscal period close unique lock

CREATE TABLE IF NOT EXISTS erp.audit_logs (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    plant_code VARCHAR(16) NOT NULL DEFAULT 'P01',
    table_name VARCHAR(64) NOT NULL,
    pk_value VARCHAR(128) NOT NULL,
    action VARCHAR(32) NOT NULL,
    before_json JSONB,
    after_json JSONB,
    actor_sub VARCHAR(128),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_erp_audit_logs_created_at
    ON erp.audit_logs (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_erp_audit_logs_table_pk
    ON erp.audit_logs (table_name, pk_value);

CREATE UNIQUE INDEX IF NOT EXISTS ux_fiscal_period_closes_company_period
    ON erp.fiscal_period_closes (company_code, period_key);
