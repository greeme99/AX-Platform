-- AlterTable
ALTER TABLE "qms"."supplier_audits" ADD COLUMN     "completed_by" VARCHAR(100),
ADD COLUMN     "started_by" VARCHAR(100);

