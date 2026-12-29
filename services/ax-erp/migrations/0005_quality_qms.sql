-- AX-ERP Phase 2 Quality (QMS integration boundary, strictly additive)

INSERT INTO erp.code_rules (entity, pattern, last_seq) VALUES
    ('QUALITY_INSPECTION', 'QI-{SEQ:06}',   0),
    ('CAPA',               'CAPA-{SEQ:06}', 0)
ON CONFLICT (entity) DO NOTHING;

CREATE TABLE IF NOT EXISTS erp.inspection_standards (
    id              UUID           PRIMARY KEY,
    item_id         UUID           NOT NULL,
    inspection_type VARCHAR(20)    NOT NULL DEFAULT 'IQC', -- IQC | IPQC | OQC
    characteristic  VARCHAR(100)   NOT NULL,
    lsl             NUMERIC(18, 4),
    usl             NUMERIC(18, 4),
    target_value    NUMERIC(18, 4),
    uom             VARCHAR(10)    NOT NULL DEFAULT 'EA',
    created_at      TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_inspection_standards_item ON erp.inspection_standards(item_id, inspection_type);

CREATE TABLE IF NOT EXISTS erp.quality_inspections (
    id                UUID           PRIMARY KEY,
    inspection_no     VARCHAR(50)    NOT NULL UNIQUE,
    item_id           UUID           NOT NULL,
    inspection_type   VARCHAR(20)    NOT NULL DEFAULT 'IQC', -- IQC | IPQC | OQC
    ref_type          VARCHAR(40),
    ref_id            UUID,
    lot_no            VARCHAR(50),
    sample_qty        NUMERIC(15, 3) NOT NULL DEFAULT 1,
    defect_qty        NUMERIC(15, 3) NOT NULL DEFAULT 0,
    measured_value    NUMERIC(18, 4),
    verdict           VARCHAR(20)    NOT NULL DEFAULT 'PASS', -- PASS | FAIL | HOLD
    source            VARCHAR(20)    NOT NULL DEFAULT 'ERP',  -- ERP | QMS
    external_event_id UUID,
    inspected_at      TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quality_inspections_item ON erp.quality_inspections(item_id, inspected_at);

CREATE TABLE IF NOT EXISTS erp.capa_actions (
    id            UUID        PRIMARY KEY,
    capa_no       VARCHAR(50) NOT NULL UNIQUE,
    inspection_id UUID        REFERENCES erp.quality_inspections(id),
    item_id       UUID        NOT NULL,
    capa_type     VARCHAR(20) NOT NULL DEFAULT 'CORRECTIVE', -- CORRECTIVE | PREVENTIVE | 8D
    title         VARCHAR(200) NOT NULL,
    root_cause    TEXT,
    action_plan   TEXT,
    status        VARCHAR(20) NOT NULL DEFAULT 'OPEN', -- OPEN | IN_PROGRESS | CLOSED
    due_at        TIMESTAMPTZ,
    closed_at     TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_capa_actions_status ON erp.capa_actions(status);
