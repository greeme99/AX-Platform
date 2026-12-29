-- AX-ERP Phase 2 FI/CO (Double-entry journal, AR/AP, period close lock; strictly additive)

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('JOURNAL_ENTRY', 'JE-{SEQ:06}', 0),
    ('AP_ENTRY',      'AP-{SEQ:06}', 0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.gl_accounts (
    account_code VARCHAR(20)  PRIMARY KEY,
    account_name VARCHAR(100) NOT NULL,
    account_type VARCHAR(20)  NOT NULL, -- ASSET | LIABILITY | EQUITY | REVENUE | EXPENSE
    active       BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

INSERT INTO erp.gl_accounts (account_code, account_name, account_type) VALUES
    ('1100', '현금및현금성자산', 'ASSET'),
    ('1200', '매출채권(AR)',     'ASSET'),
    ('1300', '재고자산',         'ASSET'),
    ('2100', '매입채무(AP)',     'LIABILITY'),
    ('3100', '자본금',           'EQUITY'),
    ('4100', '제품매출',         'REVENUE'),
    ('5100', '매출원가',         'EXPENSE')
ON CONFLICT (account_code) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.fiscal_period_closes (
    id           UUID         PRIMARY KEY,
    company_code VARCHAR(10)  NOT NULL,
    period_key   VARCHAR(7)   NOT NULL, -- YYYY-MM
    closed_by    VARCHAR(100),
    closed_at    TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_fiscal_period_close UNIQUE (company_code, period_key)
);

CREATE TABLE IF NOT EXISTS erp.journal_entries (
    id           UUID           PRIMARY KEY,
    entry_no     VARCHAR(50)    NOT NULL UNIQUE,
    company_code VARCHAR(10)    NOT NULL,
    entry_date   TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    period_key   VARCHAR(7)     NOT NULL, -- YYYY-MM
    currency     VARCHAR(3)     NOT NULL DEFAULT 'KRW',
    description  VARCHAR(255)   NOT NULL,
    ref_type     VARCHAR(40),
    ref_id       UUID,
    status       VARCHAR(20)    NOT NULL DEFAULT 'POSTED', -- POSTED | REVERSED
    created_by   VARCHAR(100),
    created_at   TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_journal_entries_period ON erp.journal_entries(company_code, period_key);

CREATE TABLE IF NOT EXISTS erp.journal_entry_lines (
    id               UUID           PRIMARY KEY,
    journal_entry_id UUID           NOT NULL REFERENCES erp.journal_entries(id) ON DELETE CASCADE,
    line_no          INTEGER        NOT NULL,
    account_code     VARCHAR(20)    NOT NULL REFERENCES erp.gl_accounts(account_code),
    debit            NUMERIC(18, 4) NOT NULL DEFAULT 0,
    credit           NUMERIC(18, 4) NOT NULL DEFAULT 0,
    memo             VARCHAR(255),
    CONSTRAINT uq_je_line_no UNIQUE (journal_entry_id, line_no)
);

CREATE TABLE IF NOT EXISTS erp.ap_entries (
    id                UUID           PRIMARY KEY,
    ap_no             VARCHAR(50)    NOT NULL UNIQUE,
    vendor_id         UUID           NOT NULL REFERENCES erp.vendors(id),
    purchase_order_id UUID           REFERENCES erp.purchase_orders(id),
    company_code      VARCHAR(10)    NOT NULL,
    amount            NUMERIC(18, 4) NOT NULL,
    currency          VARCHAR(3)     NOT NULL DEFAULT 'KRW',
    due_date          TIMESTAMPTZ,
    status            VARCHAR(20)    NOT NULL DEFAULT 'OPEN', -- OPEN | PAID
    paid_at           TIMESTAMPTZ,
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ap_entries_vendor_status ON erp.ap_entries(vendor_id, status);
