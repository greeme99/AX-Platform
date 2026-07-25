-- AX-PLM G2-1 Product와 Item Revision 원본 모델을 생성한다.
CREATE TYPE plm."ProductType" AS ENUM ('PRODUCT', 'SEMI_PRODUCT', 'RAW_MATERIAL', 'COMPONENT', 'CONSUMABLE');
CREATE TYPE plm."ProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'OBSOLETE');
CREATE TYPE plm."RevisionStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'RELEASED', 'SUPERSEDED', 'CANCELLED');

CREATE TABLE plm.products (
  id uuid PRIMARY KEY,
  company_code varchar(10) NOT NULL,
  product_code varchar(50) NOT NULL,
  product_name varchar(200) NOT NULL,
  product_name_en varchar(200),
  product_type plm."ProductType" NOT NULL,
  product_group varchar(50),
  base_uom varchar(10) NOT NULL,
  status plm."ProductStatus" NOT NULL DEFAULT 'DRAFT',
  plant_code varchar(10),
  current_revision_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3),
  CONSTRAINT products_company_code_product_code_key UNIQUE (company_code, product_code)
);
CREATE INDEX products_company_code_status_product_type_idx ON plm.products (company_code, status, product_type);

CREATE TABLE plm.item_revisions (
  id uuid PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES plm.products(id),
  revision_code varchar(20) NOT NULL,
  spec varchar(2000),
  drawing_no varchar(100),
  status plm."RevisionStatus" NOT NULL DEFAULT 'DRAFT',
  effective_from date,
  effective_to date,
  created_by varchar(100) NOT NULL,
  submitted_by varchar(100),
  submitted_at timestamptz(3),
  reviewed_by varchar(100),
  reviewed_at timestamptz(3),
  review_comment varchar(2000),
  released_at timestamptz(3),
  released_by varchar(100),
  supersedes_revision_id uuid,
  change_id uuid,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3),
  CONSTRAINT item_revisions_product_id_revision_code_key UNIQUE (product_id, revision_code),
  CONSTRAINT item_revisions_effective_dates_check CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from)
);
CREATE INDEX item_revisions_product_id_status_idx ON plm.item_revisions (product_id, status);
