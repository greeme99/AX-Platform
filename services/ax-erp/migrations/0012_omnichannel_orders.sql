-- 0012_omnichannel_orders.sql
-- Multi-channel sales order support: B2B(CRM), B2B(PRM), B2C, ONLINE, D2C

ALTER TABLE erp.sales_orders
  ADD COLUMN IF NOT EXISTS channel VARCHAR(24) NOT NULL DEFAULT 'B2B_CRM',
  ADD COLUMN IF NOT EXISTS channel_ref_no VARCHAR(80);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'sales_orders_channel_check'
      AND conrelid = 'erp.sales_orders'::regclass
  ) THEN
    ALTER TABLE erp.sales_orders
      ADD CONSTRAINT sales_orders_channel_check
      CHECK (channel IN ('B2B_CRM', 'B2B_PRM', 'B2C', 'ONLINE', 'D2C'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_orders_channel
  ON erp.sales_orders (channel);

UPDATE erp.sales_orders
SET channel = 'B2B_CRM',
    channel_ref_no = COALESCE(channel_ref_no, customer_po_no, order_no)
WHERE order_no LIKE 'SO-CRM-%' AND channel = 'B2B_CRM';
