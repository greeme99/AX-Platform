-- CreateTable
CREATE TABLE "qms"."supplier_audits" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "audit_no" VARCHAR(64) NOT NULL,
    "supplier_code" VARCHAR(64) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "scope" VARCHAR(2000) NOT NULL,
    "planned_date" DATE NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PLANNED',
    "checklist" JSONB NOT NULL,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "lead_auditor_id" VARCHAR(100) NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_audits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "supplier_audits_company_code_supplier_code_planned_date_idx" ON "qms"."supplier_audits"("company_code", "supplier_code", "planned_date");

-- CreateIndex
CREATE INDEX "supplier_audits_company_code_status_planned_date_idx" ON "qms"."supplier_audits"("company_code", "status", "planned_date");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_audits_company_code_audit_no_key" ON "qms"."supplier_audits"("company_code", "audit_no");

