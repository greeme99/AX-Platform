-- P64 additive evidence for WMS canonical warehouse identity and independent MES delivery.
ALTER TABLE erp.shipment_line_lot_reservations
    ADD COLUMN IF NOT EXISTS warehouse_id UUID;

ALTER TABLE erp.outbox
    ADD COLUMN IF NOT EXISTS mes_published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS mes_attempts INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_outbox_mes_shipment_pending
    ON erp.outbox(created_at)
    WHERE type IN ('com.ax.erp.shipment-instruction.issued.v1', 'erp.shipment-instruction.issued')
      AND mes_published_at IS NULL
      AND archived_at IS NULL;
