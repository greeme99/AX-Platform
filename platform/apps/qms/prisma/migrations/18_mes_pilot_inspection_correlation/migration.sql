-- Existing QMS inspection lots retain their source references and snapshots.
-- IF NOT EXISTS: db push may have already created these columns from schema.prisma.
ALTER TABLE "qms"."inspection_lots"
  ADD COLUMN IF NOT EXISTS "mes_production_result_id" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "mes_work_order_id" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "mes_lot_id" VARCHAR(128),
  ADD COLUMN IF NOT EXISTS "mes_request_hash" VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS "inspection_lots_company_code_mes_production_result_id_key"
  ON "qms"."inspection_lots"("company_code", "mes_production_result_id");
