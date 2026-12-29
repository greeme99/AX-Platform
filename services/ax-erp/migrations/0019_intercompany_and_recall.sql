-- 0019_intercompany_and_recall.sql
-- Wave L (Bizentro Phase 3 Multi-entity): Intercompany SO/PO pairing

CREATE TABLE IF NOT EXISTS erp.intercompany_pairs (
    id UUID PRIMARY KEY,
    pair_no VARCHAR(48) NOT NULL UNIQUE,
    seller_company_code VARCHAR(16) NOT NULL DEFAULT 'AX',
    buyer_company_code VARCHAR(16) NOT NULL DEFAULT 'DEMO',
    item_id UUID NOT NULL,
    qty NUMERIC(18, 3) NOT NULL CHECK (qty > 0),
    unit_price NUMERIC(18, 4) NOT NULL DEFAULT 0,
    currency VARCHAR(8) NOT NULL DEFAULT 'KRW',
    sales_order_id UUID,
    purchase_order_id UUID,
    status VARCHAR(24) NOT NULL DEFAULT 'PAIRED',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_intercompany_pairs_created
    ON erp.intercompany_pairs (created_at DESC);
