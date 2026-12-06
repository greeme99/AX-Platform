-- 002. QMS MDM 품목 참조 Projection 캐시 (ADR-025, EDP-MDM-032 §3.2)
-- 멱등 DDL. 반복 실행해도 안전하다.

CREATE SCHEMA IF NOT EXISTS qms;

CREATE TABLE IF NOT EXISTS qms.item_references (
  item_id           uuid         PRIMARY KEY,
  item_code         varchar(50)  NOT NULL UNIQUE,
  item_name         varchar(200) NOT NULL,
  item_type         varchar(20)  NOT NULL DEFAULT 'PRODUCT',
  base_uom          varchar(10)  NOT NULL DEFAULT 'EA',
  revision          varchar(20)  NOT NULL DEFAULT 'A',
  status            varchar(20)  NOT NULL DEFAULT 'ACTIVE',
  company_code      varchar(32)  NOT NULL DEFAULT 'AX',
  source_updated_at timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_qms_item_refs_company_status
  ON qms.item_references (company_code, status);

COMMENT ON TABLE qms.item_references IS 'MDM 품목 마스터 읽기 전용 Projection 캐시 (ADR-025)';
