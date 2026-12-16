-- CreateTable
CREATE TABLE "qms"."kpi_reports" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "report" VARCHAR(16) NOT NULL,
    "granularity" VARCHAR(8) NOT NULL,
    "window_days" INTEGER NOT NULL,
    "product_id" UUID,
    "work_center" VARCHAR(64),
    "schedule" VARCHAR(8) NOT NULL,
    "status" VARCHAR(16) NOT NULL,
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "kpi_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."kpi_report_runs" (
    "id" UUID NOT NULL,
    "report_id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "trigger" VARCHAR(16) NOT NULL,
    "scheduled_for" VARCHAR(10),
    "from_date" VARCHAR(10) NOT NULL,
    "to_date" VARCHAR(10) NOT NULL,
    "csv" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "kpi_report_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "kpi_reports_company_code_status_idx" ON "qms"."kpi_reports"("company_code", "status");

-- CreateIndex
CREATE INDEX "kpi_report_runs_report_id_created_at_idx" ON "qms"."kpi_report_runs"("report_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "kpi_report_runs_report_id_scheduled_for_key" ON "qms"."kpi_report_runs"("report_id", "scheduled_for");

-- AddForeignKey
ALTER TABLE "qms"."kpi_report_runs" ADD CONSTRAINT "kpi_report_runs_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "qms"."kpi_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
