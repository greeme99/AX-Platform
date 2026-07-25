-- AX-WMS G2-2 Warehouse·Location·입고·재고원장·할당. 외부 도메인 FK는 두지 않는다.
CREATE TABLE wms.warehouses (
    id UUID PRIMARY KEY, code VARCHAR(30) NOT NULL, name VARCHAR(120) NOT NULL,
    company_code VARCHAR(10) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE'
      CHECK (status IN ('ACTIVE','INACTIVE')), created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, code)
);

CREATE TABLE wms.locations (
    id UUID PRIMARY KEY, warehouse_id UUID NOT NULL REFERENCES wms.warehouses(id),
    code VARCHAR(50) NOT NULL, type VARCHAR(20) NOT NULL
      CHECK (type IN ('RECEIVING','STORAGE','STAGING','SHIPPING','QUARANTINE')),
    status VARCHAR(20) NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE','HOLD','BLOCKED')),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(), UNIQUE (warehouse_id, code)
);

CREATE TABLE wms.goods_receipts (
    id UUID PRIMARY KEY, receipt_no VARCHAR(50) NOT NULL UNIQUE,
    warehouse_id UUID NOT NULL REFERENCES wms.warehouses(id), company_code VARCHAR(10) NOT NULL,
    reference_type VARCHAR(30) NOT NULL CHECK (reference_type IN ('PURCHASE_ORDER','PRODUCTION_RECEIPT','RETURN','MANUAL')),
    reference_no VARCHAR(100) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','CONFIRMED','CANCELLED')),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(), confirmed_at TIMESTAMP
);
CREATE INDEX idx_wms_receipt_scope ON wms.goods_receipts(company_code, status);

CREATE TABLE wms.goods_receipt_lines (
    id UUID PRIMARY KEY, goods_receipt_id UUID NOT NULL REFERENCES wms.goods_receipts(id) ON DELETE CASCADE,
    location_id UUID NOT NULL REFERENCES wms.locations(id), item_id UUID NOT NULL,
    quantity NUMERIC(15,3) NOT NULL CHECK (quantity > 0), uom VARCHAR(10) NOT NULL,
    lot_no VARCHAR(80) NOT NULL DEFAULT ''
);

CREATE TABLE wms.stock_balances (
    id UUID PRIMARY KEY, warehouse_id UUID NOT NULL REFERENCES wms.warehouses(id),
    location_id UUID NOT NULL REFERENCES wms.locations(id), item_id UUID NOT NULL,
    lot_no VARCHAR(80) NOT NULL DEFAULT '', uom VARCHAR(10) NOT NULL,
    on_hand NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
    allocated NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (allocated >= 0),
    hold NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (hold >= 0), version INT NOT NULL DEFAULT 1,
    updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
    UNIQUE (warehouse_id, location_id, item_id, lot_no, uom),
    CHECK (allocated + hold <= on_hand)
);
CREATE INDEX idx_wms_stock_item ON wms.stock_balances(item_id, uom);

CREATE TABLE wms.stock_ledger_entries (
    id UUID PRIMARY KEY, warehouse_id UUID NOT NULL, location_id UUID NOT NULL, item_id UUID NOT NULL,
    lot_no VARCHAR(80) NOT NULL DEFAULT '', uom VARCHAR(10) NOT NULL,
    movement_type VARCHAR(30) NOT NULL CHECK (movement_type IN ('RECEIPT','ISSUE','ADJUSTMENT','TRANSFER_IN','TRANSFER_OUT')),
    quantity NUMERIC(15,3) NOT NULL, balance_after NUMERIC(15,3) NOT NULL CHECK (balance_after >= 0),
    reference_type VARCHAR(30) NOT NULL, reference_id UUID NOT NULL, reference_line_id UUID,
    occurred_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_wms_ledger_dimension ON wms.stock_ledger_entries(warehouse_id, location_id, item_id, occurred_at);

CREATE TABLE wms.stock_allocations (
    id UUID PRIMARY KEY, outbound_line_id UUID NOT NULL REFERENCES wms.outbound_order_lines(id) ON DELETE CASCADE,
    stock_balance_id UUID NOT NULL REFERENCES wms.stock_balances(id), quantity NUMERIC(15,3) NOT NULL CHECK (quantity > 0),
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','PICKED','RELEASED','ISSUED')),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(), UNIQUE (outbound_line_id, stock_balance_id)
);
