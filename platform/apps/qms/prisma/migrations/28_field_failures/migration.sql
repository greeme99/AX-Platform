-- CreateTable
CREATE TABLE "qms"."field_failures" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "product_id" UUID NOT NULL,
    "serial_no" VARCHAR(64) NOT NULL,
    "failed_at" TIMESTAMPTZ(3) NOT NULL,
    "operating_hours" INTEGER NOT NULL,
    "repair_minutes" INTEGER,
    "defect_code" VARCHAR(64),
    "ncr_id" UUID,
    "complaint_id" UUID,
    "note" VARCHAR(1000),
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "field_failures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "field_failures_company_code_product_id_failed_at_idx" ON "qms"."field_failures"("company_code", "product_id", "failed_at");

-- CreateIndex
CREATE INDEX "field_failures_company_code_serial_no_idx" ON "qms"."field_failures"("company_code", "serial_no");
