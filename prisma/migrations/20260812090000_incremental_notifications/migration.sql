-- CreateEnum
CREATE TYPE "RegulatoryEventType" AS ENUM ('ISSUER_NEW', 'ISSUER_STATUS_CHANGED', 'DISCLOSURE_NEW', 'DISCLOSURE_REVISED', 'FINANCIAL_PERIOD_NEW', 'FINANCIAL_PERIOD_REVISED');

-- CreateTable
CREATE TABLE "remote_file_states" (
    "id" TEXT NOT NULL,
    "dataset" "Dataset" NOT NULL,
    "external_id" TEXT NOT NULL,
    "source_url" TEXT NOT NULL,
    "etag" TEXT,
    "last_modified" TEXT,
    "content_length" BIGINT,
    "last_checked_at" TIMESTAMP(3) NOT NULL,
    "last_changed_at" TIMESTAMP(3),
    "last_downloaded_at" TIMESTAMP(3),
    "last_processed_at" TIMESTAMP(3),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "remote_file_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regulatory_events" (
    "id" TEXT NOT NULL,
    "type" "RegulatoryEventType" NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "issuer_id" TEXT NOT NULL,
    "document_id" TEXT,
    "title" TEXT NOT NULL,
    "subject" TEXT,
    "category" TEXT,
    "source_url" TEXT NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL,
    "detected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "metadata" JSONB,
    CONSTRAINT "regulatory_events_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "remote_file_states_dataset_external_id_key" ON "remote_file_states"("dataset", "external_id");
CREATE UNIQUE INDEX "regulatory_events_dedupe_key_key" ON "regulatory_events"("dedupe_key");
CREATE INDEX "regulatory_events_issuer_id_detected_at_id_idx" ON "regulatory_events"("issuer_id", "detected_at", "id");
CREATE INDEX "regulatory_events_type_detected_at_idx" ON "regulatory_events"("type", "detected_at");
ALTER TABLE "regulatory_events" ADD CONSTRAINT "regulatory_events_issuer_id_fkey" FOREIGN KEY ("issuer_id") REFERENCES "issuers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
