-- Wave W (Douzone UX): Alert Center Read/Snooze State Persistence

CREATE TABLE IF NOT EXISTS erp.alert_ack_states (
    id UUID PRIMARY KEY,
    alert_key VARCHAR(120) NOT NULL UNIQUE,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    state VARCHAR(16) NOT NULL CHECK (state IN ('OPEN', 'ACK', 'SNOOZE')),
    actor_sub VARCHAR(120),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_alert_ack_states_company
    ON erp.alert_ack_states (company_code, state);
