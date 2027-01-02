-- CreateTable
CREATE TABLE "qms"."internal_audit_plans" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "audit_no" VARCHAR(64) NOT NULL,
    "year" INTEGER NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "scope" VARCHAR(2000) NOT NULL,
    "auditee_department" VARCHAR(64) NOT NULL,
    "planned_date" DATE NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PLANNED',
    "auditors" JSONB NOT NULL,
    "lead_auditor_id" VARCHAR(100) NOT NULL,
    "checklist" JSONB NOT NULL,
    "findings" JSONB NOT NULL DEFAULT '[]',
    "report" JSONB,
    "created_by" VARCHAR(100) NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "started_by" VARCHAR(100),
    "completed_at" TIMESTAMPTZ(3),
    "completed_by" VARCHAR(100),
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "internal_audit_plans_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "internal_audit_plans_company_code_year_planned_date_idx" ON "qms"."internal_audit_plans"("company_code", "year", "planned_date");

-- CreateIndex
CREATE INDEX "internal_audit_plans_company_code_status_planned_date_idx" ON "qms"."internal_audit_plans"("company_code", "status", "planned_date");

-- CreateIndex
CREATE UNIQUE INDEX "internal_audit_plans_company_code_audit_no_key" ON "qms"."internal_audit_plans"("company_code", "audit_no");
