-- CreateTable
CREATE TABLE "qms"."pfmea_actions" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "pfmea_id" UUID NOT NULL,
    "row_id" VARCHAR(8) NOT NULL,
    "description" VARCHAR(1000) NOT NULL,
    "owner_id" VARCHAR(100) NOT NULL,
    "due_date" DATE NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "evidence_uri" VARCHAR(1000),
    "note" VARCHAR(2000),
    "completed_at" TIMESTAMPTZ(3),
    "completed_by" VARCHAR(100),
    "new_severity" INTEGER,
    "new_occurrence" INTEGER,
    "new_detection" INTEGER,
    "residual_rpn" INTEGER,
    "residual_ap" VARCHAR(1),
    "cancel_reason" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pfmea_actions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pfmea_actions_company_code_pfmea_id_row_id_idx" ON "qms"."pfmea_actions"("company_code", "pfmea_id", "row_id");

-- CreateIndex
CREATE INDEX "pfmea_actions_company_code_status_due_date_idx" ON "qms"."pfmea_actions"("company_code", "status", "due_date");
