-- Batch 1 Gap Closure (VX01 Customs Declarations / Landed Cost & VK11 Price Condition Tiers)

CREATE TABLE IF NOT EXISTS erp.customs_declarations (
  id              uuid PRIMARY KEY,
  company_code    varchar(16) NOT NULL DEFAULT 'AX',
  po_id           uuid REFERENCES erp.purchase_orders(id),
  declaration_no  varchar(50) NOT NULL UNIQUE,
  bl_no           varchar(60),
  hs_code         varchar(20) NOT NULL,
  origin_country  varchar(8) NOT NULL DEFAULT 'US',
  currency        varchar(8) NOT NULL DEFAULT 'USD',
  cif_amount      numeric(18,2) NOT NULL DEFAULT 0,
  tariff_rate_pct numeric(6,2) NOT NULL DEFAULT 0,
  duty_amount     numeric(18,2) NOT NULL DEFAULT 0,
  vat_amount      numeric(18,2) NOT NULL DEFAULT 0,
  freight_fee     numeric(18,2) NOT NULL DEFAULT 0,
  insurance_fee   numeric(18,2) NOT NULL DEFAULT 0,
  brokerage_fee   numeric(18,2) NOT NULL DEFAULT 0,
  landed_cost     numeric(18,2) NOT NULL DEFAULT 0,
  status          varchar(20) NOT NULL DEFAULT 'DECLARED'
    CHECK (status IN ('DECLARED', 'INSPECTED', 'CLEARED')),
  declared_at     timestamptz NOT NULL DEFAULT now(),
  cleared_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz
);
CREATE INDEX IF NOT EXISTS idx_customs_decl_company ON erp.customs_declarations (company_code, status, declared_at DESC);

CREATE TABLE IF NOT EXISTS erp.price_condition_tiers (
  id              uuid PRIMARY KEY,
  price_policy_id uuid NOT NULL REFERENCES erp.price_policies(id) ON DELETE CASCADE,
  min_qty         numeric(15,3) NOT NULL CHECK (min_qty >= 0),
  discount_pct    numeric(6,2) NOT NULL CHECK (discount_pct >= 0 AND discount_pct <= 100),
  promo_code      varchar(40),
  priority        integer NOT NULL DEFAULT 10,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_price_cond_policy ON erp.price_condition_tiers (price_policy_id, is_active, min_qty DESC);
