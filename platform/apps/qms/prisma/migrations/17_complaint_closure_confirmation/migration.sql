-- AlterTable
ALTER TABLE "qms"."complaints" ADD COLUMN     "confirmations" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "confirmed_at" TIMESTAMPTZ(3),
ADD COLUMN     "reopen_count" INTEGER NOT NULL DEFAULT 0;

