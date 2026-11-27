CREATE TABLE amp.rbac_mappings (
    role_code VARCHAR(64) PRIMARY KEY,
    role_name VARCHAR(128) NOT NULL,
    target_department VARCHAR(64) NOT NULL,
    allowed_systems TEXT[] NOT NULL,
    data_access_level VARCHAR(32) NOT NULL DEFAULT 'STANDARD',
    assigned_user_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE amp.workflow_delegations (
    delegation_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    delegator_id VARCHAR(64) NOT NULL,
    delegator_name VARCHAR(64) NOT NULL,
    delegatee_id VARCHAR(64) NOT NULL,
    delegatee_name VARCHAR(64) NOT NULL,
    valid_from TIMESTAMPTZ NOT NULL,
    valid_to TIMESTAMPTZ NOT NULL,
    scope VARCHAR(64) NOT NULL DEFAULT 'ALL_UNDER_LIMIT',
    approval_limit_amount NUMERIC(15, 2),
    is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE amp.portal_notices (
    notice_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    category VARCHAR(32) NOT NULL,
    title VARCHAR(256) NOT NULL,
    content TEXT NOT NULL,
    target_audience VARCHAR(32) NOT NULL DEFAULT 'ALL',
    is_popup BOOLEAN NOT NULL DEFAULT FALSE,
    display_from TIMESTAMPTZ NOT NULL,
    display_to TIMESTAMPTZ NOT NULL,
    view_count INT NOT NULL DEFAULT 0,
    created_by VARCHAR(64) NOT NULL
);

CREATE TABLE amp.license_tracking (
    user_id VARCHAR(64) PRIMARY KEY,
    user_name VARCHAR(64) NOT NULL,
    department VARCHAR(64) NOT NULL,
    license_type VARCHAR(32) NOT NULL,
    monthly_cost_krw INT NOT NULL,
    last_access_at TIMESTAMPTZ NOT NULL,
    idle_days INT NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE'
);
