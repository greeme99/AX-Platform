-- CreateTable
CREATE TABLE "qms"."training_sessions" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "course_id" UUID NOT NULL,
    "starts_at" TIMESTAMPTZ(3) NOT NULL,
    "location" VARCHAR(100),
    "instructor" VARCHAR(100),
    "capacity" INTEGER NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PLANNED',
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."training_enrollments" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "session_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "trainee_id" VARCHAR(100) NOT NULL,
    "attendance" VARCHAR(10) NOT NULL DEFAULT 'ENROLLED',
    "record_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "training_sessions_company_code_course_id_starts_at_idx" ON "qms"."training_sessions"("company_code", "course_id", "starts_at");

-- CreateIndex
CREATE INDEX "training_enrollments_company_code_trainee_id_idx" ON "qms"."training_enrollments"("company_code", "trainee_id");

-- CreateIndex
CREATE INDEX "training_enrollments_company_code_course_id_idx" ON "qms"."training_enrollments"("company_code", "course_id");

-- CreateIndex
CREATE UNIQUE INDEX "training_enrollments_session_id_trainee_id_key" ON "qms"."training_enrollments"("session_id", "trainee_id");
