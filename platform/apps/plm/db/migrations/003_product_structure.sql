-- AX-PLM G2-2 EBOM Header와 Line 원본 모델을 생성한다.
CREATE TYPE plm."StructureStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'RELEASED', 'SUPERSEDED');

CREATE TABLE plm.product_structures (
  id uuid PRIMARY KEY,
  parent_revision_id uuid NOT NULL REFERENCES plm.item_revisions(id),
  structure_version varchar(20) NOT NULL,
  status plm."StructureStatus" NOT NULL DEFAULT 'DRAFT',
  effective_from date NOT NULL,
  effective_to date,
  legacy_mdm_bom_id uuid,
  created_by varchar(100) NOT NULL,
  submitted_by varchar(100),
  submitted_at timestamptz(3),
  reviewed_by varchar(100),
  reviewed_at timestamptz(3),
  review_comment varchar(2000),
  released_by varchar(100),
  released_at timestamptz(3),
  previous_structure_id uuid REFERENCES plm.product_structures(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_at timestamptz(3),
  CONSTRAINT product_structures_parent_revision_version_key UNIQUE (parent_revision_id, structure_version),
  CONSTRAINT product_structures_effective_dates_check CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX product_structures_parent_revision_status_idx ON plm.product_structures (parent_revision_id, status);
CREATE UNIQUE INDEX product_structures_one_released_per_revision_idx
  ON plm.product_structures (parent_revision_id)
  WHERE status = 'RELEASED';

CREATE TABLE plm.product_structure_lines (
  id uuid PRIMARY KEY,
  structure_id uuid NOT NULL REFERENCES plm.product_structures(id) ON DELETE CASCADE,
  sequence integer NOT NULL CHECK (sequence > 0),
  component_product_id uuid NOT NULL REFERENCES plm.products(id),
  component_revision_id uuid REFERENCES plm.item_revisions(id),
  quantity decimal(15, 6) NOT NULL CHECK (quantity > 0),
  scrap_rate decimal(5, 4) NOT NULL DEFAULT 0 CHECK (scrap_rate >= 0 AND scrap_rate <= 1),
  note varchar(500),
  CONSTRAINT product_structure_lines_structure_sequence_key UNIQUE (structure_id, sequence)
);
CREATE INDEX product_structure_lines_component_product_idx ON plm.product_structure_lines (component_product_id);
