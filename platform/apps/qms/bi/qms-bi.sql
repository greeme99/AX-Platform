-- AX-QMS P11 BI 읽기 전용 뷰·롤 (DEC-QMS-WEB-037). 멱등: 여러 번 적용해도 같은 결과.
-- 적용: node bi/apply-bi.mjs (qms 소유자 계정). 비밀번호·회사별 로그인 롤은 apply-bi.mjs가 env로 만든다(이 파일에는 없음).
-- Prisma schema.prisma 밖(별도 스키마 qms_bi)에서만 관리한다.
-- 월(month)은 Asia/Seoul 기준 달의 1일. 사람 ID·자유 서술(설명·원인·조치 내용·제목)은 뷰에 넣지 않는다.

CREATE SCHEMA IF NOT EXISTS qms_bi;

-- NOLOGIN 그룹 롤(회사별 로그인 롤 qms_ro_<회사>가 상속)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qms_readonly') THEN
    CREATE ROLE qms_readonly NOLOGIN;
  END IF;
END $$;

-- 로그인 롤 → 회사 매핑표. BI 롤은 조회 불가(아래 REVOKE). 뷰 소유자(qms) 권한으로만 읽힌다.
CREATE TABLE IF NOT EXISTS qms_bi.role_company (
  role_name    text PRIMARY KEY,
  company_code text NOT NULL
);

-- 뷰는 매번 다시 만든다(컬럼 변경 허용). 회사 필터: session_user는 SET으로 바꿀 수 없다.
DROP VIEW IF EXISTS qms_bi.v_inspection_results, qms_bi.v_nonconformances, qms_bi.v_capas,
  qms_bi.v_complaints, qms_bi.v_supplier_quality, qms_bi.v_quality_actions, qms_bi.v_copq;

-- 검사 Lot 합부(Lot 단위). 측정값·Lot 번호·샘플링 JSON 제외.
CREATE VIEW qms_bi.v_inspection_results WITH (security_barrier) AS
SELECT l.id AS lot_id, l.company_code,
       (date_trunc('month', l.created_at AT TIME ZONE 'Asia/Seoul'))::date AS month,
       (l.created_at AT TIME ZONE 'Asia/Seoul')::date AS created_date,
       l.inspection_type::text AS inspection_type,
       l.product_id, l.supplier_code, l.work_center,
       s.code AS specification_code, l.specification_revision,
       l.status::text AS status, l.decision::text AS decision, l.quantity,
       (l.nonconformance_id IS NOT NULL) AS has_nonconformance
FROM qms.inspection_lots l
JOIN qms.inspection_specifications s ON s.id = l.specification_id
WHERE l.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user);

-- NCR 불량 코드·처분. 불량 코드는 배열(Pareto는 unnest). description·raised_by·approved_by·JSON 제외.
CREATE VIEW qms_bi.v_nonconformances WITH (security_barrier) AS
SELECT n.id AS ncr_id, n.company_code,
       (date_trunc('month', n.created_at AT TIME ZONE 'Asia/Seoul'))::date AS month,
       (n.created_at AT TIME ZONE 'Asia/Seoul')::date AS created_date,
       n.source_type, n.severity::text AS severity, n.status::text AS status,
       n.execution_status::text AS execution_status,
       n.disposition ->> 'disposition' AS disposition,
       n.defect_codes, n.defect_location, n.quantity,
       n.inspection_lot_id, n.capa_id
FROM qms.nonconformances n
WHERE n.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user);

-- CAPA 기한·완료. 제목·근본 원인·유효성 기준·검토 JSON 제외. 종결일은 별도 컬럼이 없어 종결 CAPA의 updated_at을 쓴다.
CREATE VIEW qms_bi.v_capas WITH (security_barrier) AS
SELECT c.id AS capa_id, c.company_code,
       (date_trunc('month', c.created_at AT TIME ZONE 'Asia/Seoul'))::date AS month,
       (c.created_at AT TIME ZONE 'Asia/Seoul')::date AS created_date,
       c.due_date, c.status::text AS status, c.effectiveness_result::text AS effectiveness_result,
       CASE WHEN c.status = 'CLOSED' THEN (c.updated_at AT TIME ZONE 'Asia/Seoul')::date END AS closed_date,
       (c.status <> 'CLOSED' AND c.due_date < (now() AT TIME ZONE 'Asia/Seoul')::date) AS is_overdue,
       (c.status = 'CLOSED' AND (c.updated_at AT TIME ZONE 'Asia/Seoul')::date <= c.due_date) AS closed_on_time,
       COALESCE(a.actions_total, 0) AS actions_total,
       COALESCE(a.actions_completed, 0) AS actions_completed,
       COALESCE(a.actions_overdue, 0) AS actions_overdue
FROM qms.capas c
LEFT JOIN LATERAL (
  SELECT count(*)::int AS actions_total,
         (count(*) FILTER (WHERE x.status = 'COMPLETED'))::int AS actions_completed,
         (count(*) FILTER (WHERE x.status IN ('OPEN', 'IN_PROGRESS') AND x.due_date < (now() AT TIME ZONE 'Asia/Seoul')::date))::int AS actions_overdue
  FROM qms.capa_actions x WHERE x.capa_id = c.id
) a ON true
WHERE c.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user);

-- 고객 불만. 설명·단계 요약(stages)·고객 참조·불만 번호·작성자 제외. customer_code는 고객 마스터 코드(개인 아님).
CREATE VIEW qms_bi.v_complaints WITH (security_barrier) AS
SELECT m.id AS complaint_id, m.company_code,
       (date_trunc('month', m.received_at AT TIME ZONE 'Asia/Seoul'))::date AS month,
       (m.received_at AT TIME ZONE 'Asia/Seoul')::date AS received_date,
       m.customer_code, m.product_id, m.defect_codes, m.quantity,
       m.severity::text AS severity, m.status,
       (m.closed_at AT TIME ZONE 'Asia/Seoul')::date AS closed_date,
       (m.parent_complaint_id IS NOT NULL) AS is_child,
       (m.nonconformance_id IS NOT NULL) AS has_nonconformance
FROM qms.complaints m
WHERE m.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user);

-- 협력사 품질: record_type 'LOT'(수입검사 Lot, PPM 원천) + 'SCAR'(시정조치 요청). 등급은 저장값이 아니므로 대시보드 질의에서 계산한다.
-- LOT: received_qty·nonconforming_qty(해당 Lot에 연결된 NCR 영향 수량 합), decision. SCAR: status·due_date·first_responded_date·closed_date·responded_on_time·is_overdue.
CREATE VIEW qms_bi.v_supplier_quality WITH (security_barrier) AS
SELECT 'LOT'::text AS record_type, l.id AS record_id, l.company_code,
       (date_trunc('month', l.created_at AT TIME ZONE 'Asia/Seoul'))::date AS month,
       l.supplier_code, l.product_id,
       (l.created_at AT TIME ZONE 'Asia/Seoul')::date AS event_date,
       l.status::text AS status, l.decision::text AS decision,
       l.quantity AS received_qty,
       (SELECT sum(n.quantity) FROM qms.nonconformances n WHERE n.inspection_lot_id = l.id AND n.company_code = l.company_code) AS nonconforming_qty,
       NULL::date AS due_date, NULL::date AS first_responded_date, NULL::date AS closed_date,
       NULL::boolean AS responded_on_time, NULL::boolean AS is_overdue
FROM qms.inspection_lots l
WHERE l.inspection_type = 'INCOMING' AND l.supplier_code IS NOT NULL
  AND l.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user)
UNION ALL
SELECT 'SCAR', s.id, s.company_code,
       (date_trunc('month', s.created_at AT TIME ZONE 'Asia/Seoul'))::date,
       s.supplier_code, NULL::uuid,
       (s.created_at AT TIME ZONE 'Asia/Seoul')::date,
       s.status, NULL::text, NULL::numeric, NULL::numeric,
       (s.due_at AT TIME ZONE 'Asia/Seoul')::date,
       (s.first_responded_at AT TIME ZONE 'Asia/Seoul')::date,
       (s.closed_at AT TIME ZONE 'Asia/Seoul')::date,
       CASE WHEN s.first_responded_at IS NOT NULL THEN s.first_responded_at <= s.due_at END,
       (s.status = 'ISSUED' AND s.due_at < now())
FROM qms.scars s
WHERE s.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user);

-- 통합 조치 기한. 제목·설명·owner·완료자·이력 원문 제외. 완료 시각은 이력의 첫 COMPLETED 항목에서 뽑는다.
CREATE VIEW qms_bi.v_quality_actions WITH (security_barrier) AS
SELECT q.id AS action_id, q.company_code,
       (date_trunc('month', q.created_at AT TIME ZONE 'Asia/Seoul'))::date AS month,
       (q.created_at AT TIME ZONE 'Asia/Seoul')::date AS created_date,
       q.source_type, q.status, q.due_date,
       c.completed_date,
       (q.status IN ('OPEN') AND q.due_date < (now() AT TIME ZONE 'Asia/Seoul')::date) AS is_overdue,
       (c.completed_date IS NOT NULL AND c.completed_date <= q.due_date) AS completed_on_time
FROM qms.quality_actions q
LEFT JOIN LATERAL (
  SELECT ((jsonb_path_query_first(q.history::jsonb, '$[*] ? (@.kind == "COMPLETED")') ->> 'at')::timestamptz AT TIME ZONE 'Asia/Seoul')::date AS completed_date
) c ON true
WHERE q.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user);

-- 품질비용 기록(DEC-QMS-WEB-045). 입력자·메모 제외. 역분개는 음수 금액(is_reversal). period_closed: 그 달 마감 여부.
CREATE VIEW qms_bi.v_copq WITH (security_barrier) AS
SELECT e.id AS entry_id, e.company_code,
       to_date(e.period || '-01', 'YYYY-MM-DD') AS month,
       e.category, e.element, e.amount, e.basis, e.source_type, e.source_id,
       e.product_id, e.defect_code, e.supplier_code,
       (e.reverses_id IS NOT NULL) AS is_reversal,
       COALESCE(p.status = 'CLOSED', false) AS period_closed,
       p.revenue AS month_revenue
FROM qms.copq_entries e
LEFT JOIN qms.copq_periods p ON p.company_code = e.company_code AND p.period = e.period
WHERE e.company_code = (SELECT company_code FROM qms_bi.role_company WHERE role_name = session_user);

-- 권한: 원본 스키마·매핑표는 막고 qms_bi 뷰 7종만 SELECT.
REVOKE ALL ON SCHEMA qms FROM qms_readonly;
REVOKE ALL ON ALL TABLES IN SCHEMA qms FROM qms_readonly;
REVOKE ALL ON SCHEMA qms_bi FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA qms_bi FROM PUBLIC, qms_readonly;
GRANT USAGE ON SCHEMA qms_bi TO qms_readonly;
GRANT SELECT ON qms_bi.v_inspection_results, qms_bi.v_nonconformances, qms_bi.v_capas,
  qms_bi.v_complaints, qms_bi.v_supplier_quality, qms_bi.v_quality_actions, qms_bi.v_copq TO qms_readonly;
