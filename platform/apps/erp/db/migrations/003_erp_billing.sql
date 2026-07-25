-- ERP Core V3 FI Billing — 출고완료 근거 Billing Due + Invoice 발행. proposal §2.5.
CREATE TABLE erp.billing_dues (
    id                    UUID PRIMARY KEY,
    sales_order_id        UUID NOT NULL REFERENCES erp.sales_orders(id),
    sales_order_line_id   UUID NOT NULL,
    item_id               UUID NOT NULL,
    quantity              NUMERIC(15,3) NOT NULL,
    amount                NUMERIC(18,4) NOT NULL,
    currency              VARCHAR(3) NOT NULL,
    status                VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                          CHECK (status IN ('PENDING','BILLED')),
    source_event_id       UUID NOT NULL,
    invoice_id            UUID,
    created_at            TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_billing_dues_so_status ON erp.billing_dues(sales_order_id, status);

CREATE TABLE erp.invoices (
    id             UUID PRIMARY KEY,
    invoice_no     VARCHAR(50) NOT NULL UNIQUE,
    sales_order_id UUID NOT NULL REFERENCES erp.sales_orders(id),
    customer_id    UUID NOT NULL REFERENCES erp.customers(id),
    company_code   VARCHAR(10) NOT NULL,
    currency       VARCHAR(3) NOT NULL,
    total_amount   NUMERIC(18,4) NOT NULL,
    status         VARCHAR(20) NOT NULL DEFAULT 'ISSUED',
    issued_at      TIMESTAMP NOT NULL,
    created_at     TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_invoices_so ON erp.invoices(sales_order_id);

CREATE TABLE erp.invoice_lines (
    id                   UUID PRIMARY KEY,
    invoice_id           UUID NOT NULL REFERENCES erp.invoices(id) ON DELETE CASCADE,
    sales_order_line_id  UUID NOT NULL,
    item_id              UUID NOT NULL,
    quantity             NUMERIC(15,3) NOT NULL,
    amount               NUMERIC(18,4) NOT NULL
);

-- Invoice 채번 규칙
INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES ('INVOICE', 'INV-{SEQ:8}', 0);
