-- CreateTable
CREATE TABLE "qms"."suppliers" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(300) NOT NULL,
    "contact_email" VARCHAR(254),
    "status" VARCHAR(12) NOT NULL DEFAULT 'CANDIDATE',
    "pending_status" VARCHAR(12),
    "pending_reason" VARCHAR(2000),
    "pending_by" VARCHAR(100),
    "pending_at" TIMESTAMPTZ(3),
    "history" JSONB NOT NULL DEFAULT '[]',
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "suppliers_company_code_status_idx" ON "qms"."suppliers"("company_code", "status");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_company_code_code_key" ON "qms"."suppliers"("company_code", "code");

