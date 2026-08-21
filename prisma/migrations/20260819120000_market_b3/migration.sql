ALTER TYPE "Dataset" ADD VALUE 'COTAHIST';

CREATE TABLE "assets" (
  "id" TEXT NOT NULL,
  "issuer_id" TEXT,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BRL',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "instruments" (
  "id" TEXT NOT NULL,
  "asset_id" TEXT NOT NULL,
  "ticker" TEXT NOT NULL,
  "isin" TEXT,
  "market" TEXT NOT NULL DEFAULT 'B3',
  "market_type" INTEGER NOT NULL,
  "specification" TEXT,
  "distribution_number" INTEGER NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "first_seen_at" DATE NOT NULL,
  "last_seen_at" DATE NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "instruments_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "instrument_prices" (
  "id" TEXT NOT NULL,
  "instrument_id" TEXT NOT NULL,
  "reference_date" DATE NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'BRL',
  "open" DECIMAL(24,4) NOT NULL,
  "high" DECIMAL(24,4) NOT NULL,
  "low" DECIMAL(24,4) NOT NULL,
  "average" DECIMAL(24,4) NOT NULL,
  "close" DECIMAL(24,4) NOT NULL,
  "best_bid" DECIMAL(24,4),
  "best_ask" DECIMAL(24,4),
  "trades" INTEGER NOT NULL,
  "quantity" BIGINT NOT NULL,
  "volume" DECIMAL(28,4) NOT NULL,
  "source_file_id" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "instrument_prices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "financial_entity_aliases" (
  "id" TEXT NOT NULL,
  "instrument_id" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  "normalized_alias" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "priority" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "financial_entity_aliases_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "assets_issuer_id_idx" ON "assets"("issuer_id");
CREATE INDEX "instruments_ticker_idx" ON "instruments"("ticker");
CREATE INDEX "instruments_isin_idx" ON "instruments"("isin");
CREATE UNIQUE INDEX "instruments_market_ticker_market_type_distribution_number_key" ON "instruments"("market", "ticker", "market_type", "distribution_number");
CREATE INDEX "instrument_prices_reference_date_idx" ON "instrument_prices"("reference_date");
CREATE UNIQUE INDEX "instrument_prices_instrument_id_reference_date_key" ON "instrument_prices"("instrument_id", "reference_date");
CREATE INDEX "financial_entity_aliases_normalized_alias_idx" ON "financial_entity_aliases"("normalized_alias");
CREATE UNIQUE INDEX "financial_entity_aliases_instrument_id_normalized_alias_key" ON "financial_entity_aliases"("instrument_id", "normalized_alias");

ALTER TABLE "assets" ADD CONSTRAINT "assets_issuer_id_fkey" FOREIGN KEY ("issuer_id") REFERENCES "issuers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "instruments" ADD CONSTRAINT "instruments_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "instrument_prices" ADD CONSTRAINT "instrument_prices_instrument_id_fkey" FOREIGN KEY ("instrument_id") REFERENCES "instruments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "instrument_prices" ADD CONSTRAINT "instrument_prices_source_file_id_fkey" FOREIGN KEY ("source_file_id") REFERENCES "provider_files"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_entity_aliases" ADD CONSTRAINT "financial_entity_aliases_instrument_id_fkey" FOREIGN KEY ("instrument_id") REFERENCES "instruments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
