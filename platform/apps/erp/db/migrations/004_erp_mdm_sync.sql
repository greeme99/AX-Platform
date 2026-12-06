-- 004. ERP Core MDM 품목 참조 및 거래처 상관키 동기화 (ADR-025, EDP-MDM-032 §3.2)
-- 멱등 DDL. 반복 실행해도 안전하다.

CREATE TABLE IF NOT EXISTS erp.item_references (
  item_id           uuid         PRIMARY KEY,
  item_code         varchar(50)  NOT NULL UNIQUE,
  item_name         varchar(200) NOT NULL,
  item_type         varchar(20)  NOT NULL DEFAULT 'PRODUCT',
  base_uom          varchar(10)  NOT NULL DEFAULT 'EA',
  revision          varchar(20)  NOT NULL DEFAULT 'A',
  status            varchar(20)  NOT NULL DEFAULT 'ACTIVE',
  company_code      varchar(10)  NOT NULL,
  source_updated_at timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_erp_item_refs_company_status
  ON erp.item_references (company_code, status);

CREATE UNIQUE INDEX IF NOT EXISTS ux_erp_customers_mdm_partner
  ON erp.customers (mdm_partner_id)
  WHERE mdm_partner_id IS NOT NULL;

COMMENT ON TABLE erp.item_references IS 'MDM 품목 마스터 읽기 전용 Projection 캐시 (ADR-025)';
