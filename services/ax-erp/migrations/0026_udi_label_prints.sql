-- Wave T (Bizentro UniERP): MFDS-first UDI Label Print History (FDA/EU_MDR extensible)

CREATE TABLE IF NOT EXISTS erp.udi_label_prints (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    regulator VARCHAR(16) NOT NULL DEFAULT 'MFDS' CHECK (regulator IN ('MFDS', 'FDA', 'EU_MDR')),
    udi_code VARCHAR(120) NOT NULL,
    item_code VARCHAR(80) NOT NULL,
    lot_no VARCHAR(80) NOT NULL,
    serial_no VARCHAR(80),
    copies INT NOT NULL DEFAULT 1 CHECK (copies > 0),
    printed_by VARCHAR(120),
    printed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_udi_label_prints_lookup
    ON erp.udi_label_prints (company_code, printed_at DESC);
