-- Additive ERP receipt of a MES-owned Shipment ID, persisted before FIFO LOT reservation.
ALTER TABLE erp.customers
  ADD COLUMN IF NOT EXISTS mdm_version INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS customer_role_active BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS erp.mes_shipment_line_links (
  shipment_instruction_line_id UUID PRIMARY KEY REFERENCES erp.shipment_instruction_lines(id),
  shipment_instruction_id UUID NOT NULL REFERENCES erp.shipment_instructions(id),
  mes_shipment_id TEXT NOT NULL UNIQUE,
  erp_customer_id UUID NOT NULL REFERENCES erp.customers(id),
  mdm_partner_id UUID NOT NULL,
  item_id UUID NOT NULL,
  company_code TEXT NOT NULL,
  warehouse_code TEXT NOT NULL,
  uom TEXT NOT NULL,
  instructed_qty NUMERIC(15,3) NOT NULL,
  event_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT mes_shipment_line_links_positive_qty CHECK (instructed_qty > 0)
);
CREATE INDEX IF NOT EXISTS idx_mes_shipment_line_links_instruction ON erp.mes_shipment_line_links(shipment_instruction_id);

ALTER TABLE erp.shipment_line_lot_reservations ADD COLUMN IF NOT EXISTS mes_shipment_id TEXT;
