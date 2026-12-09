-- AlterTable
ALTER TABLE "qms"."assistant_exchanges" ADD COLUMN     "kind" VARCHAR(16) NOT NULL DEFAULT 'QA',
ADD COLUMN     "used_at" TIMESTAMPTZ(3),
ALTER COLUMN "question" SET DATA TYPE VARCHAR(2000);

