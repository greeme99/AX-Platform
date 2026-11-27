CREATE TABLE hrp.employees (
    emp_no VARCHAR(32) PRIMARY KEY,
    name VARCHAR(64) NOT NULL,
    dept_code VARCHAR(32) NOT NULL,
    position_title VARCHAR(64) NOT NULL,
    email VARCHAR(128) NOT NULL UNIQUE,
    phone VARCHAR(32),
    employment_type VARCHAR(32) NOT NULL DEFAULT 'REGULAR',
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
    hire_date DATE NOT NULL,
    resign_date DATE,
    keycloak_user_id VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE hrp.departments (
    dept_code VARCHAR(32) PRIMARY KEY,
    dept_name VARCHAR(128) NOT NULL,
    parent_dept_code VARCHAR(32),
    dept_level INT NOT NULL DEFAULT 1,
    leader_emp_no VARCHAR(32),
    current_headcount INT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE hrp.attendances (
    attendance_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    emp_no VARCHAR(32) NOT NULL REFERENCES hrp.employees(emp_no),
    work_date DATE NOT NULL,
    check_in_at TIMESTAMPTZ,
    check_out_at TIMESTAMPTZ,
    work_type VARCHAR(32) NOT NULL DEFAULT 'OFFICE',
    overtime_minutes INT NOT NULL DEFAULT 0,
    attendance_status VARCHAR(16) NOT NULL DEFAULT 'NORMAL',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE hrp.leave_requests (
    request_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    emp_no VARCHAR(32) NOT NULL REFERENCES hrp.employees(emp_no),
    leave_type VARCHAR(32) NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    used_days NUMERIC(4, 1) NOT NULL,
    reason TEXT,
    approval_status VARCHAR(16) NOT NULL DEFAULT 'APPROVED',
    approver_emp_no VARCHAR(32),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE hrp.payrolls (
    payroll_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_ym VARCHAR(7) NOT NULL,
    emp_no VARCHAR(32) NOT NULL REFERENCES hrp.employees(emp_no),
    base_salary NUMERIC(15, 2) NOT NULL,
    position_allowance NUMERIC(15, 2) DEFAULT 0,
    overtime_allowance NUMERIC(15, 2) DEFAULT 0,
    social_insurance_deduction NUMERIC(15, 2) DEFAULT 0,
    income_tax_deduction NUMERIC(15, 2) DEFAULT 0,
    net_salary NUMERIC(15, 2) NOT NULL,
    erp_slip_no VARCHAR(64),
    is_settled BOOLEAN NOT NULL DEFAULT FALSE,
    settled_at TIMESTAMPTZ
);

CREATE TABLE hrp.evaluations (
    eval_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    eval_period VARCHAR(16) NOT NULL,
    emp_no VARCHAR(32) NOT NULL REFERENCES hrp.employees(emp_no),
    evaluator_emp_no VARCHAR(32) NOT NULL,
    grade VARCHAR(4) NOT NULL,
    score NUMERIC(5, 2) NOT NULL,
    feedback TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
