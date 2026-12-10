-- CreateTable
CREATE TABLE "qms"."supplier_ppaps" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "supplier_code" VARCHAR(64) NOT NULL,
    "part_no" VARCHAR(64) NOT NULL,
    "part_revision" VARCHAR(32) NOT NULL,
    "level" INTEGER NOT NULL,
    "reason" VARCHAR(2000) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
    "elements" JSONB NOT NULL,
    "reviews" JSONB NOT NULL DEFAULT '[]',
    "submitted_at" TIMESTAMPTZ(3),
    "submitted_by" VARCHAR(100),
    "decided_at" TIMESTAMPTZ(3),
    "decided_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by" VARCHAR(100) NOT NULL,
    "created_by_name" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_ppaps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."supplier_ppap_files" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "ppap_id" UUID NOT NULL,
    "element_no" INTEGER NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_mime" VARCHAR(100) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "file_sha256" VARCHAR(64) NOT NULL,
    "storage_key" VARCHAR(300) NOT NULL,
    "note" VARCHAR(1000),
    "uploaded_by" VARCHAR(100) NOT NULL,
    "uploaded_by_name" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_ppap_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_ppaps_company_code_supplier_code_created_at_idx" ON "qms"."supplier_ppaps"("company_code", "supplier_code", "created_at");

-- CreateIndex
CREATE INDEX "supplier_ppaps_company_code_status_created_at_idx" ON "qms"."supplier_ppaps"("company_code", "status", "created_at");

-- CreateIndex
CREATE INDEX "supplier_ppap_files_ppap_id_element_no_idx" ON "qms"."supplier_ppap_files"("ppap_id", "element_no");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_ppap_files_ppap_id_element_no_file_sha256_key" ON "qms"."supplier_ppap_files"("ppap_id", "element_no", "file_sha256");

