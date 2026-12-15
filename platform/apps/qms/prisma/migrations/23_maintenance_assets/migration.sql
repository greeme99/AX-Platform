-- CreateTable
CREATE TABLE "qms"."maintenance_assets" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "asset_no" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "line" VARCHAR(64),
    "location" VARCHAR(128),
    "gauge_equipment_id" UUID,
    "installed_on" DATE,
    "status" VARCHAR(16) NOT NULL DEFAULT 'RUNNING',
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "maintenance_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."maintenance_asset_events" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "asset_id" UUID NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "from_status" VARCHAR(16),
    "to_status" VARCHAR(16),
    "note" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_asset_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_assets_company_code_status_line_idx" ON "qms"."maintenance_assets"("company_code", "status", "line");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_assets_company_code_asset_no_key" ON "qms"."maintenance_assets"("company_code", "asset_no");

-- CreateIndex
CREATE INDEX "maintenance_asset_events_asset_id_created_at_idx" ON "qms"."maintenance_asset_events"("asset_id", "created_at");

-- AddForeignKey
ALTER TABLE "qms"."maintenance_asset_events" ADD CONSTRAINT "maintenance_asset_events_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "qms"."maintenance_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
