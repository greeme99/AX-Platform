-- CreateTable
CREATE TABLE "qms"."scar_attachments" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "scar_id" UUID NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_mime" VARCHAR(100) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "file_sha256" VARCHAR(64) NOT NULL,
    "storage_key" VARCHAR(300) NOT NULL,
    "note" VARCHAR(1000),
    "uploaded_by" VARCHAR(100) NOT NULL,
    "uploaded_by_name" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scar_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "scar_attachments_scar_id_created_at_idx" ON "qms"."scar_attachments"("scar_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "scar_attachments_scar_id_file_sha256_key" ON "qms"."scar_attachments"("scar_id", "file_sha256");

