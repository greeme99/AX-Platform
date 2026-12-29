-- AX-ERP Phase 2 Production / MRP & MES completion inbox (strictly additive)

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('PRODUCTION_ORDER', 'MO-{SEQ:06}', 0),
    ('REWORK_ORDER',     'RW-{SEQ:06}', 0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.bom_items (
    id                UUID           PRIMARY KEY,
    parent_item_id    UUID           NOT NULL,
    component_item_id UUID           NOT NULL,
    qty_per           NUMERIC(15, 3) NOT NULL,
    uom               VARCHAR(10)    NOT NULL DEFAULT 'EA',
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_bom_parent_component UNIQUE (parent_item_id, component_item_id)
);

CREATE TABLE IF NOT EXISTS erp.production_orders (
    id             UUID           PRIMARY KEY,
    order_no       VARCHAR(50)    NOT NULL UNIQUE,
    item_id        UUID           NOT NULL,
    warehouse_code VARCHAR(30)    NOT NULL,
    company_code   VARCHAR(10)    NOT NULL,
    planned_qty    NUMERIC(15, 3) NOT NULL,
    completed_qty  NUMERIC(15, 3) NOT NULL DEFAULT 0,
    scrap_qty      NUMERIC(15, 3) NOT NULL DEFAULT 0,
    uom            VARCHAR(10)    NOT NULL DEFAULT 'EA',
    status         VARCHAR(25)    NOT NULL DEFAULT 'PLANNED', -- PLANNED | RELEASED | PARTIALLY_COMPLETED | COMPLETED | CANCELLED
    due_at         TIMESTAMPTZ,
    released_at    TIMESTAMPTZ,
    completed_at   TIMESTAMPTZ,
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_production_orders_status ON erp.production_orders(status);

CREATE TABLE IF NOT EXISTS erp.production_results (
    id                  UUID           PRIMARY KEY,
    production_order_id UUID           NOT NULL REFERENCES erp.production_orders(id) ON DELETE CASCADE,
    good_qty            NUMERIC(15, 3) NOT NULL DEFAULT 0,
    scrap_qty           NUMERIC(15, 3) NOT NULL DEFAULT 0,
    warehouse_code      VARCHAR(30)    NOT NULL,
    source              VARCHAR(20)    NOT NULL DEFAULT 'MANUAL', -- MANUAL | MES
    external_event_id   UUID,
    recorded_at         TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    created_at          TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_production_results_mo ON erp.production_results(production_order_id);

CREATE TABLE IF NOT EXISTS erp.rework_orders (
    id                  UUID           PRIMARY KEY,
    rework_no           VARCHAR(50)    NOT NULL UNIQUE,
    production_order_id UUID           NOT NULL REFERENCES erp.production_orders(id),
    item_id             UUID           NOT NULL,
    warehouse_code      VARCHAR(30)    NOT NULL,
    qty                 NUMERIC(15, 3) NOT NULL,
    reason              TEXT,
    status              VARCHAR(20)    NOT NULL DEFAULT 'OPEN', -- OPEN | COMPLETED
    completed_at        TIMESTAMPTZ,
    created_at          TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS erp.production_period_closes (
    id           UUID        PRIMARY KEY,
    company_code VARCHAR(10) NOT NULL,
    period_key   VARCHAR(7)  NOT NULL, -- YYYY-MM
    closed_by    VARCHAR(100),
    closed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_prod_period_close UNIQUE (company_code, period_key)
);

CREATE TABLE IF NOT EXISTS erp.mes_completion_inbox (
    id                  UUID           PRIMARY KEY,
    event_id            UUID           NOT NULL UNIQUE,
    order_no            VARCHAR(50)    NOT NULL,
    production_order_id UUID           REFERENCES erp.production_orders(id),
    good_qty            NUMERIC(15, 3) NOT NULL DEFAULT 0,
    scrap_qty           NUMERIC(15, 3) NOT NULL DEFAULT 0,
    review_status       VARCHAR(25)    NOT NULL DEFAULT 'UNMATCHED', -- MATCHED | UNMATCHED | QTY_MISMATCH | APPROVED
    payload             JSONB          NOT NULL,
    received_at         TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    reviewed_by         VARCHAR(100),
    reviewed_at         TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_mes_completion_review ON erp.mes_completion_inbox(review_status);
