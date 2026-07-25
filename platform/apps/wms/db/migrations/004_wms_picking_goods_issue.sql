-- AX-WMS G2-3 Picking·Goods Issue 진행수량. 할당수량을 초과하지 않도록 DB Check로 방어한다.
ALTER TABLE wms.stock_allocations
  ADD COLUMN picked_qty NUMERIC(15,3) NOT NULL DEFAULT 0,
  ADD COLUMN issued_qty NUMERIC(15,3) NOT NULL DEFAULT 0,
  ADD CONSTRAINT ck_wms_allocation_pick CHECK (picked_qty >= 0 AND picked_qty <= quantity),
  ADD CONSTRAINT ck_wms_allocation_issue CHECK (issued_qty >= 0 AND issued_qty <= picked_qty);
