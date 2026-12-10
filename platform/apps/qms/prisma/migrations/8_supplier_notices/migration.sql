-- CreateTable
CREATE TABLE "qms"."supplier_notices" (
    "id" UUID NOT NULL,
    "company_code" TEXT NOT NULL,
    "supplier_code" TEXT,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3),
    "withdrawn_at" TIMESTAMPTZ(3),
    "created_by" TEXT NOT NULL,
    "created_by_name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_notices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_notices_company_code_created_at_idx" ON "qms"."supplier_notices"("company_code", "created_at");

-- CreateIndex
CREATE INDEX "supplier_notices_company_code_supplier_code_idx" ON "qms"."supplier_notices"("company_code", "supplier_code");

