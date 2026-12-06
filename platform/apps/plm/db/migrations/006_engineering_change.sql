-- AX-PLM G2-3 Engineering Change(ECR/ECO), Impact Snapshot, Action 원본 모델을 생성한다.
CREATE TYPE plm."ChangeType" AS ENUM ('ECR', 'ECO');
CREATE TYPE plm."ChangeStatus" AS ENUM (
  'DRAFT',
  'SUBMITTED',
  'IMPACT_ANALYSIS',
  'APPROVED',
  'CONVERTED',
  'REJECTED',
  'IN_IMPLEMENTATION',
  'COMPLETED',
  'CANCELLED'
);
CREATE TYPE plm."ChangePriority" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
CREATE TYPE plm."ImpactTargetType" AS ENUM ('PRODUCT', 'REVISION', 'STRUCTURE', 'DOCUMENT', 'EXTERNAL_REF');
CREATE TYPE plm."ImpactType" AS ENUM ('FORM', 'FIT', 'FUNCTION', 'COST', 'QUALITY', 'SUPPLY', 'MANUFACTURING', 'COMPLIANCE');
CREATE TYPE plm."ImpactDisposition" AS ENUM ('CHANGE_REQUIRED', 'REVIEW_REQUIRED', 'NO_IMPACT');
CREATE TYPE plm."ChangeActionType" AS ENUM ('CREATE_REVISION', 'UPDATE_EBOM', 'UPDATE_DOCUMENT', 'REQUEST_EXTERNAL_REVIEW');
CREATE TYPE plm."ChangeActionStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

CREATE TABLE IF NOT EXISTS plm.engineering_changes (
  id uuid PRIMARY KEY,
  company_code varchar(10) NOT NULL,
  change_no varchar(50) NOT NULL,
  type plm."ChangeType" NOT NULL,
  status plm."ChangeStatus" NOT NULL DEFAULT 'DRAFT',
  title varchar(200) NOT NULL,
  reason varchar(2000) NOT NULL,
  priority plm."ChangePriority" NOT NULL,
  requested_by varchar(100) NOT NULL,
  submitted_by varchar(100),
  submitted_at timestamptz(3),
  approved_by varchar(100),
  approved_at timestamptz(3),
  approval_comment varchar(2000),
  rejected_by varchar(100),
  rejected_at timestamptz(3),
  rejection_reason varchar(2000),
  started_by varchar(100),
  started_at timestamptz(3),
  completed_by varchar(100),
  completed_at timestamptz(3),
  completion_comment varchar(2000),
  source_system varchar(30),
  source_ref_type varchar(50),
  source_ref_id varchar(100),
  parent_ecr_id uuid REFERENCES plm.engineering_changes(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3),
  CONSTRAINT engineering_changes_company_code_change_no_key UNIQUE (company_code, change_no)
);
CREATE INDEX IF NOT EXISTS engineering_changes_company_type_status_idx
  ON plm.engineering_changes (company_code, type, status);
CREATE INDEX IF NOT EXISTS engineering_changes_company_source_idx
  ON plm.engineering_changes (company_code, source_system, source_ref_id);

CREATE TABLE IF NOT EXISTS plm.change_impacts (
  id uuid PRIMARY KEY,
  change_id uuid NOT NULL REFERENCES plm.engineering_changes(id) ON DELETE CASCADE,
  target_type plm."ImpactTargetType" NOT NULL,
  target_id varchar(100) NOT NULL,
  snapshot jsonb NOT NULL,
  impact_type plm."ImpactType" NOT NULL,
  disposition plm."ImpactDisposition" NOT NULL,
  comment varchar(2000),
  created_by varchar(100) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS change_impacts_change_id_idx ON plm.change_impacts (change_id);
CREATE INDEX IF NOT EXISTS change_impacts_target_idx ON plm.change_impacts (target_type, target_id);

CREATE TABLE IF NOT EXISTS plm.change_actions (
  id uuid PRIMARY KEY,
  change_id uuid NOT NULL REFERENCES plm.engineering_changes(id) ON DELETE CASCADE,
  action_type plm."ChangeActionType" NOT NULL,
  owner_id varchar(100) NOT NULL,
  due_at timestamptz(3),
  status plm."ChangeActionStatus" NOT NULL DEFAULT 'OPEN',
  result_ref varchar(200),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3)
);
CREATE INDEX IF NOT EXISTS change_actions_change_status_idx ON plm.change_actions (change_id, status);
