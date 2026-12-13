-- 003. AMP의 HRP 사원·부서 Projection과 이벤트 Inbox (MASTER_DATA_STANDARD 2단계). 멱등·비파괴.
CREATE TABLE IF NOT EXISTS amp.hr_user_sync (
    emp_no         VARCHAR(50)  PRIMARY KEY,
    name           VARCHAR(100) NOT NULL,
    dept_code      VARCHAR(50)  NOT NULL,
    position_title VARCHAR(100),
    email          VARCHAR(200),
    status         VARCHAR(20)  NOT NULL DEFAULT 'ACTIVE',
    synced_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);
ALTER TABLE amp.hr_user_sync ADD COLUMN IF NOT EXISTS company_code     VARCHAR(10) NOT NULL DEFAULT 'AX';
ALTER TABLE amp.hr_user_sync ADD COLUMN IF NOT EXISTS keycloak_user_id VARCHAR(64);
ALTER TABLE amp.hr_user_sync ADD COLUMN IF NOT EXISTS source_version   BIGINT      NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS amp.hr_dept_sync (
    dept_code        VARCHAR(50)  PRIMARY KEY,
    dept_name        VARCHAR(128) NOT NULL,
    parent_dept_code VARCHAR(50),
    dept_level       INT          NOT NULL DEFAULT 1,
    is_active        BOOLEAN      NOT NULL DEFAULT TRUE,
    company_code     VARCHAR(10)  NOT NULL DEFAULT 'AX',
    source_version   BIGINT       NOT NULL DEFAULT 0,
    synced_at        TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS amp.processed_events (
    event_id    VARCHAR(64) PRIMARY KEY,
    event_type  VARCHAR(100) NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
