-- CreateTable
CREATE TABLE "qms"."complaint_inquiries" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "complaint_id" UUID NOT NULL,
    "question" VARCHAR(2000) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'OPEN',
    "answer" VARCHAR(4000),
    "asked_by" VARCHAR(100) NOT NULL,
    "asked_by_name" VARCHAR(200),
    "asked_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_by" VARCHAR(100),
    "answered_by_name" VARCHAR(200),
    "answered_at" TIMESTAMPTZ(3),

    CONSTRAINT "complaint_inquiries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "complaint_inquiries_complaint_id_asked_at_idx" ON "qms"."complaint_inquiries"("complaint_id", "asked_at");

