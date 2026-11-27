CREATE TABLE imp.sso_policies (
    policy_id VARCHAR(64) PRIMARY KEY,
    realm_name VARCHAR(64) NOT NULL DEFAULT 'ax-enterprise',
    access_token_lifespan_sec INT NOT NULL DEFAULT 900,
    refresh_token_lifespan_sec INT NOT NULL DEFAULT 28800,
    mfa_enforcement_policy VARCHAR(32) NOT NULL DEFAULT 'ADMIN_AND_EXTERNAL',
    allowed_ip_subnets TEXT[] NOT NULL DEFAULT ARRAY['127.0.0.1/32', '192.168.0.0/16'],
    session_concurrency_mode VARCHAR(32) NOT NULL DEFAULT 'TERMINATE_PREVIOUS',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by VARCHAR(64) NOT NULL
);

CREATE TABLE imp.interface_pipelines (
    pipeline_id VARCHAR(64) PRIMARY KEY,
    pipeline_name VARCHAR(128) NOT NULL,
    source_system VARCHAR(32) NOT NULL,
    target_system VARCHAR(32) NOT NULL,
    protocol VARCHAR(16) NOT NULL,
    status VARCHAR(16) NOT NULL,
    tps_limit INT NOT NULL DEFAULT 100,
    last_payload_sample JSONB,
    failed_retry_count INT NOT NULL DEFAULT 0,
    last_error_code VARCHAR(32),
    last_error_message TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE imp.system_registry (
    system_code VARCHAR(32) PRIMARY KEY,
    system_name VARCHAR(128) NOT NULL,
    web_url VARCHAR(256) NOT NULL,
    api_endpoint VARCHAR(256) NOT NULL,
    health_check_url VARCHAR(256) NOT NULL,
    api_key_hash VARCHAR(128),
    current_health_status VARCHAR(16) NOT NULL DEFAULT 'UP',
    response_latency_ms INT DEFAULT 0,
    last_ping_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE imp.audit_logs (
    log_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id VARCHAR(64) NOT NULL,
    user_ip VARCHAR(45) NOT NULL,
    target_module VARCHAR(32) NOT NULL,
    target_resource VARCHAR(256) NOT NULL,
    action_type VARCHAR(32) NOT NULL,
    security_verdict VARCHAR(16) NOT NULL,
    details JSONB
);
