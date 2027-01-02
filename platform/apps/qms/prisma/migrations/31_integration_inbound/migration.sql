-- CreateTable
CREATE TABLE "qms"."integration_inbound_events" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "source" VARCHAR(8) NOT NULL,
    "event_type" VARCHAR(32) NOT NULL,
    "external_id" VARCHAR(128) NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "payload_hash" VARCHAR(64) NOT NULL,
    "payload" JSONB NOT NULL,
    "status" VARCHAR(12) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "result_type" VARCHAR(32),
    "result_id" UUID,
    "error" VARCHAR(500),
    "received_by" VARCHAR(100) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "integration_inbound_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "integration_inbound_events_company_code_status_received_at_idx" ON "qms"."integration_inbound_events"("company_code", "status", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "integration_inbound_events_company_code_source_external_id_key" ON "qms"."integration_inbound_events"("company_code", "source", "external_id");
