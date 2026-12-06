-- AX-PLM G2-4 Engineering Document 메타데이터 및 QMS R4 리비전 특별특성(CC/SC/KPC) 모델을 생성한다.
CREATE TYPE plm."DocumentStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'RELEASED', 'SUPERSEDED', 'CANCELLED');
CREATE TYPE plm."CharacteristicCategory" AS ENUM ('CC', 'SC', 'KPC');

CREATE TABLE IF NOT EXISTS plm.engineering_documents (
  id uuid PRIMARY KEY,
  company_code varchar(10) NOT NULL,
  document_no varchar(100) NOT NULL,
  revision varchar(20) NOT NULL,
  title varchar(200) NOT NULL,
  storage_uri varchar(2000) NOT NULL,
  checksum varchar(64) NOT NULL CHECK (checksum ~ '^[a-fA-F0-9]{64}$'),
  mime_type varchar(100),
  status plm."DocumentStatus" NOT NULL DEFAULT 'DRAFT',
  product_id uuid REFERENCES plm.products(id),
  revision_id uuid REFERENCES plm.item_revisions(id),
  source_system varchar(30),
  source_ref_id varchar(100),
  created_by varchar(100) NOT NULL,
  released_by varchar(100),
  released_at timestamptz(3),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3),
  CONSTRAINT engineering_documents_company_doc_rev_key UNIQUE (company_code, document_no, revision)
);
CREATE INDEX IF NOT EXISTS engineering_documents_company_product_rev_idx
  ON plm.engineering_documents (company_code, product_id, revision_id);

CREATE TABLE IF NOT EXISTS plm.special_characteristics (
  id uuid PRIMARY KEY,
  revision_id uuid NOT NULL REFERENCES plm.item_revisions(id) ON DELETE CASCADE,
  code varchar(50) NOT NULL,
  name varchar(200) NOT NULL,
  category plm."CharacteristicCategory" NOT NULL,
  nominal_value varchar(50),
  lower_limit varchar(50),
  upper_limit varchar(50),
  unit varchar(20),
  drawing_ref varchar(100),
  created_by varchar(100) NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  CONSTRAINT special_characteristics_revision_code_key UNIQUE (revision_id, code)
);
CREATE INDEX IF NOT EXISTS special_characteristics_revision_category_idx
  ON plm.special_characteristics (revision_id, category);
