-- Wave M (SAP S/4HANA): AR/AP Clearing Ledger (F-32/F-44) & Monthly Closing Checklist (FI-007)

CREATE TABLE IF NOT EXISTS erp.ar_ap_clearings (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    entry_type VARCHAR(4) NOT NULL CHECK (entry_type IN ('AR', 'AP')),
    entry_id UUID NOT NULL,
    clearing_no VARCHAR(40) NOT NULL UNIQUE,
    cleared_amount NUMERIC(18, 2) NOT NULL CHECK (cleared_amount > 0),
    currency VARCHAR(8) NOT NULL DEFAULT 'KRW',
    payment_ref VARCHAR(80),
    clearing_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ar_ap_clearings_entry
    ON erp.ar_ap_clearings (entry_type, entry_id);
CREATE INDEX IF NOT EXISTS idx_ar_ap_clearings_company_date
    ON erp.ar_ap_clearings (company_code, clearing_date DESC);

CREATE TABLE IF NOT EXISTS erp.closing_checklist_items (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    period_key VARCHAR(7) NOT NULL,
    check_code VARCHAR(32) NOT NULL,
    title VARCHAR(160) NOT NULL,
    category VARCHAR(32) NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE', 'BLOCKED')),
    checked_by VARCHAR(120),
    checked_at TIMESTAMPTZ,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, period_key, check_code)
);

CREATE INDEX IF NOT EXISTS idx_closing_checklist_period
    ON erp.closing_checklist_items (company_code, period_key, check_code);
