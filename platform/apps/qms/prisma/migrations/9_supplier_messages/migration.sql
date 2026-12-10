-- CreateTable
CREATE TABLE "qms"."supplier_messages" (
    "id" UUID NOT NULL,
    "company_code" TEXT NOT NULL,
    "supplier_code" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "link" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "email_status" TEXT NOT NULL DEFAULT 'PENDING',
    "email_attempts" INTEGER NOT NULL DEFAULT 0,
    "email_next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email_last_error" TEXT,
    "email_sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_messages_company_code_supplier_code_created_at_idx" ON "qms"."supplier_messages"("company_code", "supplier_code", "created_at");

-- CreateIndex
CREATE INDEX "supplier_messages_email_status_email_next_at_idx" ON "qms"."supplier_messages"("email_status", "email_next_at");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_messages_company_code_supplier_code_dedupe_key_key" ON "qms"."supplier_messages"("company_code", "supplier_code", "dedupe_key");

