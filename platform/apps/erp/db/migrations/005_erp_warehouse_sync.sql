-- 005. ERP Core WMS 창고 마스터 참조 Projection 캐시 (ADR-016·025)
-- 멱등 DDL. 반복 실행해도 안전하다.

CREATE TABLE IF NOT EXISTS erp.warehouse_references (
  warehouse_id      uuid         PRIMARY KEY,
  company_code      varchar(10)  NOT NULL,
  warehouse_code    varchar(30)  NOT NULL,
  warehouse_name    varchar(120) NOT NULL,
  status            varchar(20)  NOT NULL DEFAULT 'ACTIVE',
  source_updated_at timestamptz  NOT NULL DEFAULT now(),
  UNIQUE (company_code, warehouse_code)
);

CREATE INDEX IF NOT EXISTS ix_erp_wh_refs_company_status
  ON erp.warehouse_references (company_code, status);

COMMENT ON TABLE erp.warehouse_references IS 'WMS 창고 마스터 읽기 전용 Projection 캐시 (ADR-016·025)';
