-- AX-WMS G2-4 재고실사 Snapshot과 승인된 재고조정 이력을 저장한다.
CREATE TABLE wms.cycle_counts (
  id UUID PRIMARY KEY,
  count_no VARCHAR(50) NOT NULL UNIQUE,
  warehouse_id UUID NOT NULL REFERENCES wms.warehouses(id),
  location_id UUID NOT NULL REFERENCES wms.locations(id),
  company_code VARCHAR(10) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'COUNTED',
  counted_at TIMESTAMPTZ NOT NULL,
  created_by VARCHAR(100) NOT NULL,
  approved_by VARCHAR(100),
  approved_at TIMESTAMPTZ,
  posted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_wms_cycle_count_status CHECK (status IN ('COUNTED', 'POSTED', 'CANCELLED'))
);

CREATE INDEX ix_wms_cycle_counts_company_status ON wms.cycle_counts(company_code, status, counted_at);

CREATE TABLE wms.cycle_count_lines (
  id UUID PRIMARY KEY,
  cycle_count_id UUID NOT NULL REFERENCES wms.cycle_counts(id) ON DELETE CASCADE,
  item_id UUID NOT NULL,
  lot_no VARCHAR(80) NOT NULL DEFAULT '',
  uom VARCHAR(10) NOT NULL,
  system_qty NUMERIC(15,3) NOT NULL,
  counted_qty NUMERIC(15,3) NOT NULL,
  CONSTRAINT uq_wms_cycle_count_line UNIQUE (cycle_count_id, item_id, lot_no, uom),
  CONSTRAINT ck_wms_cycle_count_qty CHECK (system_qty >= 0 AND counted_qty >= 0)
);

CREATE TABLE wms.stock_adjustments (
  id UUID PRIMARY KEY,
  warehouse_id UUID NOT NULL REFERENCES wms.warehouses(id),
  location_id UUID NOT NULL REFERENCES wms.locations(id),
  item_id UUID NOT NULL,
  lot_no VARCHAR(80) NOT NULL DEFAULT '',
  uom VARCHAR(10) NOT NULL,
  delta NUMERIC(15,3) NOT NULL,
  qty_before NUMERIC(15,3) NOT NULL,
  qty_after NUMERIC(15,3) NOT NULL,
  reason VARCHAR(500) NOT NULL,
  cycle_count_id UUID REFERENCES wms.cycle_counts(id),
  approved_by VARCHAR(100) NOT NULL,
  posted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_wms_adjustment_delta CHECK (delta <> 0),
  CONSTRAINT ck_wms_adjustment_qty CHECK (qty_before >= 0 AND qty_after >= 0 AND qty_after = qty_before + delta)
);

CREATE INDEX ix_wms_adjustments_stock ON wms.stock_adjustments(warehouse_id, location_id, item_id, posted_at);
