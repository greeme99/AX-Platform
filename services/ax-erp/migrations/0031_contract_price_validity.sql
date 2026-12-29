-- Wave AC (SAP S/4HANA): Contract & Price Validity Window Management

CREATE TABLE IF NOT EXISTS erp.contract_price_windows (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    customer_code VARCHAR(64) NOT NULL,
    item_code VARCHAR(80) NOT NULL,
    unit_price NUMERIC(18, 2) NOT NULL CHECK (unit_price >= 0),
    currency VARCHAR(8) NOT NULL DEFAULT 'KRW',
    valid_from DATE NOT NULL,
    valid_to DATE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (valid_to >= valid_from)
);

CREATE INDEX IF NOT EXISTS idx_contract_price_windows_lookup
    ON erp.contract_price_windows (company_code, valid_to);
