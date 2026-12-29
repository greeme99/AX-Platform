-- 0016_posting_rules_and_approval_lines.sql
-- Wave E (SAP Sub-level Integrity): Auto-posting rules + multi-step approval lines

CREATE TABLE IF NOT EXISTS erp.posting_rules (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    event_type VARCHAR(32) NOT NULL, -- GR, GI, PROD_COMPLETE, COST_VAR
    debit_account_code VARCHAR(32) NOT NULL,
    credit_account_code VARCHAR(32) NOT NULL,
    description VARCHAR(160),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, event_type)
);

CREATE TABLE IF NOT EXISTS erp.approval_lines (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    doc_type VARCHAR(32) NOT NULL, -- PO, SO, JE, COST_RUN
    min_amount NUMERIC(18, 2) NOT NULL DEFAULT 0,
    max_amount NUMERIC(18, 2),
    step_order INT NOT NULL,
    approver_role VARCHAR(48) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Default posting rules (idempotent)
INSERT INTO erp.posting_rules (id, company_code, event_type, debit_account_code, credit_account_code, description)
VALUES
  ('e1000000-0000-4000-8000-000000000001', 'AX', 'GR', '1300', '2100', '구매 입고 (원자재 / 매입채무)'),
  ('e1000000-0000-4000-8000-000000000002', 'AX', 'GI', '5100', '1300', '생산·출하 출고 (매출원가 / 재고자산)'),
  ('e1000000-0000-4000-8000-000000000003', 'AX', 'PROD_COMPLETE', '1300', '5100', '생산 완료 입고 (제품 / 제조원가)'),
  ('e1000000-0000-4000-8000-000000000004', 'AX', 'COST_VAR', '5100', '1300', '제조원가 차이 정산')
ON CONFLICT (company_code, event_type) DO NOTHING;

-- Default multi-step amount thresholds (idempotent check)
INSERT INTO erp.approval_lines (id, company_code, doc_type, min_amount, max_amount, step_order, approver_role)
VALUES
  ('e2000000-0000-4000-8000-000000000001', 'AX', 'PO', 0, 10000000, 1, 'TEAM_LEAD'),
  ('e2000000-0000-4000-8000-000000000002', 'AX', 'PO', 10000000, 100000000, 1, 'TEAM_LEAD'),
  ('e2000000-0000-4000-8000-000000000003', 'AX', 'PO', 10000000, 100000000, 2, 'DIVISION_HEAD'),
  ('e2000000-0000-4000-8000-000000000004', 'AX', 'PO', 100000000, NULL, 1, 'TEAM_LEAD'),
  ('e2000000-0000-4000-8000-000000000005', 'AX', 'PO', 100000000, NULL, 2, 'DIVISION_HEAD'),
  ('e2000000-0000-4000-8000-000000000006', 'AX', 'PO', 100000000, NULL, 3, 'CEO')
ON CONFLICT (id) DO NOTHING;
