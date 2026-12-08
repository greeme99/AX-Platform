-- CreateTable
CREATE TABLE "qms"."change_requests" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "change_no" VARCHAR(64) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "category" VARCHAR(16) NOT NULL,
    "description" VARCHAR(4000) NOT NULL,
    "product_id" UUID NOT NULL,
    "origin" VARCHAR(16) NOT NULL,
    "supplier_code" VARCHAR(64),
    "plm_change_id" UUID,
    "plm_change_no" VARCHAR(64),
    "plm_change_type" VARCHAR(8),
    "plm_change_status" VARCHAR(24),
    "customer_approval_required" BOOLEAN NOT NULL DEFAULT false,
    "customer_approval_reference" VARCHAR(300),
    "tightened_lots" INTEGER,
    "impacts" JSONB NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
    "reject_reason" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "approved_by" VARCHAR(100),
    "approved_at" TIMESTAMPTZ(3),
    "implemented_by" VARCHAR(100),
    "implemented_at" TIMESTAMPTZ(3),
    "verification_type" VARCHAR(8),
    "verification_id" UUID,
    "closed_by" VARCHAR(100),
    "closed_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "change_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "change_requests_company_code_status_product_id_idx" ON "qms"."change_requests"("company_code", "status", "product_id");

-- CreateIndex
CREATE INDEX "change_requests_company_code_supplier_code_idx" ON "qms"."change_requests"("company_code", "supplier_code");

-- CreateIndex
CREATE UNIQUE INDEX "change_requests_company_code_change_no_key" ON "qms"."change_requests"("company_code", "change_no");

