-- Wave P (Bizentro UniERP): Intercompany Elimination Journal & Domestic KR_VAT_10 Return Support

CREATE TABLE IF NOT EXISTS erp.ic_eliminations (
    id UUID PRIMARY KEY,
    elimination_no VARCHAR(40) NOT NULL UNIQUE,
    period_key VARCHAR(7) NOT NULL,
    pair_id UUID NOT NULL,
    seller_company_code VARCHAR(16) NOT NULL,
    buyer_company_code VARCHAR(16) NOT NULL,
    eliminated_amount NUMERIC(18, 2) NOT NULL CHECK (eliminated_amount >= 0),
    currency VARCHAR(8) NOT NULL DEFAULT 'KRW',
    journal_entry_id UUID,
    status VARCHAR(16) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'REVERSED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pair_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_ic_eliminations_period
    ON erp.ic_eliminations (period_key, created_at DESC);
