-- AX-WMS G1 인프라와 G2 ERP 출하지시 실행 Projection 초기 스키마. ADR-005·016.
CREATE SCHEMA IF NOT EXISTS wms;

CREATE TABLE wms.outbox (
    id UUID PRIMARY KEY,
    type VARCHAR(200) NOT NULL,
    source VARCHAR(100) NOT NULL,
    time TIMESTAMP NOT NULL,
    payload JSONB NOT NULL,
    attempts INT NOT NULL DEFAULT 0,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    published_at TIMESTAMP
);
CREATE INDEX idx_wms_outbox_unpublished ON wms.outbox(published_at, created_at) WHERE published_at IS NULL;

CREATE TABLE wms.processed_events (
    event_id UUID PRIMARY KEY,
    event_type VARCHAR(200) NOT NULL,
    event_source VARCHAR(100) NOT NULL,
    business_key VARCHAR(200) NOT NULL,
    payload_hash VARCHAR(64) NOT NULL,
    processed_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_wms_processed_event_type ON wms.processed_events(event_type, processed_at);

CREATE TABLE wms.idempotency_records (
    scope VARCHAR(700) PRIMARY KEY,
    request_hash VARCHAR(64) NOT NULL,
    state VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','COMPLETED')),
    status_code INT,
    response JSONB,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMP NOT NULL
);
CREATE INDEX idx_wms_idempotency_expiry ON wms.idempotency_records(expires_at);

CREATE TABLE wms.audit_logs (
    id UUID PRIMARY KEY,
    actor_id VARCHAR(100) NOT NULL,
    action VARCHAR(100) NOT NULL,
    resource VARCHAR(100) NOT NULL,
    resource_id VARCHAR(100),
    company_code VARCHAR(10) NOT NULL,
    detail JSONB,
    trace_id VARCHAR(100),
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_wms_audit_resource ON wms.audit_logs(resource, resource_id, created_at);
CREATE INDEX idx_wms_audit_actor ON wms.audit_logs(actor_id, created_at);

CREATE TABLE wms.outbound_orders (
    id UUID PRIMARY KEY,
    shipment_instruction_id UUID NOT NULL UNIQUE,
    shipment_instruction_no VARCHAR(50) NOT NULL,
    source_version INT NOT NULL CHECK (source_version >= 1),
    company_code VARCHAR(10) NOT NULL,
    warehouse_code VARCHAR(30) NOT NULL,
    sales_order_id UUID NOT NULL,
    requested_ship_at TIMESTAMP NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'RECEIVED'
           CHECK (status IN ('RECEIVED','ALLOCATED','PARTIALLY_ALLOCATED','PICKING','READY','PARTIALLY_ISSUED','ISSUED','CANCELLED')),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP
);
CREATE INDEX idx_wms_outbound_scope ON wms.outbound_orders(company_code, warehouse_code, status);
CREATE INDEX idx_wms_outbound_instruction_no ON wms.outbound_orders(shipment_instruction_no);

CREATE TABLE wms.outbound_order_lines (
    id UUID PRIMARY KEY,
    outbound_order_id UUID NOT NULL REFERENCES wms.outbound_orders(id) ON DELETE CASCADE,
    source_line_id UUID NOT NULL,
    sales_order_line_id UUID NOT NULL,
    item_id UUID NOT NULL,
    instructed_qty NUMERIC(15,3) NOT NULL CHECK (instructed_qty > 0),
    allocated_qty NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (allocated_qty >= 0),
    picked_qty NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (picked_qty >= 0),
    issued_qty NUMERIC(15,3) NOT NULL DEFAULT 0 CHECK (issued_qty >= 0),
    uom VARCHAR(10) NOT NULL,
    lot_policy VARCHAR(10) NOT NULL DEFAULT 'NONE' CHECK (lot_policy IN ('NONE','FIFO','FEFO')),
    UNIQUE (outbound_order_id, source_line_id),
    CHECK (allocated_qty <= instructed_qty),
    CHECK (picked_qty <= allocated_qty),
    CHECK (issued_qty <= picked_qty)
);
CREATE INDEX idx_wms_outbound_line_item ON wms.outbound_order_lines(item_id);
