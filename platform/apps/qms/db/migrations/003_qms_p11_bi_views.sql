-- 003. QMS P11 BI 읽기 전용 뷰(v_*) 및 qms_readonly 최소 권한 롤(08-roadmap-v2.md P11 · DEC-QMS-WEB-007)
-- 멱등 DDL. 원본 테이블 직접 접근을 차단하고 승인된 BI 뷰만 SELECT 허용한다.

CREATE SCHEMA IF NOT EXISTS qms;

-- 1) 일별·유형별 검사 Lot 합격률 KPI 뷰
CREATE OR REPLACE VIEW qms.v_inspection_lot_kpi AS
SELECT
  company_code,
  date_trunc('day', created_at)::date AS lot_date,
  inspection_type::text               AS inspection_type,
  count(*)                            AS total_lots,
  count(*) FILTER (WHERE decision::text = 'PASS')               AS pass_lots,
  count(*) FILTER (WHERE decision::text = 'FAIL')               AS fail_lots,
  count(*) FILTER (WHERE decision::text = 'CONDITIONAL_ACCEPT') AS conditional_lots,
  round(
    100.0 * count(*) FILTER (WHERE decision::text IN ('PASS', 'CONDITIONAL_ACCEPT'))
    / NULLIF(count(*) FILTER (WHERE decision::text <> 'PENDING'), 0),
    2
  ) AS pass_rate_pct
FROM qms.inspection_lots
GROUP BY company_code, date_trunc('day', created_at)::date, inspection_type::text;

-- 2) 부적합(NCR) 현황 요약 뷰 (민감 서술문·개인정보 제외)
CREATE OR REPLACE VIEW qms.v_ncr_summary AS
SELECT
  company_code,
  source_type,
  severity::text AS severity,
  status::text   AS status,
  count(*)       AS ncr_count,
  min(created_at) AS earliest_at,
  max(created_at) AS latest_at
FROM qms.nonconformances
GROUP BY company_code, source_type, severity::text, status::text;

-- 3) CAPA 기한 준수·효과성 집계 뷰
CREATE OR REPLACE VIEW qms.v_capa_effectiveness AS
SELECT
  company_code,
  status::text               AS status,
  effectiveness_result::text AS effectiveness_result,
  count(*)                   AS capa_count,
  count(*) FILTER (WHERE status::text <> 'CLOSED' AND due_date < current_date) AS overdue_count
FROM qms.capas
GROUP BY company_code, status::text, effectiveness_result::text;

-- 4) 고객 불만(8D)·협력사 SCAR KPI 뷰
CREATE OR REPLACE VIEW qms.v_complaint_scar_kpi AS
SELECT
  c.company_code,
  count(DISTINCT c.id)                                          AS total_complaints,
  count(DISTINCT c.id) FILTER (WHERE c.status = 'CLOSED')       AS closed_complaints,
  count(DISTINCT s.id)                                          AS total_scars,
  count(DISTINCT s.id) FILTER (WHERE s.status = 'CLOSED')       AS closed_scars,
  count(DISTINCT s.id) FILTER (WHERE s.status <> 'CLOSED' AND s.due_at < now()) AS overdue_scars
FROM qms.complaints c
LEFT JOIN qms.scars s ON s.complaint_id = c.id AND s.company_code = c.company_code
GROUP BY c.company_code;

-- 5) 계측기·설비 교정/보전 만료 현황 뷰
CREATE OR REPLACE VIEW qms.v_equipment_calibration_status AS
SELECT
  company_code,
  equipment_category,
  status,
  count(*) AS equipment_count,
  count(*) FILTER (WHERE calibration_due_at IS NOT NULL AND calibration_due_at < now()) AS calibration_overdue,
  count(*) FILTER (WHERE calibration_due_at IS NOT NULL AND calibration_due_at BETWEEN now() AND now() + interval '30 days') AS calibration_due_30d,
  count(*) FILTER (WHERE maintenance_due_at IS NOT NULL AND maintenance_due_at < now()) AS maintenance_overdue,
  count(*) FILTER (WHERE usage_limit IS NOT NULL AND usage_count >= usage_limit) AS usage_limit_exceeded
FROM qms.equipment
GROUP BY company_code, equipment_category, status;

-- 6) 최소 권한 읽기 전용 롤 qms_readonly (원본 테이블 접근 거부, v_* 뷰만 SELECT 허용)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qms_readonly') THEN
    CREATE ROLE qms_readonly LOGIN PASSWORD 'qms_bi_readonly_dev';
  END IF;
END $$;

REVOKE ALL ON SCHEMA qms FROM qms_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA qms FROM qms_readonly;
GRANT USAGE ON SCHEMA qms TO qms_readonly;
GRANT SELECT ON
  qms.v_inspection_lot_kpi,
  qms.v_ncr_summary,
  qms.v_capa_effectiveness,
  qms.v_complaint_scar_kpi,
  qms.v_equipment_calibration_status
TO qms_readonly;
