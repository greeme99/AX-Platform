-- AX-ERP Phase 2 Inventory / LOT & Serial ledger (strictly additive)

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('LOT', 'LOT-{SEQ:06}', 0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.inventory (
    id             UUID           PRIMARY KEY,
    warehouse_code VARCHAR(30)    NOT NULL,
    item_id        UUID           NOT NULL,
    company_code   VARCHAR(10)    NOT NULL,
    qty_on_hand    NUMERIC(15, 3) NOT NULL DEFAULT 0,
    updated_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_inventory_wh_item UNIQUE (warehouse_code, item_id)
);

CREATE INDEX IF NOT EXISTS idx_inventory_item ON erp.inventory(item_id);

CREATE TABLE IF NOT EXISTS erp.inventory_tx (
    id             UUID           PRIMARY KEY,
    warehouse_code VARCHAR(30)    NOT NULL,
    item_id        UUID           NOT NULL,
    tx_type        VARCHAR(20)    NOT NULL, -- IN | OUT | ADJUST
    qty_delta      NUMERIC(15, 3) NOT NULL,
    ref_type       VARCHAR(40)    NOT NULL,
    ref_id         UUID,
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inventory_tx_wh_item ON erp.inventory_tx(warehouse_code, item_id);

CREATE TABLE IF NOT EXISTS erp.lots (
    id             UUID           PRIMARY KEY,
    lot_no         VARCHAR(50)    NOT NULL UNIQUE,
    warehouse_code VARCHAR(30)    NOT NULL,
    item_id        UUID           NOT NULL,
    initial_qty    NUMERIC(15, 3) NOT NULL,
    remaining_qty  NUMERIC(15, 3) NOT NULL,
    ref_type       VARCHAR(40)    NOT NULL,
    ref_id         UUID,
    received_at    TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_lots_fifo ON erp.lots(warehouse_code, item_id, received_at, id);

CREATE TABLE IF NOT EXISTS erp.lot_consumptions (
    id          UUID           PRIMARY KEY,
    lot_id      UUID           NOT NULL REFERENCES erp.lots(id),
    qty         NUMERIC(15, 3) NOT NULL,
    ref_type    VARCHAR(40)    NOT NULL,
    ref_id      UUID,
    consumed_at TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS erp.serial_numbers (
    serial_no      VARCHAR(80) PRIMARY KEY,
    lot_id         UUID        REFERENCES erp.lots(id),
    item_id        UUID        NOT NULL,
    warehouse_code VARCHAR(30) NOT NULL,
    status         VARCHAR(20) NOT NULL DEFAULT 'IN_STOCK', -- IN_STOCK | SHIPPED | DEFECTIVE | SCRAPPED
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
