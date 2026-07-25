-- ERP Core V4 FI — 미수금(AR) + 매출인식. Invoice 발행 시 생성.
CREATE TABLE erp.ar_entries (
    id           UUID PRIMARY KEY,
    invoice_id   UUID NOT NULL REFERENCES erp.invoices(id),
    customer_id  UUID NOT NULL REFERENCES erp.customers(id),
    amount       NUMERIC(18,4) NOT NULL,
    currency     VARCHAR(3) NOT NULL,
    due_date     TIMESTAMP,
    status       VARCHAR(20) NOT NULL DEFAULT 'OPEN'
                 CHECK (status IN ('OPEN','PAID')),
    created_at   TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_ar_entries_customer_status ON erp.ar_entries(customer_id, status);

CREATE TABLE erp.revenue_recognitions (
    id             UUID PRIMARY KEY,
    invoice_id     UUID NOT NULL REFERENCES erp.invoices(id),
    amount         NUMERIC(18,4) NOT NULL,
    currency       VARCHAR(3) NOT NULL,
    recognized_at  TIMESTAMP NOT NULL,
    created_at     TIMESTAMP NOT NULL DEFAULT NOW()
);
