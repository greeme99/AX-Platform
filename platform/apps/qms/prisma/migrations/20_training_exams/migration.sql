-- CreateTable
CREATE TABLE "qms"."training_exams" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "course_id" UUID NOT NULL,
    "pass_score" INTEGER NOT NULL,
    "max_attempts" INTEGER NOT NULL,
    "questions" JSONB NOT NULL,
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "training_exams_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."training_exam_attempts" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "exam_id" UUID NOT NULL,
    "course_id" UUID NOT NULL,
    "trainee_id" VARCHAR(100) NOT NULL,
    "score" INTEGER NOT NULL,
    "result" VARCHAR(8) NOT NULL,
    "answers" JSONB NOT NULL,
    "record_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_exam_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "training_exams_company_code_idx" ON "qms"."training_exams"("company_code");

-- CreateIndex
CREATE UNIQUE INDEX "training_exams_course_id_key" ON "qms"."training_exams"("course_id");

-- CreateIndex
CREATE INDEX "training_exam_attempts_company_code_course_id_trainee_id_cr_idx" ON "qms"."training_exam_attempts"("company_code", "course_id", "trainee_id", "created_at");
