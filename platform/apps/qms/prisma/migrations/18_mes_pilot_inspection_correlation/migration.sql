-- Existing QMS inspection lots retain their source references and snapshots.
ALTER TABLE "qms"."inspection_lots"
  ADD COLUMN "mes_production_result_id" VARCHAR(128),
  ADD COLUMN "mes_work_order_id" VARCHAR(128),
  ADD COLUMN "mes_lot_id" VARCHAR(128),
  ADD COLUMN "mes_request_hash" VARCHAR(64);

CREATE UNIQUE INDEX "inspection_lots_company_code_mes_production_result_id_key"
  ON "qms"."inspection_lots"("company_code", "mes_production_result_id");
