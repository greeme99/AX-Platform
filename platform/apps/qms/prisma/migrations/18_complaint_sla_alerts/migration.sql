-- CreateTable
CREATE TABLE "qms"."complaint_sla_alerts" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "complaint_id" UUID NOT NULL,
    "complaint_no" VARCHAR(64) NOT NULL,
    "customer_code" VARCHAR(64) NOT NULL,
    "milestone" VARCHAR(10) NOT NULL,
    "state" VARCHAR(10) NOT NULL,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "dedupe_key" VARCHAR(120) NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "email_status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    "email_attempts" INTEGER NOT NULL DEFAULT 0,
    "email_next_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "email_last_error" VARCHAR(300),
    "email_sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "complaint_sla_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "complaint_sla_alerts_company_code_created_at_idx" ON "qms"."complaint_sla_alerts"("company_code", "created_at");

-- CreateIndex
CREATE INDEX "complaint_sla_alerts_email_status_email_next_at_idx" ON "qms"."complaint_sla_alerts"("email_status", "email_next_at");

-- CreateIndex
CREATE UNIQUE INDEX "complaint_sla_alerts_company_code_dedupe_key_key" ON "qms"."complaint_sla_alerts"("company_code", "dedupe_key");

