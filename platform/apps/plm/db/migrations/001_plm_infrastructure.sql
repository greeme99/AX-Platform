-- AX-PLM G1 멱등성·감사·Inbox·Outbox 공통 인프라를 생성한다.
CREATE SCHEMA IF NOT EXISTS plm;

CREATE TABLE IF NOT EXISTS plm.outbox (
  id uuid PRIMARY KEY,
  type varchar(200) NOT NULL,
  source varchar(100) NOT NULL,
  time timestamptz NOT NULL,
  payload jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz
);
CREATE INDEX IF NOT EXISTS outbox_published_at_created_at_idx ON plm.outbox (published_at, created_at);

CREATE TABLE IF NOT EXISTS plm.processed_events (
  event_id uuid PRIMARY KEY,
  event_type varchar(200) NOT NULL,
  event_source varchar(100) NOT NULL,
  business_key varchar(200) NOT NULL,
  payload_hash varchar(64) NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS processed_events_event_type_processed_at_idx ON plm.processed_events (event_type, processed_at);

CREATE TABLE IF NOT EXISTS plm.idempotency_records (
  scope varchar(700) PRIMARY KEY,
  request_hash varchar(64) NOT NULL,
  state varchar(20) NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'COMPLETED')),
  status_code integer,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS idempotency_records_expires_at_idx ON plm.idempotency_records (expires_at);

CREATE TABLE IF NOT EXISTS plm.audit_logs (
  id uuid PRIMARY KEY,
  actor_id varchar(100) NOT NULL,
  roles jsonb NOT NULL,
  action varchar(100) NOT NULL,
  resource varchar(100) NOT NULL,
  resource_id varchar(100),
  company_code varchar(10) NOT NULL,
  reason varchar(500),
  before jsonb,
  after jsonb,
  trace_id varchar(100),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_logs_resource_resource_id_created_at_idx ON plm.audit_logs (resource, resource_id, created_at);
CREATE INDEX IF NOT EXISTS audit_logs_actor_id_created_at_idx ON plm.audit_logs (actor_id, created_at);
