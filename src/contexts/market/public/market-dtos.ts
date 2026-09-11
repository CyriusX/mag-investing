import { z } from 'zod';
export const marketDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Invalid calendar date');
const decimal = z.string().regex(/^-?\d+(\.\d+)?$/);
const range = z.object({ from: marketDateSchema, to: marketDateSchema });
const source = z.object({ provider: z.literal('B3'), resource: z.literal('COTAHIST'), sourceUrl: z.string().url(), realtime: z.literal(false), adjustedForCorporateActions: z.literal(false) });
const warnings = z.array(z.string());
export const marketAssetSchema = z.object({ instrumentId: z.string(), assetId: z.string(), ticker: z.string(), isin: z.string().nullable(), name: z.string(), type: z.string(), market: z.string(), marketType: z.number().int(), specification: z.string().nullable(), currency: z.string(), coverage: range, freshness: z.object({ fetchedAt: z.string().datetime(), lastCheckedAt: z.string().datetime().nullable(), lastProcessedAt: z.string().datetime().nullable() }), source, warnings });
export const marketResolveSchema = z.object({ query: z.string(), matches: z.array(z.object({ entityType: z.literal('instrument'), instrumentId: z.string(), ticker: z.string(), name: z.string(), isin: z.string().nullable(), matchType: z.enum(['exact_ticker', 'alias']), firstSeenAt: marketDateSchema, lastSeenAt: marketDateSchema })), ambiguous: z.boolean(), warnings });
export const marketHistorySchema = z.object({ asset: marketAssetSchema, requestedRange: range, effectiveRange: range.nullable(), prices: z.array(z.object({ date: marketDateSchema, distributionNumber: z.number().nullable(), open: decimal, high: decimal, low: decimal, average: decimal, close: decimal, trades: z.number().int(), quantity: decimal, volume: decimal, sourceUrl: z.string().url(), fetchedAt: z.string().datetime(), checksum: z.string() })), truncated: z.boolean(), source, warnings });
export const marketPerformanceSchema = z.object({ asset: marketAssetSchema, requestedRange: range, effectiveRange: range.nullable(), performance: z.object({ metric: z.literal('unadjusted_close_price_return'), initialClose: decimal, finalClose: decimal, variationPercent: z.number().nullable(), highestIntradayPrice: decimal, lowestIntradayPrice: decimal, observations: z.number().int() }).nullable(), source, warnings });
export const marketComparisonSchema = z.object({ requestedRange: range, assets: z.array(marketPerformanceSchema.nullable()), source, warnings });
