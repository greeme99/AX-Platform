-- AX-ERP Phase 2 Procurement / MM schema (strictly additive to Wave 1 erp schema)

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('VENDOR',         'VND-{SEQ:06}', 0),
    ('PURCHASE_ORDER', 'PO-{SEQ:06}',  0),
    ('GOODS_RECEIPT',  'GR-{SEQ:06}',  0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.vendors (
    id             UUID         PRIMARY KEY,
    vendor_code    VARCHAR(50)  NOT NULL UNIQUE,
    vendor_name    VARCHAR(200) NOT NULL,
    mdm_partner_id UUID,
    country_code   VARCHAR(2)   NOT NULL DEFAULT 'KR',
    currency       VARCHAR(3)   NOT NULL DEFAULT 'KRW',
    payment_term   VARCHAR(50),
    status         VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
    company_code   VARCHAR(10)  NOT NULL,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS erp.purchase_orders (
    id                   UUID        PRIMARY KEY,
    po_no                VARCHAR(50) NOT NULL UNIQUE,
    po_type              VARCHAR(20) NOT NULL DEFAULT 'STANDARD',
    vendor_id            UUID        NOT NULL REFERENCES erp.vendors(id),
    company_code         VARCHAR(10) NOT NULL,
    currency             VARCHAR(3)  NOT NULL DEFAULT 'KRW',
    status               VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
    expected_delivery_at TIMESTAMPTZ,
    approved_at          TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON erp.purchase_orders(status);

CREATE TABLE IF NOT EXISTS erp.purchase_order_lines (
    id                UUID           PRIMARY KEY,
    purchase_order_id UUID           NOT NULL REFERENCES erp.purchase_orders(id) ON DELETE CASCADE,
    line_no           INTEGER        NOT NULL,
    item_id           UUID           NOT NULL,
    ordered_qty       NUMERIC(15, 3) NOT NULL,
    received_qty      NUMERIC(15, 3) NOT NULL DEFAULT 0,
    uom               VARCHAR(10)    NOT NULL,
    unit_price        NUMERIC(18, 4) NOT NULL DEFAULT 0,
    CONSTRAINT uq_po_lines_order_line UNIQUE (purchase_order_id, line_no)
);

CREATE TABLE IF NOT EXISTS erp.goods_receipts (
    id                UUID        PRIMARY KEY,
    gr_no             VARCHAR(50) NOT NULL UNIQUE,
    purchase_order_id UUID        NOT NULL REFERENCES erp.purchase_orders(id),
    warehouse_code    VARCHAR(30) NOT NULL,
    received_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_goods_receipts_po ON erp.goods_receipts(purchase_order_id);

CREATE TABLE IF NOT EXISTS erp.goods_receipt_lines (
    id                     UUID           PRIMARY KEY,
    goods_receipt_id       UUID           NOT NULL REFERENCES erp.goods_receipts(id) ON DELETE CASCADE,
    purchase_order_line_id UUID           NOT NULL REFERENCES erp.purchase_order_lines(id),
    item_id                UUID           NOT NULL,
    quantity               NUMERIC(15, 3) NOT NULL,
    uom                    VARCHAR(10)    NOT NULL
);
