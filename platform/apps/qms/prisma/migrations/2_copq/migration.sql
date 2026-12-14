-- CreateTable
CREATE TABLE "qms"."copq_rates" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "product_id" UUID,
    "scope_key" VARCHAR(64) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "effective_from" DATE NOT NULL,
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "copq_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."copq_entries" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "category" VARCHAR(24) NOT NULL,
    "element" VARCHAR(32) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "quantity" DECIMAL(18,6),
    "hours" DECIMAL(10,2),
    "basis" VARCHAR(16) NOT NULL,
    "rate_id" UUID,
    "source_type" VARCHAR(16) NOT NULL,
    "source_id" UUID,
    "product_id" UUID,
    "defect_code" VARCHAR(64),
    "supplier_code" VARCHAR(64),
    "memo" VARCHAR(1000),
    "reverses_id" UUID,
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "copq_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."copq_periods" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "period" VARCHAR(7) NOT NULL,
    "revenue" DECIMAL(18,2),
    "status" VARCHAR(8) NOT NULL DEFAULT 'OPEN',
    "closed_by" VARCHAR(100),
    "closed_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "copq_periods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."supplier_chargebacks" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "supplier_code" VARCHAR(64) NOT NULL,
    "scar_id" UUID,
    "period" VARCHAR(7) NOT NULL,
    "claimed_amount" DECIMAL(18,2) NOT NULL,
    "recovered_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" VARCHAR(8) NOT NULL DEFAULT 'OPEN',
    "memo" VARCHAR(1000),
    "waive_reason" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "settled_by" VARCHAR(100),
    "settled_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "supplier_chargebacks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "copq_rates_company_code_scope_key_effective_from_key" ON "qms"."copq_rates"("company_code", "scope_key", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "copq_entries_reverses_id_key" ON "qms"."copq_entries"("reverses_id");

-- CreateIndex
CREATE INDEX "copq_entries_company_code_period_idx" ON "qms"."copq_entries"("company_code", "period");

-- CreateIndex
CREATE INDEX "copq_entries_company_code_source_type_source_id_idx" ON "qms"."copq_entries"("company_code", "source_type", "source_id");

-- CreateIndex
CREATE INDEX "copq_entries_company_code_supplier_code_period_idx" ON "qms"."copq_entries"("company_code", "supplier_code", "period");

-- CreateIndex
CREATE UNIQUE INDEX "copq_periods_company_code_period_key" ON "qms"."copq_periods"("company_code", "period");

-- CreateIndex
CREATE INDEX "supplier_chargebacks_company_code_supplier_code_period_idx" ON "qms"."supplier_chargebacks"("company_code", "supplier_code", "period");

-- CreateIndex
CREATE INDEX "supplier_chargebacks_company_code_status_idx" ON "qms"."supplier_chargebacks"("company_code", "status");

