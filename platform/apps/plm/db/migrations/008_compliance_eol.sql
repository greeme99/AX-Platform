-- AX-PLM R1.2/R1.3 RoHS/REACH 환경규제 및 EOL/대체부품 관리 모델을 생성한다.
CREATE TYPE plm."ComplianceStatus" AS ENUM ('COMPLIANT', 'NON_COMPLIANT', 'EXEMPT', 'UNKNOWN');
CREATE TYPE plm."LifecycleRisk" AS ENUM ('ACTIVE', 'NRND', 'LTB', 'EOL');

CREATE TABLE IF NOT EXISTS plm.part_compliance (
  id uuid PRIMARY KEY,
  company_code varchar(10) NOT NULL,
  product_id uuid NOT NULL UNIQUE REFERENCES plm.products(id) ON DELETE CASCADE,
  rohs_status plm."ComplianceStatus" NOT NULL DEFAULT 'UNKNOWN',
  reach_status plm."ComplianceStatus" NOT NULL DEFAULT 'UNKNOWN',
  certificate_ref varchar(200),
  certificate_expires_at date,
  lifecycle_risk plm."LifecycleRisk" NOT NULL DEFAULT 'ACTIVE',
  eol_date date,
  replacement_product_id uuid REFERENCES plm.products(id),
  updated_by varchar(100) NOT NULL,
  updated_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS part_compliance_company_status_risk_idx
  ON plm.part_compliance (company_code, rohs_status, lifecycle_risk);
