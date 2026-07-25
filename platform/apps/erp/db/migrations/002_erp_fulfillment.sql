-- ERP Core V2 이행 루프 — 출하지시 영속화 + 멱등 소비 Inbox. ADR-005·016.
CREATE TABLE erp.shipment_instructions (
    id                 UUID PRIMARY KEY,
    instruction_no     VARCHAR(50) NOT NULL UNIQUE,
    sales_order_id     UUID NOT NULL REFERENCES erp.sales_orders(id),
    warehouse_code     VARCHAR(30) NOT NULL,
    version            INT NOT NULL DEFAULT 1,
    status             VARCHAR(20) NOT NULL DEFAULT 'ISSUED'
                       CHECK (status IN ('ISSUED','PARTIALLY_ISSUED','COMPLETED','CANCELLED')),
    requested_ship_at  TIMESTAMP,
    created_at         TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMP
);
CREATE INDEX idx_shipment_instructions_so ON erp.shipment_instructions(sales_order_id);

CREATE TABLE erp.shipment_instruction_lines (
    id                        UUID PRIMARY KEY,
    shipment_instruction_id   UUID NOT NULL REFERENCES erp.shipment_instructions(id) ON DELETE CASCADE,
    sales_order_line_id       UUID NOT NULL,
    item_id                   UUID NOT NULL,
    instructed_qty            NUMERIC(15,3) NOT NULL,
    issued_qty                NUMERIC(15,3) NOT NULL DEFAULT 0,
    uom                       VARCHAR(10) NOT NULL
);

CREATE TABLE erp.inbox_events (
    event_id      UUID PRIMARY KEY,
    type          VARCHAR(200) NOT NULL,
    processed_at  TIMESTAMP NOT NULL DEFAULT NOW()
);

-- 수주 상태에 이행 상태 추가
ALTER TABLE erp.sales_orders DROP CONSTRAINT IF EXISTS sales_orders_status_check;
ALTER TABLE erp.sales_orders ADD CONSTRAINT sales_orders_status_check
    CHECK (status IN ('DRAFT','CONFIRMED','PARTIALLY_ISSUED','ISSUED','CANCELLED'));
