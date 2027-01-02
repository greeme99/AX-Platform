-- CreateTable
CREATE TABLE "qms"."pfmea_row_links" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "pfmea_id" UUID NOT NULL,
    "row_id" VARCHAR(8) NOT NULL,
    "defect_code" VARCHAR(64),
    "ncr_id" UUID,
    "note" VARCHAR(1000),
    "link_key" VARCHAR(160) NOT NULL,
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pfmea_row_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "pfmea_row_links_pfmea_id_link_key_key" ON "qms"."pfmea_row_links"("pfmea_id", "link_key");

-- CreateIndex
CREATE INDEX "pfmea_row_links_company_code_pfmea_id_row_id_idx" ON "qms"."pfmea_row_links"("company_code", "pfmea_id", "row_id");
