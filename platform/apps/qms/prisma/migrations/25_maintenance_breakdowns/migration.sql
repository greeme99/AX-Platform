-- CreateTable
CREATE TABLE "qms"."maintenance_breakdowns" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "breakdown_no" VARCHAR(64) NOT NULL,
    "asset_id" UUID NOT NULL,
    "symptom" VARCHAR(2000) NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "stops_asset" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(16) NOT NULL DEFAULT 'REPORTED',
    "ncr_id" UUID,
    "capa_id" UUID,
    "repair_started_at" TIMESTAMPTZ(3),
    "repair_started_by" VARCHAR(100),
    "repaired_at" TIMESTAMPTZ(3),
    "repaired_by" VARCHAR(100),
    "cause" VARCHAR(2000),
    "action" VARCHAR(2000),
    "verified_at" TIMESTAMPTZ(3),
    "verified_by" VARCHAR(100),
    "verify_note" VARCHAR(2000),
    "cancel_reason" VARCHAR(2000),
    "downtime_minutes" INTEGER,
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "maintenance_breakdowns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_breakdowns_company_code_breakdown_no_key" ON "qms"."maintenance_breakdowns"("company_code", "breakdown_no");

-- CreateIndex
CREATE INDEX "maintenance_breakdowns_company_code_status_occurred_at_idx" ON "qms"."maintenance_breakdowns"("company_code", "status", "occurred_at");

-- CreateIndex
CREATE INDEX "maintenance_breakdowns_asset_id_occurred_at_idx" ON "qms"."maintenance_breakdowns"("asset_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "qms"."maintenance_breakdowns" ADD CONSTRAINT "maintenance_breakdowns_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "qms"."maintenance_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
