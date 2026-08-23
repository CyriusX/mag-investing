BEGIN;

ALTER TABLE "instrument_prices"
  ADD COLUMN "distribution_number" INTEGER NOT NULL DEFAULT 0;

UPDATE "instrument_prices" AS price
SET "distribution_number" = instrument."distribution_number"
FROM "instruments" AS instrument
WHERE instrument."id" = price."instrument_id";

CREATE TEMPORARY TABLE "b3_duplicate_instrument_map" ON COMMIT DROP AS
SELECT instrument."id" AS "duplicate_id", canonical."canonical_id", instrument."asset_id" AS "duplicate_asset_id"
FROM "instruments" AS instrument
JOIN (
  SELECT "market", "ticker", "market_type", MIN("id") AS "canonical_id"
  FROM "instruments"
  GROUP BY "market", "ticker", "market_type"
) AS canonical
  ON canonical."market" = instrument."market"
 AND canonical."ticker" = instrument."ticker"
 AND canonical."market_type" = instrument."market_type"
WHERE instrument."id" <> canonical."canonical_id";

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "instrument_prices" AS price
    JOIN "b3_duplicate_instrument_map" AS mapping ON mapping."duplicate_id" = price."instrument_id"
    JOIN "instrument_prices" AS canonical_price
      ON canonical_price."instrument_id" = mapping."canonical_id"
     AND canonical_price."reference_date" = price."reference_date"
  ) THEN
    RAISE EXCEPTION 'Cannot unify B3 instruments: multiple distributions exist for the same ticker, market type and trading date';
  END IF;
END $$;

DELETE FROM "financial_entity_aliases" AS alias
USING (
  SELECT "id"
  FROM (
    SELECT candidate."id",
      ROW_NUMBER() OVER (
        PARTITION BY COALESCE(mapping."canonical_id", candidate."instrument_id"), candidate."normalized_alias"
        ORDER BY candidate."priority" DESC, candidate."id"
      ) AS position
    FROM "financial_entity_aliases" AS candidate
    LEFT JOIN "b3_duplicate_instrument_map" AS mapping ON mapping."duplicate_id" = candidate."instrument_id"
    WHERE mapping."canonical_id" IS NOT NULL
       OR EXISTS (
         SELECT 1 FROM "b3_duplicate_instrument_map" AS canonical_mapping
         WHERE canonical_mapping."canonical_id" = candidate."instrument_id"
       )
  ) AS ranked
  WHERE ranked.position > 1
) AS duplicate_alias
WHERE alias."id" = duplicate_alias."id";

UPDATE "financial_entity_aliases" AS alias
SET "instrument_id" = mapping."canonical_id"
FROM "b3_duplicate_instrument_map" AS mapping
WHERE alias."instrument_id" = mapping."duplicate_id";

UPDATE "instrument_prices" AS price
SET "instrument_id" = mapping."canonical_id"
FROM "b3_duplicate_instrument_map" AS mapping
WHERE price."instrument_id" = mapping."duplicate_id";

UPDATE "instruments" AS instrument
SET "first_seen_at" = coverage."first_seen_at", "last_seen_at" = coverage."last_seen_at", "updated_at" = CURRENT_TIMESTAMP
FROM (
  SELECT canonical."canonical_id", MIN(member."first_seen_at") AS "first_seen_at", MAX(member."last_seen_at") AS "last_seen_at"
  FROM (
    SELECT "id" AS "member_id", "id" AS "canonical_id" FROM "instruments"
    UNION ALL
    SELECT "duplicate_id", "canonical_id" FROM "b3_duplicate_instrument_map"
  ) AS canonical
  JOIN "instruments" AS member ON member."id" = canonical."member_id"
  GROUP BY canonical."canonical_id"
) AS coverage
WHERE instrument."id" = coverage."canonical_id";

DELETE FROM "instruments" AS instrument
USING "b3_duplicate_instrument_map" AS mapping
WHERE instrument."id" = mapping."duplicate_id";

DELETE FROM "assets" AS asset
USING "b3_duplicate_instrument_map" AS mapping
WHERE asset."id" = mapping."duplicate_asset_id"
  AND NOT EXISTS (SELECT 1 FROM "instruments" WHERE "asset_id" = asset."id");

DROP INDEX "instruments_market_ticker_market_type_distribution_number_key";
ALTER TABLE "instruments" DROP COLUMN "distribution_number";

CREATE UNIQUE INDEX "instruments_market_ticker_market_type_key" ON "instruments"("market", "ticker", "market_type");
COMMIT;
