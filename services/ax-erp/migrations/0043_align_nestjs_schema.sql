-- 0043_align_nestjs_schema.sql
-- Aligns a NestJS-Prisma-created erp schema with Rust migration expectations.
-- Safe to run on a fresh Rust-only DB (all operations are idempotent).

BEGIN;

-- ============================================================
-- 1. Convert TIMESTAMP WITHOUT TIME ZONE → TIMESTAMPTZ
--    Prisma uses 'timestamp(3) without time zone'; Rust uses TIMESTAMPTZ.
--    ALTER TYPE is safe on existing data (PG treats stored values as UTC).
-- ============================================================

ALTER TABLE erp.customers        ALTER COLUMN created_at              TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
ALTER TABLE erp.customers        ALTER COLUMN updated_at              TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';

ALTER TABLE erp.sales_orders     ALTER COLUMN created_at              TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
ALTER TABLE erp.sales_orders     ALTER COLUMN updated_at              TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';
ALTER TABLE erp.sales_orders     ALTER COLUMN ordered_at              TYPE TIMESTAMPTZ USING ordered_at AT TIME ZONE 'UTC';
ALTER TABLE erp.sales_orders     ALTER COLUMN requested_delivery_at   TYPE TIMESTAMPTZ USING requested_delivery_at AT TIME ZONE 'UTC';

ALTER TABLE erp.sales_order_lines ALTER COLUMN requested_delivery_at  TYPE TIMESTAMPTZ USING requested_delivery_at AT TIME ZONE 'UTC';

ALTER TABLE erp.shipment_instructions ALTER COLUMN created_at         TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
ALTER TABLE erp.shipment_instructions ALTER COLUMN updated_at         TYPE TIMESTAMPTZ USING updated_at AT TIME ZONE 'UTC';
ALTER TABLE erp.shipment_instructions ALTER COLUMN requested_ship_at  TYPE TIMESTAMPTZ USING requested_ship_at AT TIME ZONE 'UTC';

ALTER TABLE erp.billing_dues     ALTER COLUMN created_at              TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';

ALTER TABLE erp.invoices         ALTER COLUMN created_at              TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
ALTER TABLE erp.invoices         ALTER COLUMN issued_at               TYPE TIMESTAMPTZ USING issued_at AT TIME ZONE 'UTC';

ALTER TABLE erp.ar_entries       ALTER COLUMN created_at              TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
ALTER TABLE erp.ar_entries       ALTER COLUMN due_date                TYPE TIMESTAMPTZ USING due_date AT TIME ZONE 'UTC';

ALTER TABLE erp.revenue_recognitions ALTER COLUMN created_at          TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
ALTER TABLE erp.revenue_recognitions ALTER COLUMN recognized_at       TYPE TIMESTAMPTZ USING recognized_at AT TIME ZONE 'UTC';

ALTER TABLE erp.inbox_events     ALTER COLUMN processed_at            TYPE TIMESTAMPTZ USING processed_at AT TIME ZONE 'UTC';

ALTER TABLE erp.outbox           ALTER COLUMN created_at              TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';
ALTER TABLE erp.outbox           ALTER COLUMN time                    TYPE TIMESTAMPTZ USING time AT TIME ZONE 'UTC';
ALTER TABLE erp.outbox           ALTER COLUMN published_at            TYPE TIMESTAMPTZ USING published_at AT TIME ZONE 'UTC';
ALTER TABLE erp.outbox           ALTER COLUMN archived_at             TYPE TIMESTAMPTZ USING archived_at AT TIME ZONE 'UTC';

-- ============================================================
-- 2. Align DEFAULT expressions (CURRENT_TIMESTAMP → now())
--    Functionally identical in PG, but keeps pg_dump consistent.
-- ============================================================

ALTER TABLE erp.customers            ALTER COLUMN created_at    SET DEFAULT now();
ALTER TABLE erp.sales_orders         ALTER COLUMN created_at    SET DEFAULT now();
ALTER TABLE erp.shipment_instructions ALTER COLUMN created_at   SET DEFAULT now();
ALTER TABLE erp.billing_dues         ALTER COLUMN created_at    SET DEFAULT now();
ALTER TABLE erp.invoices             ALTER COLUMN created_at    SET DEFAULT now();
ALTER TABLE erp.ar_entries           ALTER COLUMN created_at    SET DEFAULT now();
ALTER TABLE erp.revenue_recognitions ALTER COLUMN created_at    SET DEFAULT now();
ALTER TABLE erp.inbox_events         ALTER COLUMN processed_at  SET DEFAULT now();
ALTER TABLE erp.outbox               ALTER COLUMN created_at    SET DEFAULT now();
ALTER TABLE erp.item_references      ALTER COLUMN source_updated_at SET DEFAULT now();
ALTER TABLE erp.warehouse_references ALTER COLUMN source_updated_at SET DEFAULT now();

-- ============================================================
-- 3. Add missing UNIQUE constraints (Prisma doesn't create these)
--    CREATE UNIQUE INDEX IF NOT EXISTS is idempotent.
-- ============================================================

CREATE UNIQUE INDEX IF NOT EXISTS customers_customer_code_key
    ON erp.customers (customer_code);

CREATE UNIQUE INDEX IF NOT EXISTS sales_orders_order_no_key
    ON erp.sales_orders (order_no);

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_sales_orders_customer_po') THEN
        ALTER TABLE erp.sales_orders
            ADD CONSTRAINT uq_sales_orders_customer_po UNIQUE (customer_id, customer_po_no);
    END IF;
END $$;

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_sales_order_lines_order_line') THEN
        ALTER TABLE erp.sales_order_lines
            ADD CONSTRAINT uq_sales_order_lines_order_line UNIQUE (sales_order_id, line_no);
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS shipment_instructions_instruction_no_key
    ON erp.shipment_instructions (instruction_no);

CREATE UNIQUE INDEX IF NOT EXISTS invoices_invoice_no_key
    ON erp.invoices (invoice_no);

CREATE UNIQUE INDEX IF NOT EXISTS item_references_item_code_key
    ON erp.item_references (item_code);

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'uq_warehouse_references_company_code') THEN
        ALTER TABLE erp.warehouse_references
            ADD CONSTRAINT uq_warehouse_references_company_code UNIQUE (company_code, warehouse_code);
    END IF;
END $$;

COMMIT;
