-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "qms";

-- CreateEnum
CREATE TYPE "qms"."SpecificationStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'ACTIVE', 'SUPERSEDED', 'OBSOLETE');

-- CreateEnum
CREATE TYPE "qms"."InspectionType" AS ENUM ('INCOMING', 'IN_PROCESS', 'FINAL', 'OUTGOING', 'CUSTOMER_RETURN');

-- CreateEnum
CREATE TYPE "qms"."LotStatus" AS ENUM ('PLANNED', 'READY', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "qms"."QualityDecision" AS ENUM ('PENDING', 'PASS', 'FAIL', 'CONDITIONAL_ACCEPT');

-- CreateEnum
CREATE TYPE "qms"."NonconformanceStatus" AS ENUM ('OPEN', 'CONTAINED', 'UNDER_ANALYSIS', 'DISPOSITIONED', 'CLOSED');

-- CreateEnum
CREATE TYPE "qms"."Severity" AS ENUM ('MINOR', 'MAJOR', 'CRITICAL');

-- CreateEnum
CREATE TYPE "qms"."ExecutionStatus" AS ENUM ('NOT_REQUIRED', 'PENDING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "qms"."CapaStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'IN_PROGRESS', 'EFFECTIVENESS_REVIEW', 'CLOSED');

-- CreateEnum
CREATE TYPE "qms"."EffectivenessResult" AS ENUM ('PENDING', 'EFFECTIVE', 'NOT_EFFECTIVE');

-- CreateEnum
CREATE TYPE "qms"."ActionStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "qms"."DocumentStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'EFFECTIVE', 'SUPERSEDED', 'OBSOLETE');

-- CreateTable
CREATE TABLE "qms"."outbox" (
    "id" UUID NOT NULL,
    "type" VARCHAR(200) NOT NULL,
    "source" VARCHAR(100) NOT NULL,
    "time" TIMESTAMPTZ(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),
    "archived_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."processed_events" (
    "event_id" UUID NOT NULL,
    "event_type" VARCHAR(200) NOT NULL,
    "event_source" VARCHAR(100) NOT NULL,
    "business_key" VARCHAR(200) NOT NULL,
    "payload_hash" VARCHAR(64) NOT NULL,
    "processed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "processed_events_pkey" PRIMARY KEY ("event_id")
);

-- CreateTable
CREATE TABLE "qms"."idempotency_records" (
    "scope" VARCHAR(700) NOT NULL,
    "request_hash" VARCHAR(64) NOT NULL,
    "state" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    "status_code" INTEGER,
    "response" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("scope")
);

-- CreateTable
CREATE TABLE "qms"."actor_directory" (
    "company_code" VARCHAR(32) NOT NULL,
    "actor_id" VARCHAR(100) NOT NULL,
    "display_name" VARCHAR(200) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "actor_directory_pkey" PRIMARY KEY ("company_code","actor_id")
);

-- CreateTable
CREATE TABLE "qms"."audit_logs" (
    "id" UUID NOT NULL,
    "actor_id" VARCHAR(100) NOT NULL,
    "roles" JSONB NOT NULL,
    "action" VARCHAR(100) NOT NULL,
    "resource" VARCHAR(100) NOT NULL,
    "resource_id" VARCHAR(100),
    "company_code" VARCHAR(32) NOT NULL,
    "reason" VARCHAR(2000),
    "before" JSONB,
    "after" JSONB,
    "trace_id" VARCHAR(100),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."inspection_specifications" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "revision" VARCHAR(32) NOT NULL,
    "inspection_type" "qms"."InspectionType" NOT NULL,
    "product_id" UUID,
    "product_revision_id" UUID,
    "operation_id" VARCHAR(128),
    "partner_id" VARCHAR(128),
    "effective_from" DATE NOT NULL,
    "effective_to" DATE,
    "sampling_plan_code" VARCHAR(64),
    "sampling" JSONB,
    "work_instructions" JSONB,
    "characteristics" JSONB NOT NULL,
    "status" "qms"."SpecificationStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by" VARCHAR(100) NOT NULL,
    "reviewed_by" VARCHAR(100),
    "approved_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inspection_specifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."inspection_lots" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "specification_id" UUID NOT NULL,
    "specification_revision" VARCHAR(32) NOT NULL,
    "specification_snapshot" JSONB NOT NULL,
    "inspection_type" "qms"."InspectionType" NOT NULL,
    "product_id" UUID NOT NULL,
    "product_revision_id" UUID,
    "lot_no" VARCHAR(128),
    "serial_no" VARCHAR(128),
    "quantity" DECIMAL(18,6),
    "work_center" VARCHAR(64),
    "supplier_code" VARCHAR(64),
    "source_reference" JSONB NOT NULL,
    "additional_references" JSONB,
    "status" "qms"."LotStatus" NOT NULL DEFAULT 'READY',
    "decision" "qms"."QualityDecision" NOT NULL DEFAULT 'PENDING',
    "conditional_acceptance_reason" VARCHAR(2000),
    "approved_exception_reference" JSONB,
    "nonconformance_id" UUID,
    "sampling" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "inspection_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."measurements" (
    "id" UUID NOT NULL,
    "inspection_lot_id" UUID NOT NULL,
    "characteristic_code" VARCHAR(64) NOT NULL,
    "numeric_value" DECIMAL(24,10),
    "text_value" VARCHAR(1000),
    "boolean_value" BOOLEAN,
    "measured_at" TIMESTAMPTZ(3) NOT NULL,
    "measured_by" VARCHAR(100) NOT NULL,
    "corrects_measurement_id" UUID,
    "correction_reason" VARCHAR(1000),
    "equipment_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "measurements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."nonconformances" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "source_type" VARCHAR(32) NOT NULL,
    "severity" "qms"."Severity" NOT NULL,
    "description" VARCHAR(4000) NOT NULL,
    "inspection_lot_id" UUID,
    "affected_reference" JSONB NOT NULL,
    "additional_references" JSONB,
    "status" "qms"."NonconformanceStatus" NOT NULL DEFAULT 'OPEN',
    "containment" JSONB,
    "analysis" JSONB,
    "disposition" JSONB,
    "execution_status" "qms"."ExecutionStatus" NOT NULL DEFAULT 'NOT_REQUIRED',
    "request_id" UUID,
    "capa_id" UUID,
    "raised_by" VARCHAR(100) NOT NULL,
    "approved_by" VARCHAR(100),
    "defect_codes" VARCHAR(64)[] DEFAULT ARRAY[]::VARCHAR(64)[],
    "defect_location" VARCHAR(64),
    "quantity" DECIMAL(18,6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "nonconformances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."capas" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "source_reference" JSONB NOT NULL,
    "root_cause" VARCHAR(4000),
    "effectiveness_criteria" VARCHAR(2000),
    "observation_days" INTEGER,
    "due_date" DATE NOT NULL,
    "status" "qms"."CapaStatus" NOT NULL DEFAULT 'DRAFT',
    "effectiveness_result" "qms"."EffectivenessResult" NOT NULL DEFAULT 'PENDING',
    "effectiveness_review" JSONB,
    "created_by" VARCHAR(100) NOT NULL,
    "approved_by" VARCHAR(100),
    "effectiveness_reviewed_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "capas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."capa_actions" (
    "id" UUID NOT NULL,
    "capa_id" UUID NOT NULL,
    "action_type" VARCHAR(20) NOT NULL,
    "description" VARCHAR(2000) NOT NULL,
    "owner_id" VARCHAR(128) NOT NULL,
    "due_date" DATE NOT NULL,
    "status" "qms"."ActionStatus" NOT NULL DEFAULT 'OPEN',
    "completed_at" TIMESTAMPTZ(3),
    "completed_by" VARCHAR(100),
    "evidence_uri" VARCHAR(2000),

    CONSTRAINT "capa_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."trace_links" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "parent_system" VARCHAR(32) NOT NULL,
    "parent_type" VARCHAR(64) NOT NULL,
    "parent_id" VARCHAR(128) NOT NULL,
    "child_system" VARCHAR(32) NOT NULL,
    "child_type" VARCHAR(64) NOT NULL,
    "child_id" VARCHAR(128) NOT NULL,
    "quantity" DECIMAL(18,6),
    "note" VARCHAR(1000),
    "voids_link_id" UUID,
    "void_reason" VARCHAR(1000),
    "recorded_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trace_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."controlled_documents" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "doc_no" VARCHAR(64) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "category" VARCHAR(32) NOT NULL,
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "controlled_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."document_versions" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "revision" VARCHAR(16) NOT NULL,
    "change_summary" VARCHAR(2000) NOT NULL,
    "status" "qms"."DocumentStatus" NOT NULL DEFAULT 'DRAFT',
    "file_name" VARCHAR(255),
    "file_mime" VARCHAR(100),
    "file_size" INTEGER,
    "file_sha256" VARCHAR(64),
    "storage_key" VARCHAR(300),
    "uploaded_by" VARCHAR(100),
    "authored_by" VARCHAR(100) NOT NULL,
    "reviewed_by" VARCHAR(100),
    "approved_by" VARCHAR(100),
    "released_by" VARCHAR(100),
    "effective_at" TIMESTAMPTZ(3),
    "superseded_at" TIMESTAMPTZ(3),
    "obsoleted_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."document_signatures" (
    "id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "signer_id" VARCHAR(100) NOT NULL,
    "signer_name" VARCHAR(200) NOT NULL,
    "role" VARCHAR(64) NOT NULL,
    "meaning" VARCHAR(32) NOT NULL,
    "content_sha256" VARCHAR(64) NOT NULL,
    "comment" VARCHAR(2000),
    "signed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."defect_catalog_items" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "category" VARCHAR(64),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "defect_catalog_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."ncr_attachments" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "nonconformance_id" UUID NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "file_mime" VARCHAR(100) NOT NULL,
    "file_size" INTEGER NOT NULL,
    "file_sha256" VARCHAR(64) NOT NULL,
    "storage_key" VARCHAR(300) NOT NULL,
    "note" VARCHAR(1000),
    "uploaded_by" VARCHAR(100) NOT NULL,
    "uploaded_by_name" VARCHAR(200),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ncr_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."spc_signals" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "specification_code" VARCHAR(64) NOT NULL,
    "characteristic_code" VARCHAR(64) NOT NULL,
    "inspection_lot_id" UUID NOT NULL,
    "measurement_id" UUID NOT NULL,
    "chart" VARCHAR(16) NOT NULL,
    "rules" INTEGER[],
    "value" DOUBLE PRECISION NOT NULL,
    "center_line" DOUBLE PRECISION NOT NULL,
    "ucl" DOUBLE PRECISION NOT NULL,
    "lcl" DOUBLE PRECISION NOT NULL,
    "action" VARCHAR(16) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "nonconformance_id" UUID,
    "acknowledged_by" VARCHAR(100),
    "acknowledged_at" TIMESTAMPTZ(3),
    "acknowledgement_note" VARCHAR(2000),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "spc_signals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."sampling_states" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "specification_code" VARCHAR(64) NOT NULL,
    "severity" VARCHAR(16) NOT NULL DEFAULT 'NORMAL',
    "recent" BOOLEAN[],
    "consecutive_accepted" INTEGER NOT NULL DEFAULT 0,
    "switching_score" INTEGER NOT NULL DEFAULT 0,
    "tightened_rejected" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sampling_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."equipment" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "code" VARCHAR(64) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "equipment_category" VARCHAR(16) NOT NULL DEFAULT 'GAUGE',
    "equipment_type" VARCHAR(64),
    "location" VARCHAR(128),
    "resolution" DECIMAL(24,10),
    "calibration_interval_days" INTEGER NOT NULL DEFAULT 0,
    "status" VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
    "calibration_result" VARCHAR(16),
    "calibration_due_at" TIMESTAMPTZ(3),
    "maintenance_interval_days" INTEGER,
    "maintenance_result" VARCHAR(16),
    "maintenance_due_at" TIMESTAMPTZ(3),
    "usage_limit" INTEGER,
    "usage_count" INTEGER NOT NULL DEFAULT 0,
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "equipment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."maintenance_records" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "equipment_id" UUID NOT NULL,
    "maintained_at" TIMESTAMPTZ(3) NOT NULL,
    "result" VARCHAR(16) NOT NULL,
    "note" VARCHAR(2000),
    "due_at" TIMESTAMPTZ(3),
    "performed_by" VARCHAR(100) NOT NULL,
    "corrects_record_id" UUID,
    "correction_reason" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "maintenance_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."calibration_records" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "equipment_id" UUID NOT NULL,
    "calibrated_at" TIMESTAMPTZ(3) NOT NULL,
    "result" VARCHAR(16) NOT NULL,
    "due_at" TIMESTAMPTZ(3),
    "certificate_reference" JSONB,
    "note" VARCHAR(2000),
    "performed_by" VARCHAR(100) NOT NULL,
    "corrects_record_id" UUID,
    "correction_reason" VARCHAR(1000),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "calibration_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."msa_studies" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "equipment_id" UUID NOT NULL,
    "study_type" VARCHAR(16) NOT NULL,
    "characteristic_code" VARCHAR(64),
    "input" JSONB NOT NULL,
    "result" JSONB NOT NULL,
    "verdict" VARCHAR(16) NOT NULL,
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "msa_studies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."complaints" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "complaint_no" VARCHAR(64) NOT NULL,
    "customer_code" VARCHAR(64) NOT NULL,
    "customer_reference" VARCHAR(128),
    "product_id" UUID,
    "lot_no" VARCHAR(128),
    "defect_codes" VARCHAR(64)[] DEFAULT ARRAY[]::VARCHAR(64)[],
    "description" VARCHAR(4000) NOT NULL,
    "quantity" DECIMAL(18,6),
    "severity" "qms"."Severity" NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "stages" JSONB NOT NULL DEFAULT '{}',
    "parent_complaint_id" UUID,
    "nonconformance_id" UUID,
    "created_by" VARCHAR(100) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "complaints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."scars" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "scar_no" VARCHAR(64) NOT NULL,
    "supplier_code" VARCHAR(64) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "description" VARCHAR(4000) NOT NULL,
    "nonconformance_id" UUID,
    "complaint_id" UUID,
    "due_at" TIMESTAMPTZ(3) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'ISSUED',
    "responses" JSONB NOT NULL DEFAULT '[]',
    "reviews" JSONB NOT NULL DEFAULT '[]',
    "first_responded_at" TIMESTAMPTZ(3),
    "issued_by" VARCHAR(100) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "scars_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."internal_audits" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "audit_no" VARCHAR(64) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "standard" VARCHAR(16) NOT NULL,
    "audit_type" VARCHAR(16) NOT NULL,
    "area" VARCHAR(128) NOT NULL,
    "scope" VARCHAR(2000) NOT NULL,
    "planned_date" DATE NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PLANNED',
    "checklist" JSONB NOT NULL,
    "lead_auditor_id" VARCHAR(100) NOT NULL,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "internal_audits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."audit_findings" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "audit_id" UUID NOT NULL,
    "finding_no" VARCHAR(80) NOT NULL,
    "checklist_code" VARCHAR(32),
    "clause" VARCHAR(32) NOT NULL,
    "grade" VARCHAR(16) NOT NULL,
    "description" VARCHAR(4000) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "created_by" VARCHAR(100) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "closed_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_findings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."quality_actions" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "source_type" VARCHAR(20) NOT NULL,
    "source_id" UUID NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "description" VARCHAR(4000),
    "owner_id" VARCHAR(100) NOT NULL,
    "due_date" DATE NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "history" JSONB NOT NULL DEFAULT '[]',
    "completed_by" VARCHAR(100),
    "verified_by" VARCHAR(100),
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "quality_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."pfmeas" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "pfmea_no" VARCHAR(64) NOT NULL,
    "revision" VARCHAR(32) NOT NULL,
    "title" VARCHAR(300) NOT NULL,
    "product_id" UUID NOT NULL,
    "product_revision_id" UUID,
    "items" JSONB NOT NULL,
    "status" "qms"."SpecificationStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by" VARCHAR(100) NOT NULL,
    "reviewed_by" VARCHAR(100),
    "approved_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "pfmeas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."control_plans" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "plan_no" VARCHAR(64) NOT NULL,
    "revision" VARCHAR(32) NOT NULL,
    "phase" VARCHAR(16) NOT NULL,
    "product_id" UUID NOT NULL,
    "pfmea_id" UUID,
    "items" JSONB NOT NULL,
    "status" "qms"."SpecificationStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by" VARCHAR(100) NOT NULL,
    "reviewed_by" VARCHAR(100),
    "approved_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "control_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."first_article_inspections" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "fai_no" VARCHAR(64) NOT NULL,
    "control_plan_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "reason" VARCHAR(24) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "measurements" JSONB NOT NULL DEFAULT '[]',
    "status" VARCHAR(16) NOT NULL DEFAULT 'DRAFT',
    "ncr_id" UUID,
    "evidence_uri" VARCHAR(2000),
    "reject_reason" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "submitted_by" VARCHAR(100),
    "decided_by" VARCHAR(100),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "first_article_inspections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."assistant_exchanges" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "actor_id" VARCHAR(100) NOT NULL,
    "question" VARCHAR(1000) NOT NULL,
    "answer" TEXT NOT NULL,
    "citations" JSONB NOT NULL,
    "dropped_citations" JSONB NOT NULL,
    "provider" VARCHAR(16) NOT NULL,
    "model" VARCHAR(100),
    "latency_ms" INTEGER NOT NULL,
    "record_count" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_exchanges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."notification_deliveries" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32),
    "key" VARCHAR(200) NOT NULL,
    "event_type" VARCHAR(200) NOT NULL,
    "channel" VARCHAR(16) NOT NULL,
    "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL,
    "last_error" VARCHAR(200),
    "record_ref" VARCHAR(128),
    "message" VARCHAR(1000) NOT NULL,
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."reliability_plans" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "plan_no" VARCHAR(64) NOT NULL,
    "revision" VARCHAR(32) NOT NULL,
    "product_id" UUID NOT NULL,
    "items" JSONB NOT NULL,
    "status" VARCHAR(24) NOT NULL DEFAULT 'DRAFT',
    "reject_reason" VARCHAR(2000),
    "created_by" VARCHAR(100) NOT NULL,
    "approved_by" VARCHAR(100),
    "approved_at" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "reliability_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."reliability_test_results" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "plan_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "item_no" VARCHAR(16) NOT NULL,
    "test_type" VARCHAR(16) NOT NULL,
    "item_name" VARCHAR(200) NOT NULL,
    "allowed_failures" INTEGER NOT NULL,
    "tested_at" TIMESTAMPTZ(3) NOT NULL,
    "sample_size" INTEGER NOT NULL,
    "failures" JSONB NOT NULL,
    "total_failures" INTEGER NOT NULL,
    "verdict" VARCHAR(8) NOT NULL,
    "ncr_id" UUID,
    "created_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reliability_test_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."training_courses" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "course_no" VARCHAR(64) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "target_roles" JSONB NOT NULL,
    "document_id" UUID,
    "validity_months" INTEGER,
    "block_inspection" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" VARCHAR(100) NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "training_courses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."training_records" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "course_id" UUID NOT NULL,
    "trainee_id" VARCHAR(100) NOT NULL,
    "completed_at" TIMESTAMPTZ(3) NOT NULL,
    "result" VARCHAR(8) NOT NULL,
    "document_revision" VARCHAR(16),
    "expires_at" TIMESTAMPTZ(3),
    "recorded_by" VARCHAR(100) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "training_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "qms"."retraining_tasks" (
    "id" UUID NOT NULL,
    "company_code" VARCHAR(32) NOT NULL,
    "course_id" UUID NOT NULL,
    "trainee_id" VARCHAR(100) NOT NULL,
    "document_revision" VARCHAR(16) NOT NULL,
    "status" VARCHAR(8) NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "retraining_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "outbox_published_at_created_at_idx" ON "qms"."outbox"("published_at", "created_at");

-- CreateIndex
CREATE INDEX "outbox_archived_at_created_at_idx" ON "qms"."outbox"("archived_at", "created_at");

-- CreateIndex
CREATE INDEX "processed_events_event_type_processed_at_idx" ON "qms"."processed_events"("event_type", "processed_at");

-- CreateIndex
CREATE INDEX "idempotency_records_expires_at_idx" ON "qms"."idempotency_records"("expires_at");

-- CreateIndex
CREATE INDEX "audit_logs_company_code_resource_resource_id_created_at_idx" ON "qms"."audit_logs"("company_code", "resource", "resource_id", "created_at");

-- CreateIndex
CREATE INDEX "inspection_specifications_company_code_status_product_id_idx" ON "qms"."inspection_specifications"("company_code", "status", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "inspection_specifications_company_code_code_revision_key" ON "qms"."inspection_specifications"("company_code", "code", "revision");

-- CreateIndex
CREATE INDEX "inspection_lots_company_code_status_product_id_idx" ON "qms"."inspection_lots"("company_code", "status", "product_id");

-- CreateIndex
CREATE INDEX "inspection_lots_company_code_work_center_status_idx" ON "qms"."inspection_lots"("company_code", "work_center", "status");

-- CreateIndex
CREATE INDEX "inspection_lots_company_code_supplier_code_created_at_idx" ON "qms"."inspection_lots"("company_code", "supplier_code", "created_at");

-- CreateIndex
CREATE INDEX "measurements_inspection_lot_id_characteristic_code_created__idx" ON "qms"."measurements"("inspection_lot_id", "characteristic_code", "created_at");

-- CreateIndex
CREATE INDEX "measurements_equipment_id_measured_at_idx" ON "qms"."measurements"("equipment_id", "measured_at");

-- CreateIndex
CREATE INDEX "measurements_characteristic_code_measured_at_idx" ON "qms"."measurements"("characteristic_code", "measured_at");

-- CreateIndex
CREATE INDEX "nonconformances_company_code_status_severity_idx" ON "qms"."nonconformances"("company_code", "status", "severity");

-- CreateIndex
CREATE INDEX "nonconformances_company_code_created_at_idx" ON "qms"."nonconformances"("company_code", "created_at");

-- CreateIndex
CREATE INDEX "capas_company_code_status_due_date_idx" ON "qms"."capas"("company_code", "status", "due_date");

-- CreateIndex
CREATE INDEX "capa_actions_capa_id_status_idx" ON "qms"."capa_actions"("capa_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "trace_links_voids_link_id_key" ON "qms"."trace_links"("voids_link_id");

-- CreateIndex
CREATE INDEX "trace_links_company_code_parent_system_parent_type_parent_i_idx" ON "qms"."trace_links"("company_code", "parent_system", "parent_type", "parent_id");

-- CreateIndex
CREATE INDEX "trace_links_company_code_child_system_child_type_child_id_idx" ON "qms"."trace_links"("company_code", "child_system", "child_type", "child_id");

-- CreateIndex
CREATE UNIQUE INDEX "controlled_documents_company_code_doc_no_key" ON "qms"."controlled_documents"("company_code", "doc_no");

-- CreateIndex
CREATE INDEX "document_versions_company_code_status_idx" ON "qms"."document_versions"("company_code", "status");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_document_id_revision_key" ON "qms"."document_versions"("document_id", "revision");

-- CreateIndex
CREATE INDEX "document_signatures_version_id_signed_at_idx" ON "qms"."document_signatures"("version_id", "signed_at");

-- CreateIndex
CREATE UNIQUE INDEX "defect_catalog_items_company_code_kind_code_key" ON "qms"."defect_catalog_items"("company_code", "kind", "code");

-- CreateIndex
CREATE INDEX "ncr_attachments_nonconformance_id_created_at_idx" ON "qms"."ncr_attachments"("nonconformance_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ncr_attachments_nonconformance_id_file_sha256_key" ON "qms"."ncr_attachments"("nonconformance_id", "file_sha256");

-- CreateIndex
CREATE UNIQUE INDEX "spc_signals_measurement_id_key" ON "qms"."spc_signals"("measurement_id");

-- CreateIndex
CREATE INDEX "spc_signals_company_code_status_created_at_idx" ON "qms"."spc_signals"("company_code", "status", "created_at");

-- CreateIndex
CREATE INDEX "spc_signals_inspection_lot_id_status_idx" ON "qms"."spc_signals"("inspection_lot_id", "status");

-- CreateIndex
CREATE INDEX "spc_signals_company_code_specification_code_characteristic__idx" ON "qms"."spc_signals"("company_code", "specification_code", "characteristic_code");

-- CreateIndex
CREATE UNIQUE INDEX "sampling_states_company_code_specification_code_key" ON "qms"."sampling_states"("company_code", "specification_code");

-- CreateIndex
CREATE INDEX "equipment_company_code_calibration_due_at_idx" ON "qms"."equipment"("company_code", "calibration_due_at");

-- CreateIndex
CREATE INDEX "equipment_company_code_maintenance_due_at_idx" ON "qms"."equipment"("company_code", "maintenance_due_at");

-- CreateIndex
CREATE UNIQUE INDEX "equipment_company_code_code_key" ON "qms"."equipment"("company_code", "code");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_records_corrects_record_id_key" ON "qms"."maintenance_records"("corrects_record_id");

-- CreateIndex
CREATE INDEX "maintenance_records_equipment_id_maintained_at_idx" ON "qms"."maintenance_records"("equipment_id", "maintained_at");

-- CreateIndex
CREATE UNIQUE INDEX "calibration_records_corrects_record_id_key" ON "qms"."calibration_records"("corrects_record_id");

-- CreateIndex
CREATE INDEX "calibration_records_equipment_id_calibrated_at_idx" ON "qms"."calibration_records"("equipment_id", "calibrated_at");

-- CreateIndex
CREATE INDEX "msa_studies_equipment_id_created_at_idx" ON "qms"."msa_studies"("equipment_id", "created_at");

-- CreateIndex
CREATE INDEX "complaints_company_code_status_received_at_idx" ON "qms"."complaints"("company_code", "status", "received_at");

-- CreateIndex
CREATE INDEX "complaints_company_code_parent_complaint_id_idx" ON "qms"."complaints"("company_code", "parent_complaint_id");

-- CreateIndex
CREATE UNIQUE INDEX "complaints_company_code_complaint_no_key" ON "qms"."complaints"("company_code", "complaint_no");

-- CreateIndex
CREATE INDEX "scars_company_code_supplier_code_created_at_idx" ON "qms"."scars"("company_code", "supplier_code", "created_at");

-- CreateIndex
CREATE INDEX "scars_company_code_status_due_at_idx" ON "qms"."scars"("company_code", "status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "scars_company_code_scar_no_key" ON "qms"."scars"("company_code", "scar_no");

-- CreateIndex
CREATE INDEX "internal_audits_company_code_status_planned_date_idx" ON "qms"."internal_audits"("company_code", "status", "planned_date");

-- CreateIndex
CREATE UNIQUE INDEX "internal_audits_company_code_audit_no_key" ON "qms"."internal_audits"("company_code", "audit_no");

-- CreateIndex
CREATE INDEX "audit_findings_company_code_status_idx" ON "qms"."audit_findings"("company_code", "status");

-- CreateIndex
CREATE INDEX "audit_findings_audit_id_idx" ON "qms"."audit_findings"("audit_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_findings_company_code_finding_no_key" ON "qms"."audit_findings"("company_code", "finding_no");

-- CreateIndex
CREATE INDEX "quality_actions_company_code_source_type_source_id_idx" ON "qms"."quality_actions"("company_code", "source_type", "source_id");

-- CreateIndex
CREATE INDEX "quality_actions_company_code_owner_id_status_idx" ON "qms"."quality_actions"("company_code", "owner_id", "status");

-- CreateIndex
CREATE INDEX "quality_actions_company_code_status_due_date_idx" ON "qms"."quality_actions"("company_code", "status", "due_date");

-- CreateIndex
CREATE INDEX "pfmeas_company_code_status_product_id_idx" ON "qms"."pfmeas"("company_code", "status", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "pfmeas_company_code_pfmea_no_revision_key" ON "qms"."pfmeas"("company_code", "pfmea_no", "revision");

-- CreateIndex
CREATE INDEX "control_plans_company_code_status_product_id_idx" ON "qms"."control_plans"("company_code", "status", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "control_plans_company_code_plan_no_revision_key" ON "qms"."control_plans"("company_code", "plan_no", "revision");

-- CreateIndex
CREATE INDEX "first_article_inspections_company_code_status_idx" ON "qms"."first_article_inspections"("company_code", "status");

-- CreateIndex
CREATE UNIQUE INDEX "first_article_inspections_company_code_fai_no_key" ON "qms"."first_article_inspections"("company_code", "fai_no");

-- CreateIndex
CREATE INDEX "assistant_exchanges_company_code_actor_id_created_at_idx" ON "qms"."assistant_exchanges"("company_code", "actor_id", "created_at");

-- CreateIndex
CREATE INDEX "notification_deliveries_status_next_attempt_at_idx" ON "qms"."notification_deliveries"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "notification_deliveries_company_code_created_at_idx" ON "qms"."notification_deliveries"("company_code", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_key_channel_key" ON "qms"."notification_deliveries"("key", "channel");

-- CreateIndex
CREATE INDEX "reliability_plans_company_code_status_product_id_idx" ON "qms"."reliability_plans"("company_code", "status", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "reliability_plans_company_code_plan_no_revision_key" ON "qms"."reliability_plans"("company_code", "plan_no", "revision");

-- CreateIndex
CREATE INDEX "reliability_test_results_company_code_plan_id_item_no_teste_idx" ON "qms"."reliability_test_results"("company_code", "plan_id", "item_no", "tested_at");

-- CreateIndex
CREATE INDEX "reliability_test_results_company_code_product_id_tested_at_idx" ON "qms"."reliability_test_results"("company_code", "product_id", "tested_at");

-- CreateIndex
CREATE INDEX "training_courses_company_code_document_id_idx" ON "qms"."training_courses"("company_code", "document_id");

-- CreateIndex
CREATE UNIQUE INDEX "training_courses_company_code_course_no_key" ON "qms"."training_courses"("company_code", "course_no");

-- CreateIndex
CREATE INDEX "training_records_company_code_course_id_trainee_id_complete_idx" ON "qms"."training_records"("company_code", "course_id", "trainee_id", "completed_at");

-- CreateIndex
CREATE INDEX "training_records_company_code_trainee_id_idx" ON "qms"."training_records"("company_code", "trainee_id");

-- CreateIndex
CREATE INDEX "retraining_tasks_company_code_status_idx" ON "qms"."retraining_tasks"("company_code", "status");

-- CreateIndex
CREATE INDEX "retraining_tasks_company_code_trainee_id_status_idx" ON "qms"."retraining_tasks"("company_code", "trainee_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "retraining_tasks_course_id_trainee_id_document_revision_key" ON "qms"."retraining_tasks"("course_id", "trainee_id", "document_revision");

-- AddForeignKey
ALTER TABLE "qms"."inspection_lots" ADD CONSTRAINT "inspection_lots_specification_id_fkey" FOREIGN KEY ("specification_id") REFERENCES "qms"."inspection_specifications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."measurements" ADD CONSTRAINT "measurements_inspection_lot_id_fkey" FOREIGN KEY ("inspection_lot_id") REFERENCES "qms"."inspection_lots"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."measurements" ADD CONSTRAINT "measurements_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "qms"."equipment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."capa_actions" ADD CONSTRAINT "capa_actions_capa_id_fkey" FOREIGN KEY ("capa_id") REFERENCES "qms"."capas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."document_versions" ADD CONSTRAINT "document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "qms"."controlled_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."document_signatures" ADD CONSTRAINT "document_signatures_version_id_fkey" FOREIGN KEY ("version_id") REFERENCES "qms"."document_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."maintenance_records" ADD CONSTRAINT "maintenance_records_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "qms"."equipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."calibration_records" ADD CONSTRAINT "calibration_records_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "qms"."equipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."msa_studies" ADD CONSTRAINT "msa_studies_equipment_id_fkey" FOREIGN KEY ("equipment_id") REFERENCES "qms"."equipment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "qms"."audit_findings" ADD CONSTRAINT "audit_findings_audit_id_fkey" FOREIGN KEY ("audit_id") REFERENCES "qms"."internal_audits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

