-- Wave U (SAP S/4HANA): Bank Statement Transactions (FF67) & AR/AP Matching

CREATE TABLE IF NOT EXISTS erp.bank_transactions (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    bank_account VARCHAR(64) NOT NULL DEFAULT 'KR-MAIN-01',
    tx_no VARCHAR(40) NOT NULL UNIQUE,
    tx_type VARCHAR(16) NOT NULL CHECK (tx_type IN ('DEPOSIT', 'WITHDRAW')),
    amount NUMERIC(18, 2) NOT NULL CHECK (amount > 0),
    currency VARCHAR(8) NOT NULL DEFAULT 'KRW',
    counterparty VARCHAR(160),
    tx_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    match_status VARCHAR(16) NOT NULL DEFAULT 'UNMATCHED' CHECK (match_status IN ('UNMATCHED', 'MATCHED')),
    matched_entry_type VARCHAR(4) CHECK (matched_entry_type IN ('AR', 'AP')),
    matched_entry_id UUID,
    matched_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bank_transactions_lookup
    ON erp.bank_transactions (company_code, match_status, tx_date DESC);
