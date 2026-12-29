-- Wave Y (SAP S/4HANA): Customer Credit Limits & Order Block Gate
-- Wave Z (Younglimwon K-System Ace): Department Budget vs Actual Control

CREATE TABLE IF NOT EXISTS erp.customer_credit_limits (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    customer_code VARCHAR(64) NOT NULL,
    credit_limit NUMERIC(18, 2) NOT NULL CHECK (credit_limit >= 0),
    currency VARCHAR(8) NOT NULL DEFAULT 'KRW',
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'HOLD')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, customer_code)
);

CREATE TABLE IF NOT EXISTS erp.dept_budgets (
    id UUID PRIMARY KEY,
    company_code VARCHAR(16) NOT NULL,
    dept_code VARCHAR(40) NOT NULL,
    period_key VARCHAR(7) NOT NULL,
    budget_amount NUMERIC(18, 2) NOT NULL CHECK (budget_amount >= 0),
    spent_amount NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (spent_amount >= 0),
    currency VARCHAR(8) NOT NULL DEFAULT 'KRW',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (company_code, dept_code, period_key)
);

CREATE INDEX IF NOT EXISTS idx_dept_budgets_period
    ON erp.dept_budgets (company_code, period_key);
