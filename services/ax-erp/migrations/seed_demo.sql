-- AX-ERP Week 6 Demo Seed Data (company_code = 'DEMO', idempotent & removable via cleanup_demo.sql)
-- Provides 6 months of realistic sales/inventory trends, open AR/AP, MRP shortage, production OEE, quality SPC & CAPA.

DO $$
DECLARE
    v_cust UUID := '10000000-0000-4000-8000-000000000001';
    v_vnd  UUID := '10000000-0000-4000-8000-000000000002';
    v_fg   UUID := '20000000-0000-4000-8000-000000000001';
    v_rm1  UUID := '20000000-0000-4000-8000-000000000002';
    v_rm2  UUID := '20000000-0000-4000-8000-000000000003';
    v_so   UUID;
    v_inv  UUID;
    v_po   UUID := '30000000-0000-4000-8000-000000000001';
    v_mo1  UUID := '40000000-0000-4000-8000-000000000001';
    v_mo2  UUID := '40000000-0000-4000-8000-000000000002';
    v_lot  UUID := '50000000-0000-4000-8000-000000000001';
    m_idx  INT;
    v_dt   TIMESTAMPTZ;
    v_amt  NUMERIC(18,4);
    v_qty  NUMERIC(15,3);
BEGIN
    INSERT INTO erp.customers (id, customer_code, customer_name, country_code, currency, payment_term, credit_limit, grade, status, company_code)
    VALUES (v_cust, 'DEMO-CUST-001', '데모전자(주)', 'KR', 'KRW', 'NET30', 500000000, 'A', 'ACTIVE', 'DEMO')
    ON CONFLICT (customer_code) DO NOTHING;

    INSERT INTO erp.vendors (id, vendor_code, vendor_name, country_code, currency, payment_term, status, company_code)
    VALUES (v_vnd, 'DEMO-VND-001', '데모반도체(주)', 'KR', 'KRW', 'NET45', 'ACTIVE', 'DEMO')
    ON CONFLICT (vendor_code) DO NOTHING;

    -- 6 months of Sales Orders, Invoices, and Inventory Movements
    FOR m_idx IN 0..5 LOOP
        v_dt  := (DATE_TRUNC('month', NOW()) - (m_idx || ' months')::INTERVAL) + INTERVAL '14 days';
        v_so  := ('60000000-0000-4000-8000-00000000000' || (m_idx + 1))::UUID;
        v_inv := ('70000000-0000-4000-8000-00000000000' || (m_idx + 1))::UUID;
        v_amt := (12000000 + (5 - m_idx) * 2800000)::NUMERIC(18,4);
        v_qty := (120 + (5 - m_idx) * 20)::NUMERIC(15,3);

        INSERT INTO erp.sales_orders (id, order_no, customer_id, company_code, currency, status, ordered_at, created_at)
        VALUES (v_so, 'DEMO-SO-2026-0' || (m_idx + 1), v_cust, 'DEMO', 'KRW',
                CASE WHEN m_idx = 0 THEN 'CONFIRMED' ELSE 'ISSUED' END, v_dt, v_dt)
        ON CONFLICT (order_no) DO NOTHING;

        INSERT INTO erp.invoices (id, invoice_no, sales_order_id, customer_id, company_code, currency, total_amount, status, issued_at, created_at)
        VALUES (v_inv, 'DEMO-INV-2026-0' || (m_idx + 1), v_so, v_cust, 'DEMO', 'KRW', v_amt, 'ISSUED', v_dt, v_dt)
        ON CONFLICT (invoice_no) DO NOTHING;

        INSERT INTO erp.inventory_tx (id, warehouse_code, item_id, tx_type, qty_delta, ref_type, created_at)
        VALUES (('80000000-0000-4000-8000-00000000000' || (m_idx + 1))::UUID,
                'WH-DEMO', v_fg, CASE WHEN m_idx % 2 = 0 THEN 'IN' ELSE 'OUT' END,
                CASE WHEN m_idx % 2 = 0 THEN v_qty ELSE -v_qty / 2 END, 'DEMO_SEED', v_dt)
        ON CONFLICT (id) DO NOTHING;
    END LOOP;

    -- Open AR / AP
    INSERT INTO erp.ar_entries (id, invoice_id, customer_id, amount, currency, status, created_at)
    VALUES ('71000000-0000-4000-8000-000000000001', '70000000-0000-4000-8000-000000000001', v_cust, 26000000, 'KRW', 'OPEN', NOW())
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO erp.ap_entries (id, ap_no, vendor_id, company_code, amount, currency, status, created_at)
    VALUES ('72000000-0000-4000-8000-000000000001', 'DEMO-AP-000001', v_vnd, 'DEMO', 14500000, 'KRW', 'OPEN', NOW())
    ON CONFLICT (ap_no) DO NOTHING;

    -- Inventory & LOT (consistent)
    INSERT INTO erp.inventory (id, warehouse_code, item_id, company_code, qty_on_hand, updated_at)
    VALUES ('81000000-0000-4000-8000-000000000001', 'WH-DEMO', v_fg,  'DEMO', 420, NOW()),
           ('81000000-0000-4000-8000-000000000002', 'WH-DEMO', v_rm1, 'DEMO',  40, NOW()),
           ('81000000-0000-4000-8000-000000000003', 'WH-DEMO', v_rm2, 'DEMO', 180, NOW())
    ON CONFLICT (warehouse_code, item_id) DO NOTHING;

    INSERT INTO erp.lots (id, lot_no, warehouse_code, item_id, initial_qty, remaining_qty, ref_type, ref_id)
    VALUES (v_lot, 'DEMO-LOT-000001', 'WH-DEMO', v_fg, 420, 420, 'DEMO_SEED', NULL)
    ON CONFLICT (lot_no) DO NOTHING;

    -- BOM & Production Orders (creates real MRP shortage on v_rm1)
    INSERT INTO erp.bom_items (id, parent_item_id, component_item_id, qty_per, uom)
    VALUES ('21000000-0000-4000-8000-000000000001', v_fg, v_rm1, 2, 'EA'),
           ('21000000-0000-4000-8000-000000000002', v_fg, v_rm2, 1, 'EA')
    ON CONFLICT (parent_item_id, component_item_id) DO NOTHING;

    INSERT INTO erp.production_orders (id, order_no, item_id, warehouse_code, company_code, planned_qty, completed_qty, scrap_qty, uom, status, released_at)
    VALUES (v_mo1, 'DEMO-MO-000001', v_fg, 'WH-DEMO', 'DEMO', 200, 120, 6, 'EA', 'PARTIALLY_COMPLETED', NOW() - INTERVAL '5 days'),
           (v_mo2, 'DEMO-MO-000002', v_fg, 'WH-DEMO', 'DEMO', 150, 150, 4, 'EA', 'COMPLETED', NOW() - INTERVAL '20 days')
    ON CONFLICT (order_no) DO NOTHING;

    -- Overdue open PO (creates SCM risk signal)
    INSERT INTO erp.purchase_orders (id, po_no, po_type, vendor_id, company_code, currency, status, expected_delivery_at)
    VALUES (v_po, 'DEMO-PO-000001', 'STANDARD', v_vnd, 'DEMO', 'KRW', 'APPROVED', NOW() - INTERVAL '3 days')
    ON CONFLICT (po_no) DO NOTHING;

    INSERT INTO erp.purchase_order_lines (id, purchase_order_id, line_no, item_id, ordered_qty, received_qty, uom, unit_price)
    VALUES ('31000000-0000-4000-8000-000000000001', v_po, 1, v_rm1, 50, 0, 'EA', 12000)
    ON CONFLICT (purchase_order_id, line_no) DO NOTHING;

    -- Demand Forecast (for MAPE)
    INSERT INTO erp.demand_forecasts (id, forecast_no, item_id, company_code, period_key, forecast_qty, actual_qty)
    VALUES ('91000000-0000-4000-8000-000000000001', 'DEMO-DF-000001', v_fg, 'DEMO', TO_CHAR(NOW() - INTERVAL '1 month', 'YYYY-MM'), 190, 200),
           ('91000000-0000-4000-8000-000000000002', 'DEMO-DF-000002', v_fg, 'DEMO', TO_CHAR(NOW() - INTERVAL '2 months', 'YYYY-MM'), 175, 160)
    ON CONFLICT (forecast_no) DO NOTHING;

    -- Quality Standard, Inspections & open CAPA
    INSERT INTO erp.inspection_standards (id, item_id, inspection_type, characteristic, lsl, usl, target_value, uom)
    VALUES ('a1000000-0000-4000-8000-000000000001', v_fg, 'OQC', '치수(mm)', 9.5, 10.5, 10.0, 'mm')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO erp.quality_inspections (id, inspection_no, item_id, inspection_type, lot_no, sample_qty, defect_qty, measured_value, verdict, source)
    VALUES ('a2000000-0000-4000-8000-000000000001', 'DEMO-QI-000001', v_fg, 'OQC', 'DEMO-LOT-000001', 10, 0, 10.02, 'PASS', 'ERP'),
           ('a2000000-0000-4000-8000-000000000002', 'DEMO-QI-000002', v_fg, 'OQC', 'DEMO-LOT-000001', 10, 0,  9.98, 'PASS', 'QMS'),
           ('a2000000-0000-4000-8000-000000000003', 'DEMO-QI-000003', v_fg, 'OQC', 'DEMO-LOT-000001', 10, 1, 10.55, 'FAIL', 'QMS')
    ON CONFLICT (inspection_no) DO NOTHING;

    INSERT INTO erp.capa_actions (id, capa_no, inspection_id, item_id, capa_type, title, root_cause, action_plan, status)
    VALUES ('a3000000-0000-4000-8000-000000000001', 'DEMO-CAPA-000001', 'a2000000-0000-4000-8000-000000000003', v_fg, 'CORRECTIVE', '치수 공차 초과 개선', '금형 마모 추정', '금형 점검 및 보정', 'OPEN')
    ON CONFLICT (capa_no) DO NOTHING;
END $$;
