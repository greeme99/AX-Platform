-- QMS 불량코드(기존 defect_catalog_items 확장)·검사특성 코드 마스터 SSOT DDL(MASTER_DATA_STANDARD G10).
ALTER TABLE qms.defect_catalog_items
  ADD COLUMN IF NOT EXISTS severity VARCHAR(20) NOT NULL DEFAULT 'MAJOR';

CREATE TABLE IF NOT EXISTS qms.characteristic_catalog_items (
  id UUID PRIMARY KEY,
  company_code VARCHAR(32) NOT NULL DEFAULT 'AX',
  characteristic_code VARCHAR(64) NOT NULL,
  characteristic_name VARCHAR(200) NOT NULL,
  unit VARCHAR(20) NOT NULL DEFAULT 'EA',
  data_type VARCHAR(20) NOT NULL DEFAULT 'NUMERIC',
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  version INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
  UNIQUE (company_code, characteristic_code)
);
