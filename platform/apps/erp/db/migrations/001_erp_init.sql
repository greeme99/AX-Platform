-- ERP Core 초기 스키마 — 거래처·수주 + Outbox + 채번규칙. ADR-002/005/007/015.
CREATE SCHEMA IF NOT EXISTS erp;

CREATE TABLE erp.code_rules (
    entity      VARCHAR(30) PRIMARY KEY,
    pattern     VARCHAR(100) NOT NULL,
    last_seq    BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE erp.customers (
    id              UUID PRIMARY KEY,
    customer_code   VARCHAR(50) NOT NULL UNIQUE,
    customer_name   VARCHAR(200) NOT NULL,
    mdm_partner_id  UUID,
    country_code    VARCHAR(2) NOT NULL DEFAULT 'KR',
    currency        VARCHAR(3) NOT NULL DEFAULT 'KRW',
    payment_term    VARCHAR(50),
    credit_limit    NUMERIC(18,2) NOT NULL DEFAULT 0,
    grade           VARCHAR(10),
    status          VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    company_code    VARCHAR(10) NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMP
);

CREATE TABLE erp.sales_orders (
    id                    UUID PRIMARY KEY,
    order_no              VARCHAR(50) NOT NULL UNIQUE,
    customer_id           UUID NOT NULL REFERENCES erp.customers(id),
    customer_po_no        VARCHAR(50),
    company_code          VARCHAR(10) NOT NULL,
    currency              VARCHAR(3) NOT NULL DEFAULT 'KRW',
    status                VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                          CHECK (status IN ('DRAFT','CONFIRMED','CANCELLED')),
    requested_delivery_at TIMESTAMP,
    ordered_at            TIMESTAMP,
    version               INT NOT NULL DEFAULT 1,
    created_at            TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMP,
    UNIQUE (customer_id, customer_po_no)
);
CREATE INDEX idx_sales_orders_status ON erp.sales_orders(status);

CREATE TABLE erp.sales_order_lines (
    id                    UUID PRIMARY KEY,
    sales_order_id        UUID NOT NULL REFERENCES erp.sales_orders(id) ON DELETE CASCADE,
    line_no               INT NOT NULL,
    item_id               UUID NOT NULL,
    quantity              NUMERIC(15,3) NOT NULL CHECK (quantity > 0),
    uom                   VARCHAR(10) NOT NULL,
    unit_price            NUMERIC(18,4) NOT NULL DEFAULT 0,
    requested_delivery_at TIMESTAMP,
    ship_instructed_qty   NUMERIC(15,3) NOT NULL DEFAULT 0,
    issued_qty            NUMERIC(15,3) NOT NULL DEFAULT 0,
    UNIQUE (sales_order_id, line_no)
);

CREATE TABLE erp.outbox (
    id              UUID PRIMARY KEY,
    type            VARCHAR(200) NOT NULL,
    source          VARCHAR(100) NOT NULL,
    time            TIMESTAMP NOT NULL,
    payload         JSONB NOT NULL,
    created_at      TIMESTAMP NOT NULL DEFAULT NOW(),
    published_at    TIMESTAMP,
    attempts        INT NOT NULL DEFAULT 0
);
CREATE INDEX idx_erp_outbox_unpublished ON erp.outbox(published_at) WHERE published_at IS NULL;

-- 채번 규칙 시드
INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
 ('CUSTOMER', 'C-{SEQ:6}', 0),
 ('SALES_ORDER', 'SO-{SEQ:8}', 0),
 ('SHIPMENT_INSTRUCTION', 'SI-{SEQ:8}', 0);
