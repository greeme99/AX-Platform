-- AX-ERP Enterprise Extension Phase 1: Sales Quotes / Returns (RMA) & Procurement PR / Vendor Evaluations
-- Strictly additive to Wave 1 + Phase 2 erp schema.

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('SALES_QUOTE',      'QT-{SEQ:06}',  0),
    ('SALES_RETURN',     'RMA-{SEQ:06}', 0),
    ('PURCHASE_REQUEST', 'PR-{SEQ:06}',  0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.sales_quotes (
    id            UUID           PRIMARY KEY,
    quote_no      VARCHAR(50)    NOT NULL UNIQUE,
    customer_id   UUID           NOT NULL REFERENCES erp.customers(id),
    company_code  VARCHAR(10)    NOT NULL,
    currency      VARCHAR(3)     NOT NULL DEFAULT 'KRW',
    total_amount  NUMERIC(18, 4) NOT NULL DEFAULT 0,
    status        VARCHAR(20)    NOT NULL DEFAULT 'DRAFT', -- DRAFT | SENT | ACCEPTED | REJECTED
    valid_until   TIMESTAMPTZ,
    created_at    TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS erp.sales_returns (
    id             UUID           PRIMARY KEY,
    return_no      VARCHAR(50)    NOT NULL UNIQUE,
    sales_order_id UUID           NOT NULL REFERENCES erp.sales_orders(id),
    customer_id    UUID           NOT NULL REFERENCES erp.customers(id),
    company_code   VARCHAR(10)    NOT NULL,
    item_id        UUID           NOT NULL,
    quantity       NUMERIC(15, 3) NOT NULL,
    reason         TEXT,
    status         VARCHAR(20)    NOT NULL DEFAULT 'REQUESTED', -- REQUESTED | APPROVED | RECEIVED | REJECTED
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS erp.purchase_requests (
    id           UUID           PRIMARY KEY,
    pr_no        VARCHAR(50)    NOT NULL UNIQUE,
    item_id      UUID           NOT NULL,
    company_code VARCHAR(10)    NOT NULL,
    quantity     NUMERIC(15, 3) NOT NULL,
    uom          VARCHAR(10)    NOT NULL DEFAULT 'EA',
    needed_by    TIMESTAMPTZ,
    reason       TEXT,
    status       VARCHAR(20)    NOT NULL DEFAULT 'DRAFT', -- DRAFT | APPROVED | REJECTED | ORDERED
    created_at   TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS erp.vendor_evaluations (
    id             UUID           PRIMARY KEY,
    vendor_id      UUID           NOT NULL REFERENCES erp.vendors(id),
    eval_period    VARCHAR(7)     NOT NULL, -- YYYY-MM
    quality_score  NUMERIC(5, 2)  NOT NULL,
    delivery_score NUMERIC(5, 2)  NOT NULL,
    price_score    NUMERIC(5, 2)  NOT NULL,
    total_score    NUMERIC(5, 2)  NOT NULL,
    grade          VARCHAR(2)     NOT NULL, -- A | B | C | D
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vendor_evals_vendor ON erp.vendor_evaluations(vendor_id, eval_period);
