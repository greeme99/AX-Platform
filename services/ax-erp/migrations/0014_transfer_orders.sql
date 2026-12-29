-- 0014_transfer_orders.sql
-- Wave B (Bizentro Multi-entity / Global Hub Transfer Orders with In-transit inventory)

CREATE TABLE IF NOT EXISTS erp.transfer_orders (
    id UUID PRIMARY KEY,
    transfer_no VARCHAR(48) NOT NULL UNIQUE,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    from_plant_code VARCHAR(16) NOT NULL DEFAULT 'P01',
    to_plant_code VARCHAR(16) NOT NULL DEFAULT 'P02',
    from_warehouse_code VARCHAR(32) NOT NULL,
    to_warehouse_code VARCHAR(32) NOT NULL,
    in_transit_warehouse_code VARCHAR(32) NOT NULL DEFAULT 'IN_TRANSIT',
    item_id UUID NOT NULL,
    qty NUMERIC(18, 3) NOT NULL CHECK (qty > 0),
    uom VARCHAR(16) NOT NULL DEFAULT 'EA',
    status VARCHAR(24) NOT NULL DEFAULT 'PLANNED'
        CHECK (status IN ('PLANNED', 'IN_TRANSIT', 'RECEIVED', 'CANCELLED')),
    shipped_at TIMESTAMPTZ,
    received_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_transfer_orders_company_status
    ON erp.transfer_orders (company_code, status);
