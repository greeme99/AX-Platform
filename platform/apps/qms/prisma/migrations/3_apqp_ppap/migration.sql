-- CreateTable
CREATE TABLE "qms"."apqp_projects" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "project_no" VARCHAR(64) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "product_id" UUID NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'ACTIVE',
    "current_phase" INTEGER NOT NULL DEFAULT 1,
    "deliverables" JSONB NOT NULL,
    "gates" JSONB NOT NULL DEFAULT '{}',
    "cancel_reason" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "apqp_projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."ppap_submissions" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "ppap_no" VARCHAR(64) NOT NULL,
    "product_id" UUID NOT NULL,
    "apqp_project_id" UUID,
    "customer_code" VARCHAR(64) NOT NULL,
    "level" INTEGER NOT NULL,
    "elements" JSONB NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'DRAFT',
    "submitted_by" VARCHAR(100),
    "submitted_at" TIMESTAMPTZ(3),
    "customer_document_no" VARCHAR(128),
    "decided_by" VARCHAR(100),
    "decided_at" TIMESTAMPTZ(3),
    "customer_note" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ppap_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "apqp_projects_company_code_status_product_id_idx" ON "qms"."apqp_projects"("company_code", "status", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "apqp_projects_company_code_project_no_key" ON "qms"."apqp_projects"("company_code", "project_no");

-- CreateIndex
CREATE INDEX "ppap_submissions_company_code_status_product_id_idx" ON "qms"."ppap_submissions"("company_code", "status", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "ppap_submissions_company_code_ppap_no_key" ON "qms"."ppap_submissions"("company_code", "ppap_no");

