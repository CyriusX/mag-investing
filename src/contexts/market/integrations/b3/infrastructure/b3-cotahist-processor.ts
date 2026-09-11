import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Transform } from 'node:stream';
import { Prisma } from '@prisma/client';
import unzipper from 'unzipper';
import { prisma } from '../../../../platform/database/prisma.js';
import { env } from '../../../../../shared/config/env.js';
import type { CotahistFile } from '../domain/cotahist-files.js';
import { parseCotahistLine, type CotahistQuote } from './cotahist-parser.js';

export type CotahistProcessingResult = { read: number; normalized: number; rejected: number };
const BATCH_SIZE = 1_000;
const LOOKUP_CHUNK_SIZE = 400;
const normalizeAlias = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().toUpperCase();
const instrumentKey = (quote: Pick<CotahistQuote, 'ticker' | 'marketType'>) => `${quote.ticker}:${quote.marketType}`;
const chunks = <T>(items: readonly T[], size: number) => { const result: T[][] = []; for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size)); return result; };

export class B3CotahistProcessor {
  async process(file: CotahistFile, artifactPath: string, providerFileId: string): Promise<CotahistProcessingResult> {
    const directory = await unzipper.Open.file(artifactPath);
    if (directory.files.length > 5) throw new Error('COTAHIST ZIP contains an unexpected number of entries');
    const entries = directory.files.filter((entry) => entry.type === 'File' && entry.path.toUpperCase().endsWith('.TXT'));
    if (entries.length !== 1) throw new Error(`COTAHIST ZIP must contain exactly one TXT file; received ${entries.length}`);
    if (entries[0]!.uncompressedSize > env.B3_MAX_UNCOMPRESSED_BYTES) throw new Error(`COTAHIST expands beyond ${env.B3_MAX_UNCOMPRESSED_BYTES} bytes`);
    const entry = entries[0]!;
    if (entry.path.includes('..') || entry.path.startsWith('/') || entry.path.includes('\\')) throw new Error('Invalid COTAHIST entry path');
    const readLines = async function* () {
      let bytes = 0;
      const decoder = new TextDecoder('windows-1252');
      const guard = new Transform({ transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes > env.B3_MAX_UNCOMPRESSED_BYTES) return callback(new Error('COTAHIST uncompressed limit exceeded'));
        callback(null, decoder.decode(chunk, { stream: true }));
      } });
      const stream = entry.stream();
      stream.on('error', error => guard.destroy(error));
      const lines = createInterface({ input: stream.pipe(guard), crlfDelay: Infinity });
      try { for await (const line of lines) yield line; }
      finally { lines.close(); stream.destroy(); guard.destroy(); }
    };
    let header = false; let trailer = false;
    for await (const line of readLines()) {
      const type = line.slice(0, 2);
      const quote = parseCotahistLine(line);
      if (trailer) throw new Error('COTAHIST record after trailer');
      if (!header) { if (type !== '00') throw new Error('COTAHIST missing header'); header = true; continue; }
      if (type === '00') throw new Error('Duplicate COTAHIST header');
      if (type === '99') { trailer = true; continue; }
      if (quote && (quote.referenceDate.getUTCFullYear() !== file.year || quote.quotationFactor < 1)) throw new Error('COTAHIST year or quotation factor invalid');
    }
    if (!header || !trailer) throw new Error('COTAHIST missing header/trailer');
    const instrumentIds = new Map<string, string>();
    let read = 0; let normalized = 0; const rejected = 0; let quotes: CotahistQuote[] = [];
    for await (const line of readLines()) {
      const quote = parseCotahistLine(line);
      if (!quote) continue;
      read++; quotes.push(quote);
      if (quotes.length === BATCH_SIZE) { normalized += await this.persistBatch(quotes, providerFileId, instrumentIds); quotes = []; }
    }
    if (quotes.length) normalized += await this.persistBatch(quotes, providerFileId, instrumentIds);
    if (read === 0 || normalized === 0) throw new Error(`COTAHIST ${file.year} contained no valid quote records`);
    await prisma.$executeRawUnsafe('UPDATE "instruments" AS instrument SET "first_seen_at" = LEAST(instrument."first_seen_at", coverage.first_seen_at), "last_seen_at" = GREATEST(instrument."last_seen_at", coverage.last_seen_at), "updated_at" = CURRENT_TIMESTAMP FROM (SELECT "instrument_id", MIN("reference_date") AS first_seen_at, MAX("reference_date") AS last_seen_at FROM "instrument_prices" WHERE "source_file_id" = $1 GROUP BY "instrument_id") AS coverage WHERE instrument."id" = coverage."instrument_id"', providerFileId);
    return { read, normalized, rejected };
  }

  private async persistBatch(quotes: readonly CotahistQuote[], providerFileId: string, instrumentIds: Map<string, string>): Promise<number> {
    const uniqueUnknown = new Map<string, CotahistQuote>();
    for (const quote of quotes) { const key = instrumentKey(quote); if (!instrumentIds.has(key)) uniqueUnknown.set(key, quote); }
    const unknown = [...uniqueUnknown.values()];
    for (const group of chunks(unknown, LOOKUP_CHUNK_SIZE)) {
      const existing = await prisma.instrument.findMany({ where: { OR: group.map((quote) => ({ market: 'B3', ticker: quote.ticker, marketType: quote.marketType })) }, select: { id: true, ticker: true, marketType: true } });
      for (const instrument of existing) instrumentIds.set(instrumentKey(instrument), instrument.id);
    }
    const assets: Prisma.AssetCreateManyInput[] = []; const instruments: Prisma.InstrumentCreateManyInput[] = []; const aliases: Prisma.FinancialEntityAliasCreateManyInput[] = [];
    for (const [key, quote] of uniqueUnknown) {
      if (instrumentIds.has(key)) continue;
      const assetId = randomUUID(); const instrumentId = randomUUID(); const name = [quote.shortName, quote.specification].filter(Boolean).join(' ');
      assets.push({ id: assetId, name, type: 'LISTED_INSTRUMENT', currency: quote.currency === 'R$' ? 'BRL' : quote.currency });
      instruments.push({ id: instrumentId, assetId, ticker: quote.ticker, isin: quote.isin, market: 'B3', marketType: quote.marketType, specification: quote.specification || null, firstSeenAt: quote.referenceDate, lastSeenAt: quote.referenceDate });
      const aliasValues = [quote.ticker, quote.shortName, name].filter(Boolean); const uniqueAliases = new Map(aliasValues.map((alias) => [normalizeAlias(alias), alias]));
      for (const [normalizedAlias, alias] of uniqueAliases) aliases.push({ instrumentId, alias, normalizedAlias, source: 'B3_COTAHIST', priority: normalizedAlias === quote.ticker ? 100 : 50 });
      instrumentIds.set(key, instrumentId);
    }
    if (assets.length) await prisma.$transaction([prisma.asset.createMany({ data: assets }), prisma.instrument.createMany({ data: instruments }), prisma.financialEntityAlias.createMany({ data: aliases, skipDuplicates: true })]);
    const unitPrice = (value: string | null, factor: number) => value === null ? null : new Prisma.Decimal(value).div(factor).toFixed(4);
    const prices: Prisma.InstrumentPriceCreateManyInput[] = quotes.map((quote) => ({ instrumentId: instrumentIds.get(instrumentKey(quote))!, referenceDate: quote.referenceDate, distributionNumber: quote.distributionNumber ?? 0, currency: quote.currency === 'R$' ? 'BRL' : quote.currency, open: unitPrice(quote.open, quote.quotationFactor)!, high: unitPrice(quote.high, quote.quotationFactor)!, low: unitPrice(quote.low, quote.quotationFactor)!, average: unitPrice(quote.average, quote.quotationFactor)!, close: unitPrice(quote.close, quote.quotationFactor)!, bestBid: unitPrice(quote.bestBid, quote.quotationFactor), bestAsk: unitPrice(quote.bestAsk, quote.quotationFactor), trades: quote.trades, quantity: quote.quantity, volume: quote.volume, sourceFileId: providerFileId }));
    const unique = new Map<string, Prisma.InstrumentPriceCreateManyInput>();
    for (const price of prices) {
      const key = `${price.instrumentId}:${new Date(price.referenceDate).toISOString()}`;
      const prior = unique.get(key);
      if (!prior || Number(price.distributionNumber) >= Number(prior.distributionNumber)) unique.set(key, price);
    }
    const records = [...unique.values()].map(p => ({ ...p, id: randomUUID(), quantity: p.quantity.toString() }));
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO instrument_prices (id, instrument_id, reference_date, distribution_number, currency, open, high, low, average, close, best_bid, best_ask, trades, quantity, volume, source_file_id)
      SELECT id, "instrumentId", "referenceDate", "distributionNumber", currency, open, high, low, average, close, "bestBid", "bestAsk", trades, quantity, volume, "sourceFileId"
      FROM jsonb_to_recordset(${JSON.stringify(records)}::jsonb) AS p(id text, "instrumentId" text, "referenceDate" date, "distributionNumber" int, currency text, open numeric, high numeric, low numeric, average numeric, close numeric, "bestBid" numeric, "bestAsk" numeric, trades int, quantity bigint, volume numeric, "sourceFileId" text)
      ON CONFLICT (instrument_id, reference_date) DO UPDATE SET distribution_number = EXCLUDED.distribution_number, currency = EXCLUDED.currency, open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, average = EXCLUDED.average, close = EXCLUDED.close, best_bid = EXCLUDED.best_bid, best_ask = EXCLUDED.best_ask, trades = EXCLUDED.trades, quantity = EXCLUDED.quantity, volume = EXCLUDED.volume, source_file_id = EXCLUDED.source_file_id
      WHERE EXCLUDED.distribution_number >= instrument_prices.distribution_number
    `);
    return prices.length;
  }
}
