-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Dataset" AS ENUM ('CAD', 'IPE', 'DFP', 'ITR');

-- CreateEnum
CREATE TYPE "RunStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "FileStatus" AS ENUM ('DISCOVERED', 'DOWNLOADED', 'PROCESSED', 'FAILED');

-- CreateEnum
CREATE TYPE "DocumentKind" AS ENUM ('IPE', 'DFP', 'ITR');

-- CreateTable
CREATE TABLE "issuers" (
    "id" TEXT NOT NULL,
    "cvm_code" TEXT NOT NULL,
    "cnpj" TEXT,
    "legal_name" TEXT NOT NULL,
    "trade_name" TEXT,
    "status" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "issuers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_runs" (
    "id" TEXT NOT NULL,
    "dataset" "Dataset" NOT NULL,
    "status" "RunStatus" NOT NULL DEFAULT 'PENDING',
    "correlation_id" TEXT NOT NULL,
    "discovered" INTEGER NOT NULL DEFAULT 0,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_files" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "dataset" "Dataset" NOT NULL,
    "external_id" TEXT NOT NULL,
    "source_url" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "content_type" TEXT,
    "size_bytes" BIGINT NOT NULL,
    "object_key" TEXT,
    "status" "FileStatus" NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regulatory_documents" (
    "id" TEXT NOT NULL,
    "issuer_id" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "external_id" TEXT NOT NULL,
    "category" TEXT,
    "subject" TEXT,
    "source_url" TEXT NOT NULL,
    "published_at" TIMESTAMP(3) NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL,
    "current_version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "regulatory_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_versions" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "checksum" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_statements" (
    "id" TEXT NOT NULL,
    "issuer_id" TEXT NOT NULL,
    "kind" "DocumentKind" NOT NULL,
    "reference_date" DATE NOT NULL,
    "statement_type" TEXT NOT NULL,
    "account_code" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "amount" DECIMAL(24,4) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'BRL',
    "scale" INTEGER NOT NULL DEFAULT 1,
    "consolidated" BOOLEAN NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "checksum" TEXT NOT NULL,
    "source_url" TEXT NOT NULL,
    "fetched_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "financial_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_errors" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "external_id" TEXT,
    "message" TEXT NOT NULL,
    "context" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_errors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "correlation_id" TEXT NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "issuers_cvm_code_key" ON "issuers"("cvm_code");

-- CreateIndex
CREATE UNIQUE INDEX "issuers_cnpj_key" ON "issuers"("cnpj");

-- CreateIndex
CREATE INDEX "integration_runs_dataset_created_at_idx" ON "integration_runs"("dataset", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "provider_files_dataset_external_id_checksum_key" ON "provider_files"("dataset", "external_id", "checksum");

-- CreateIndex
CREATE INDEX "regulatory_documents_issuer_id_published_at_idx" ON "regulatory_documents"("issuer_id", "published_at");

-- CreateIndex
CREATE UNIQUE INDEX "regulatory_documents_kind_external_id_key" ON "regulatory_documents"("kind", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_document_id_version_key" ON "document_versions"("document_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "document_versions_document_id_checksum_key" ON "document_versions"("document_id", "checksum");

-- CreateIndex
CREATE INDEX "financial_statements_issuer_id_kind_reference_date_idx" ON "financial_statements"("issuer_id", "kind", "reference_date");

-- CreateIndex
CREATE UNIQUE INDEX "financial_statements_issuer_id_kind_reference_date_statemen_key" ON "financial_statements"("issuer_id", "kind", "reference_date", "statement_type", "account_code", "consolidated", "version");

-- CreateIndex
CREATE INDEX "provider_errors_run_id_created_at_idx" ON "provider_errors"("run_id", "created_at");

-- AddForeignKey
ALTER TABLE "provider_files" ADD CONSTRAINT "provider_files_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "integration_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regulatory_documents" ADD CONSTRAINT "regulatory_documents_issuer_id_fkey" FOREIGN KEY ("issuer_id") REFERENCES "issuers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_versions" ADD CONSTRAINT "document_versions_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "regulatory_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_statements" ADD CONSTRAINT "financial_statements_issuer_id_fkey" FOREIGN KEY ("issuer_id") REFERENCES "issuers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_errors" ADD CONSTRAINT "provider_errors_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "integration_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
