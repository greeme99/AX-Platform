-- P58 ERP FIFO pre-dispatch LOT reservation (additive; no stock posting).
CREATE TABLE IF NOT EXISTS erp.shipment_line_lot_reservations (
    id UUID PRIMARY KEY,
    request_id UUID NOT NULL UNIQUE,
    shipment_instruction_line_id UUID NOT NULL REFERENCES erp.shipment_instruction_lines(id) ON DELETE RESTRICT,
    item_id UUID NOT NULL,
    warehouse_code VARCHAR(30) NOT NULL,
    uom VARCHAR(10) NOT NULL,
    requested_qty NUMERIC(15,3) NOT NULL CHECK (requested_qty > 0),
    issued_qty NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (issued_qty >= 0 AND issued_qty <= requested_qty),
    status VARCHAR(30) NOT NULL DEFAULT 'RESERVED'
        CHECK (status IN ('RESERVED', 'DISPATCH_STARTED', 'PARTIALLY_ISSUED', 'RECONCILIATION_REQUIRED', 'COMMITTED', 'CANCELLED')),
    lease_expires_at TIMESTAMPTZ NOT NULL,
    dispatch_started_at TIMESTAMPTZ,
    resolution_evidence_ref TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipment_line_lot_reservations_line_status
    ON erp.shipment_line_lot_reservations(shipment_instruction_line_id, status);

CREATE TABLE IF NOT EXISTS erp.shipment_line_lot_reservation_items (
    id UUID PRIMARY KEY,
    reservation_id UUID NOT NULL REFERENCES erp.shipment_line_lot_reservations(id) ON DELETE RESTRICT,
    lot_id UUID NOT NULL REFERENCES erp.lots(id) ON DELETE RESTRICT,
    lot_no VARCHAR(50) NOT NULL,
    allocation_order INTEGER NOT NULL CHECK (allocation_order > 0),
    reserved_qty NUMERIC(15,3) NOT NULL CHECK (reserved_qty > 0),
    issued_qty NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (issued_qty >= 0 AND issued_qty <= reserved_qty),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (reservation_id, lot_id),
    UNIQUE (reservation_id, allocation_order)
);

CREATE INDEX IF NOT EXISTS idx_shipment_line_lot_reservation_items_lot
    ON erp.shipment_line_lot_reservation_items(lot_id);
