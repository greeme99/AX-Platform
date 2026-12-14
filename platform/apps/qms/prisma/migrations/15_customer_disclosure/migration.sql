-- AlterTable
ALTER TABLE "qms"."complaints" ADD COLUMN     "customer_summary" JSONB,
ADD COLUMN     "disclosed_at" TIMESTAMPTZ(3),
ADD COLUMN     "disclosed_by" VARCHAR(100);

