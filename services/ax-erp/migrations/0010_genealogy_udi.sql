-- AX-ERP Sprint 2: Lot/Serial Genealogy and UDI metadata (MFDS first, FDA/EU_MDR extensible)
-- Strictly additive (46 -> 48 tables).

CREATE TABLE IF NOT EXISTS erp.genealogy_links (
    id           UUID           PRIMARY KEY,
    company_code VARCHAR(10)    NOT NULL DEFAULT 'AX',
    plant_code   VARCHAR(10)    NOT NULL DEFAULT 'P01',
    parent_type  VARCHAR(30)    NOT NULL, -- SERIAL | LOT | MO | SHIPMENT
    parent_ref   VARCHAR(100)   NOT NULL,
    child_type   VARCHAR(30)    NOT NULL, -- LOT | SERIAL | MO | INSPECTION
    child_ref    VARCHAR(100)   NOT NULL,
    qty          NUMERIC(15, 3) NOT NULL DEFAULT 1,
    linked_at    TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_genealogy_parent ON erp.genealogy_links(parent_ref);
CREATE INDEX IF NOT EXISTS idx_genealogy_child  ON erp.genealogy_links(child_ref);

CREATE TABLE IF NOT EXISTS erp.udi_records (
    id              UUID         PRIMARY KEY,
    company_code    VARCHAR(10)  NOT NULL DEFAULT 'AX',
    plant_code      VARCHAR(10)  NOT NULL DEFAULT 'P01',
    item_id         UUID         NOT NULL,
    serial_no       VARCHAR(80),
    lot_no          VARCHAR(50),
    authority       VARCHAR(20)  NOT NULL DEFAULT 'MFDS', -- MFDS | FDA | EU_MDR
    udi_di          VARCHAR(100) NOT NULL,
    udi_pi          VARCHAR(150),
    manufactured_at TIMESTAMPTZ,
    expires_at      TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_udi_item ON erp.udi_records(item_id, authority);
CREATE INDEX IF NOT EXISTS idx_udi_serial ON erp.udi_records(serial_no);
