-- AX-ERP Wave 1 O2C schema (1:1 parity with AX-Platform/platform/apps/erp/prisma/schema.prisma)
CREATE SCHEMA IF NOT EXISTS erp;

CREATE TABLE IF NOT EXISTS erp.code_rules (
    entity   VARCHAR(30)  PRIMARY KEY,
    pattern  VARCHAR(100) NOT NULL,
    last_seq BIGINT       NOT NULL DEFAULT 0
);

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('CUSTOMER',             'CUST-{SEQ:06}', 0),
    ('SALES_ORDER',          'SO-{SEQ:06}',   0),
    ('SHIPMENT_INSTRUCTION', 'SI-{SEQ:06}',   0),
    ('INVOICE',              'INV-{SEQ:06}',  0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.customers (
    id             UUID           PRIMARY KEY,
    customer_code  VARCHAR(50)    NOT NULL UNIQUE,
    customer_name  VARCHAR(200)   NOT NULL,
    mdm_partner_id UUID,
    country_code   VARCHAR(2)     NOT NULL DEFAULT 'KR',
    currency       VARCHAR(3)     NOT NULL DEFAULT 'KRW',
    payment_term   VARCHAR(50),
    credit_limit   NUMERIC(18, 2) NOT NULL DEFAULT 0,
    grade          VARCHAR(10),
    status         VARCHAR(20)    NOT NULL DEFAULT 'ACTIVE',
    company_code   VARCHAR(10)    NOT NULL,
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS erp.sales_orders (
    id                    UUID        PRIMARY KEY,
    order_no              VARCHAR(50) NOT NULL UNIQUE,
    customer_id           UUID        NOT NULL REFERENCES erp.customers(id),
    customer_po_no        VARCHAR(50),
    company_code          VARCHAR(10) NOT NULL,
    currency              VARCHAR(3)  NOT NULL DEFAULT 'KRW',
    status                VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    requested_delivery_at TIMESTAMPTZ,
    ordered_at            TIMESTAMPTZ,
    version               INTEGER     NOT NULL DEFAULT 1,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ,
    CONSTRAINT uq_sales_orders_customer_po UNIQUE (customer_id, customer_po_no)
);

CREATE INDEX IF NOT EXISTS idx_sales_orders_status ON erp.sales_orders(status);

CREATE TABLE IF NOT EXISTS erp.sales_order_lines (
    id                    UUID           PRIMARY KEY,
    sales_order_id        UUID           NOT NULL REFERENCES erp.sales_orders(id) ON DELETE CASCADE,
    line_no               INTEGER        NOT NULL,
    item_id               UUID           NOT NULL,
    quantity              NUMERIC(15, 3) NOT NULL,
    uom                   VARCHAR(10)    NOT NULL,
    unit_price            NUMERIC(18, 4) NOT NULL DEFAULT 0,
    requested_delivery_at TIMESTAMPTZ,
    ship_instructed_qty   NUMERIC(15, 3) NOT NULL DEFAULT 0,
    issued_qty            NUMERIC(15, 3) NOT NULL DEFAULT 0,
    CONSTRAINT uq_sales_order_lines_order_line UNIQUE (sales_order_id, line_no)
);

CREATE TABLE IF NOT EXISTS erp.shipment_instructions (
    id                UUID        PRIMARY KEY,
    instruction_no    VARCHAR(50) NOT NULL UNIQUE,
    sales_order_id    UUID        NOT NULL REFERENCES erp.sales_orders(id),
    warehouse_code    VARCHAR(30) NOT NULL,
    version           INTEGER     NOT NULL DEFAULT 1,
    status            VARCHAR(20) NOT NULL DEFAULT 'ISSUED',
    requested_ship_at TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_shipment_instructions_order ON erp.shipment_instructions(sales_order_id);

CREATE TABLE IF NOT EXISTS erp.shipment_instruction_lines (
    id                      UUID           PRIMARY KEY,
    shipment_instruction_id UUID           NOT NULL REFERENCES erp.shipment_instructions(id) ON DELETE CASCADE,
    sales_order_line_id     UUID           NOT NULL,
    item_id                 UUID           NOT NULL,
    instructed_qty          NUMERIC(15, 3) NOT NULL,
    issued_qty              NUMERIC(15, 3) NOT NULL DEFAULT 0,
    uom                     VARCHAR(10)    NOT NULL
);

CREATE TABLE IF NOT EXISTS erp.billing_dues (
    id                  UUID           PRIMARY KEY,
    sales_order_id      UUID           NOT NULL,
    sales_order_line_id UUID           NOT NULL,
    item_id             UUID           NOT NULL,
    quantity            NUMERIC(15, 3) NOT NULL,
    amount              NUMERIC(18, 4) NOT NULL,
    currency            VARCHAR(3)     NOT NULL,
    status              VARCHAR(20)    NOT NULL DEFAULT 'PENDING',
    source_event_id     UUID           NOT NULL,
    invoice_id          UUID,
    created_at          TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_billing_dues_order_status ON erp.billing_dues(sales_order_id, status);

CREATE TABLE IF NOT EXISTS erp.invoices (
    id             UUID           PRIMARY KEY,
    invoice_no     VARCHAR(50)    NOT NULL UNIQUE,
    sales_order_id UUID           NOT NULL,
    customer_id    UUID           NOT NULL,
    company_code   VARCHAR(10)    NOT NULL,
    currency       VARCHAR(3)     NOT NULL,
    total_amount   NUMERIC(18, 4) NOT NULL,
    status         VARCHAR(20)    NOT NULL DEFAULT 'ISSUED',
    issued_at      TIMESTAMPTZ    NOT NULL,
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoices_order ON erp.invoices(sales_order_id);

CREATE TABLE IF NOT EXISTS erp.invoice_lines (
    id                  UUID           PRIMARY KEY,
    invoice_id          UUID           NOT NULL REFERENCES erp.invoices(id) ON DELETE CASCADE,
    sales_order_line_id UUID           NOT NULL,
    item_id             UUID           NOT NULL,
    quantity            NUMERIC(15, 3) NOT NULL,
    amount              NUMERIC(18, 4) NOT NULL
);

CREATE TABLE IF NOT EXISTS erp.ar_entries (
    id          UUID           PRIMARY KEY,
    invoice_id  UUID           NOT NULL,
    customer_id UUID           NOT NULL,
    amount      NUMERIC(18, 4) NOT NULL,
    currency    VARCHAR(3)     NOT NULL,
    due_date    TIMESTAMPTZ,
    status      VARCHAR(20)    NOT NULL DEFAULT 'OPEN',
    created_at  TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ar_entries_customer_status ON erp.ar_entries(customer_id, status);

CREATE TABLE IF NOT EXISTS erp.revenue_recognitions (
    id            UUID           PRIMARY KEY,
    invoice_id    UUID           NOT NULL,
    amount        NUMERIC(18, 4) NOT NULL,
    currency      VARCHAR(3)     NOT NULL,
    recognized_at TIMESTAMPTZ    NOT NULL,
    created_at    TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS erp.item_references (
    item_id           UUID         PRIMARY KEY,
    item_code         VARCHAR(50)  NOT NULL UNIQUE,
    item_name         VARCHAR(200) NOT NULL,
    item_type         VARCHAR(20)  NOT NULL DEFAULT 'PRODUCT',
    base_uom          VARCHAR(10)  NOT NULL DEFAULT 'EA',
    revision          VARCHAR(20)  NOT NULL DEFAULT 'A',
    status            VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
    company_code      VARCHAR(10)  NOT NULL,
    source_updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_item_references_company_status ON erp.item_references(company_code, status);

CREATE TABLE IF NOT EXISTS erp.warehouse_references (
    warehouse_id      UUID         PRIMARY KEY,
    company_code      VARCHAR(10)  NOT NULL,
    warehouse_code    VARCHAR(30)  NOT NULL,
    warehouse_name    VARCHAR(120) NOT NULL,
    status            VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
    source_updated_at TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_warehouse_references_company_code UNIQUE (company_code, warehouse_code)
);

CREATE INDEX IF NOT EXISTS idx_warehouse_references_company_status ON erp.warehouse_references(company_code, status);

CREATE TABLE IF NOT EXISTS erp.inbox_events (
    event_id     UUID         PRIMARY KEY,
    type         VARCHAR(200) NOT NULL,
    processed_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS erp.outbox (
    id           UUID         PRIMARY KEY,
    type         VARCHAR(200) NOT NULL,
    source       VARCHAR(100) NOT NULL,
    time         TIMESTAMPTZ  NOT NULL,
    payload      JSONB        NOT NULL,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ,
    archived_at  TIMESTAMPTZ,
    attempts     INTEGER      NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_outbox_published_at ON erp.outbox(published_at);
CREATE INDEX IF NOT EXISTS idx_outbox_archived_created ON erp.outbox(archived_at, created_at);
