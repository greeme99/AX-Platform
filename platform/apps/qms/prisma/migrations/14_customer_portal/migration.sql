-- AlterTable
ALTER TABLE "qms"."complaints" ADD COLUMN     "channel" VARCHAR(12) NOT NULL DEFAULT 'INTERNAL';

-- CreateTable
CREATE TABLE "qms"."complaint_attachments" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "complaint_id" UUID NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_mime" VARCHAR(100) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "file_sha256" VARCHAR(64) NOT NULL,
    "storage_key" VARCHAR(300) NOT NULL,
    "note" VARCHAR(1000),
    "uploaded_by" VARCHAR(100) NOT NULL,
    "uploaded_by_name" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "complaint_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "complaint_attachments_complaint_id_created_at_idx" ON "qms"."complaint_attachments"("complaint_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "complaint_attachments_complaint_id_file_sha256_key" ON "qms"."complaint_attachments"("complaint_id", "file_sha256");

