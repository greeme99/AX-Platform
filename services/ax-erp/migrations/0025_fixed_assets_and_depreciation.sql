-- Wave Q (SAP S/4HANA): Fixed Asset Master (AS01) & Straight-line Depreciation Runs (AFAB)

CREATE TABLE IF NOT EXISTS erp.fixed_assets (
    id UUID PRIMARY KEY,
    asset_no VARCHAR(40) NOT NULL UNIQUE,
    company_code VARCHAR(16) NOT NULL,
    plant_code VARCHAR(16) NOT NULL DEFAULT 'P01',
    asset_name VARCHAR(160) NOT NULL,
    category VARCHAR(40) NOT NULL DEFAULT 'EQUIPMENT',
    acquisition_cost NUMERIC(18, 2) NOT NULL CHECK (acquisition_cost > 0),
    salvage_value NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (salvage_value >= 0),
    useful_life_months INT NOT NULL CHECK (useful_life_months > 0),
    accumulated_depreciation NUMERIC(18, 2) NOT NULL DEFAULT 0 CHECK (accumulated_depreciation >= 0),
    acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISPOSED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fixed_assets_company
    ON erp.fixed_assets (company_code, status);

CREATE TABLE IF NOT EXISTS erp.asset_depreciation_runs (
    id UUID PRIMARY KEY,
    asset_id UUID NOT NULL REFERENCES erp.fixed_assets(id),
    company_code VARCHAR(16) NOT NULL,
    period_key VARCHAR(7) NOT NULL,
    depreciation_amount NUMERIC(18, 2) NOT NULL CHECK (depreciation_amount >= 0),
    book_value_after NUMERIC(18, 2) NOT NULL CHECK (book_value_after >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (asset_id, period_key)
);

CREATE INDEX IF NOT EXISTS idx_asset_dep_runs_period
    ON erp.asset_depreciation_runs (company_code, period_key);
