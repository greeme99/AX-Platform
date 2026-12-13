-- 003. HRP 기준정보 표준 컬럼 (MASTER_DATA_STANDARD 2단계). 멱등·비파괴.
-- company_code: STD-ARC-11(AX). departments.updated_at: 이벤트 version(ms) 근거.
ALTER TABLE hrp.employees   ADD COLUMN IF NOT EXISTS company_code VARCHAR(10) NOT NULL DEFAULT 'AX';
ALTER TABLE hrp.departments ADD COLUMN IF NOT EXISTS company_code VARCHAR(10) NOT NULL DEFAULT 'AX';
ALTER TABLE hrp.departments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
