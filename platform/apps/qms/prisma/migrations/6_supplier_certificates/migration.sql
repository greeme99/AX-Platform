-- CreateTable
CREATE TABLE "qms"."supplier_certificates" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "supplier_id" UUID NOT NULL,
    "standard" VARCHAR(16) NOT NULL,
    "cert_no" VARCHAR(100) NOT NULL,
    "issuer" VARCHAR(200) NOT NULL,
    "issued_on" DATE NOT NULL,
    "expires_on" DATE NOT NULL,
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_certificates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_certificates_company_code_expires_on_idx" ON "qms"."supplier_certificates"("company_code", "expires_on");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_certificates_company_code_supplier_id_standard_cer_key" ON "qms"."supplier_certificates"("company_code", "supplier_id", "standard", "cert_no");

