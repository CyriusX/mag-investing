import { prisma } from '../../platform/database/prisma.js';

export const normalizeFinancialQuery = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().toUpperCase();
const dateOnly = (value: Date) => value.toISOString().slice(0, 10);
const source = { provider: 'B3', resource: 'COTAHIST', adjustedForCorporateActions: false, realtime: false } as const;
export const marketWarnings = ['COTAHIST prices are historical and not adjusted for inflation, dividends or other corporate actions.'] as const;

export async function resolveFinancialEntity(query: string, limit = 10) {
  const normalized = normalizeFinancialQuery(query);
  const instruments = await prisma.instrument.findMany({
    where: { OR: [
      { ticker: { equals: normalized, mode: 'insensitive' } },
      { isin: { equals: normalized, mode: 'insensitive' } },
      { aliases: { some: { normalizedAlias: { contains: normalized } } } },
      { asset: { name: { contains: query, mode: 'insensitive' } } },
    ] },
    include: { asset: true, aliases: { where: { normalizedAlias: { contains: normalized } }, orderBy: { priority: 'desc' }, take: 1 } },
    take: limit,
    orderBy: { ticker: 'asc' },
  });
  const matches = instruments.map((item) => ({
    entityType: 'instrument' as const, instrumentId: item.id, ticker: item.ticker, name: item.asset.name,
    isin: item.isin, matchType: item.ticker === normalized ? 'exact_ticker' as const : 'alias' as const,
    firstSeenAt: dateOnly(item.firstSeenAt), lastSeenAt: dateOnly(item.lastSeenAt),
  }));
  return { query, matches, ambiguous: matches.length > 1, warnings: [...marketWarnings] };
}

export async function getAsset(identifier: string) {
  const instrument = await prisma.instrument.findFirst({
    where: { OR: [{ id: identifier }, { ticker: { equals: identifier, mode: 'insensitive' } }] },
    include: { asset: true },
    orderBy: { lastSeenAt: 'desc' },
  });
  if (!instrument) return null;
  return {
    instrumentId: instrument.id, assetId: instrument.assetId, ticker: instrument.ticker, isin: instrument.isin,
    name: instrument.asset.name, type: instrument.asset.type, market: instrument.market, marketType: instrument.marketType,
    specification: instrument.specification, currency: instrument.asset.currency,
    coverage: { from: dateOnly(instrument.firstSeenAt), to: dateOnly(instrument.lastSeenAt) }, source, warnings: [...marketWarnings],
  };
}

export async function getAssetHistory(identifier: string, from: Date, to: Date, limit = 500) {
  const asset = await getAsset(identifier); if (!asset) return null;
  const prices = await prisma.instrumentPrice.findMany({
    where: { instrumentId: asset.instrumentId, referenceDate: { gte: from, lte: to } },
    orderBy: { referenceDate: 'asc' }, take: limit,
  });
  return {
    asset, requestedRange: { from: dateOnly(from), to: dateOnly(to) },
    effectiveRange: prices.length ? { from: dateOnly(prices[0]!.referenceDate), to: dateOnly(prices.at(-1)!.referenceDate) } : null,
    prices: prices.map((price) => ({ date: dateOnly(price.referenceDate), distributionNumber: price.distributionNumber || null, open: price.open.toString(), high: price.high.toString(), low: price.low.toString(), average: price.average.toString(), close: price.close.toString(), trades: price.trades, quantity: price.quantity.toString(), volume: price.volume.toString() })),
    truncated: prices.length === limit, source, warnings: prices.length ? [...marketWarnings] : [...marketWarnings, 'No trading observations were found in the requested range.'],
  };
}

export async function getAssetPerformance(identifier: string, from: Date, to: Date) {
  const history = await getAssetHistory(identifier, from, to, 10_000); if (!history) return null;
  if (!history.prices.length) return { asset: history.asset, requestedRange: history.requestedRange, effectiveRange: null, performance: null, source, warnings: history.warnings };
  const first = history.prices[0]!; const last = history.prices.at(-1)!;
  const initial = Number(first.close); const final = Number(last.close);
  const highs = history.prices.map((price) => Number(price.high)); const lows = history.prices.map((price) => Number(price.low));
  return {
    asset: history.asset, requestedRange: history.requestedRange, effectiveRange: history.effectiveRange,
    performance: { metric: 'unadjusted_close_price_return', initialClose: first.close, finalClose: last.close, variationPercent: initial === 0 ? null : Number(((((final / initial) - 1) * 100)).toFixed(8)), highestIntradayPrice: Math.max(...highs).toFixed(4), lowestIntradayPrice: Math.min(...lows).toFixed(4), observations: history.prices.length },
    source, warnings: history.warnings,
  };
}

export async function compareAssets(identifiers: string[], from: Date, to: Date) {
  const assets = await Promise.all(identifiers.map((identifier) => getAssetPerformance(identifier, from, to)));
  return { requestedRange: { from: dateOnly(from), to: dateOnly(to) }, assets, source, warnings: [...marketWarnings, 'Each instrument is calculated using its own first and last available trading observations.'] };
}

export function periodRange(period: '30d' | '90d' | '1y' | 'ytd', now = new Date()) {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(to);
  if (period === 'ytd') from.setUTCMonth(0, 1);
  else from.setUTCDate(from.getUTCDate() - (period === '30d' ? 30 : period === '90d' ? 90 : 365));
  return { from, to };
}
