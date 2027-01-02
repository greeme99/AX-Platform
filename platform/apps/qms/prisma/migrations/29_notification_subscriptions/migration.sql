-- CreateTable
CREATE TABLE "qms"."notification_subscriptions" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "user_id" VARCHAR(100) NOT NULL,
    "event_type" VARCHAR(200) NOT NULL,
    "channel" VARCHAR(16) NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_subscriptions_company_code_user_id_event_type_c_key" ON "qms"."notification_subscriptions"("company_code", "user_id", "event_type", "channel");

-- CreateIndex
CREATE INDEX "notification_subscriptions_company_code_event_type_channel_idx" ON "qms"."notification_subscriptions"("company_code", "event_type", "channel");
