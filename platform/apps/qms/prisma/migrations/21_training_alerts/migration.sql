-- CreateTable
CREATE TABLE "qms"."training_alerts" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "course_id" UUID NOT NULL,
    "course_no" VARCHAR(64) NOT NULL,
    "trainee_id" VARCHAR(100) NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "dedupe_key" VARCHAR(220) NOT NULL,
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "training_alerts_company_code_trainee_id_created_at_idx" ON "qms"."training_alerts"("company_code", "trainee_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "training_alerts_company_code_dedupe_key_key" ON "qms"."training_alerts"("company_code", "dedupe_key");
