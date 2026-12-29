-- Removes all Week 6 DEMO seed data created by seed_demo.sql (leaves real/other data untouched).
DELETE FROM erp.capa_actions WHERE capa_no LIKE 'DEMO-CAPA-%';
DELETE FROM erp.quality_inspections WHERE inspection_no LIKE 'DEMO-QI-%';
DELETE FROM erp.inspection_standards WHERE id = 'a1000000-0000-4000-8000-000000000001';
DELETE FROM erp.demand_forecasts WHERE company_code = 'DEMO';
DELETE FROM erp.purchase_orders WHERE company_code = 'DEMO';
DELETE FROM erp.production_orders WHERE company_code = 'DEMO';
DELETE FROM erp.bom_items WHERE parent_item_id = '20000000-0000-4000-8000-000000000001';
DELETE FROM erp.lots WHERE lot_no LIKE 'DEMO-LOT-%';
DELETE FROM erp.inventory_tx WHERE warehouse_code = 'WH-DEMO';
DELETE FROM erp.inventory WHERE company_code = 'DEMO';
DELETE FROM erp.ap_entries WHERE company_code = 'DEMO';
DELETE FROM erp.ar_entries WHERE id = '71000000-0000-4000-8000-000000000001';
DELETE FROM erp.invoices WHERE company_code = 'DEMO';
DELETE FROM erp.sales_orders WHERE company_code = 'DEMO';
DELETE FROM erp.vendors WHERE company_code = 'DEMO';
DELETE FROM erp.customers WHERE company_code = 'DEMO';
