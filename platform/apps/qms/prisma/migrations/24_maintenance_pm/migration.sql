-- CreateTable
CREATE TABLE "qms"."maintenance_plans" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "asset_id" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "instructions" VARCHAR(2000),
    "interval_days" INTEGER NOT NULL,
    "next_due_on" DATE NOT NULL,
    "last_done_on" DATE,
    "status" VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
    "order_seq" INTEGER NOT NULL DEFAULT 0,
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "maintenance_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."maintenance_orders" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "order_no" VARCHAR(64) NOT NULL,
    "plan_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "due_on" DATE NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "started_at" TIMESTAMPTZ(3),
    "started_by" VARCHAR(100),
    "completed_at" TIMESTAMPTZ(3),
    "completed_by" VARCHAR(100),
    "done_on" DATE,
    "result" VARCHAR(8),
    "note" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "maintenance_orders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_plans_company_code_status_next_due_on_idx" ON "qms"."maintenance_plans"("company_code", "status", "next_due_on");

-- CreateIndex
CREATE INDEX "maintenance_plans_asset_id_idx" ON "qms"."maintenance_plans"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_orders_company_code_order_no_key" ON "qms"."maintenance_orders"("company_code", "order_no");

-- CreateIndex
CREATE INDEX "maintenance_orders_company_code_status_due_on_idx" ON "qms"."maintenance_orders"("company_code", "status", "due_on");

-- CreateIndex
CREATE INDEX "maintenance_orders_plan_id_idx" ON "qms"."maintenance_orders"("plan_id");

-- CreateIndex
CREATE INDEX "maintenance_orders_asset_id_idx" ON "qms"."maintenance_orders"("asset_id");

-- AddForeignKey
ALTER TABLE "qms"."maintenance_plans" ADD CONSTRAINT "maintenance_plans_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "qms"."maintenance_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."maintenance_orders" ADD CONSTRAINT "maintenance_orders_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "qms"."maintenance_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."maintenance_orders" ADD CONSTRAINT "maintenance_orders_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "qms"."maintenance_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
