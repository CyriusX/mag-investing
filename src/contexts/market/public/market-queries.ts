import { prisma } from '../../platform/database/prisma.js';

export const normalizeFinancialQuery = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().toUpperCase();
const dateOnly = (value: Date) => value.toISOString().slice(0, 10);
const source = { sourceUrl: 'https://bvmf.bmfbovespa.com.br/pt-br/cotacoes-historicas/FormSeriesHistoricas.asp', provider: 'B3', resource: 'COTAHIST', adjustedForCorporateActions: false, realtime: false } as const;
export const marketWarnings = ['COTAHIST prices are historical and not adjusted for inflation, dividends or other corporate actions.'] as const;

export async function resolveFinancialEntity(query: string, limit = 10) {
  const normalized = normalizeFinancialQuery(query);
  const published = { prices: { some: { sourceFile: { status: 'PROCESSED' as const } } } };
  const exact = await prisma.instrument.findMany({ where: { ...published, ticker: { equals: normalized, mode: 'insensitive' } }, include: { asset: true }, take: limit, orderBy: { marketType: 'asc' } });
  const instruments = exact.length ? exact : await prisma.instrument.findMany({
    where: { ...published, OR: [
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
  const candidates = await prisma.instrument.findMany({
    where: { prices: { some: { sourceFile: { status: 'PROCESSED' } } }, OR: [{ id: identifier }, { ticker: { equals: identifier, mode: 'insensitive' } }] },
    include: { asset: true },
    orderBy: { lastSeenAt: 'desc' }, take: 2,
  });
  if (candidates.length > 1) throw new Error('Ambiguous instrument; resolve_financial_entity and use instrumentId');
  const instrument = candidates[0];
  if (!instrument) return null;
  const [coverage, latest] = await Promise.all([
    prisma.instrumentPrice.aggregate({ where: { instrumentId: instrument.id, sourceFile: { status: 'PROCESSED' } }, _min: { referenceDate: true }, _max: { referenceDate: true } }),
    prisma.instrumentPrice.findFirst({ where: { instrumentId: instrument.id, sourceFile: { status: 'PROCESSED' } }, orderBy: { referenceDate: 'desc' }, include: { sourceFile: { select: { externalId: true, sourceUrl: true, fetchedAt: true } } } }),
  ]);
  if (!latest || !coverage._min.referenceDate || !coverage._max.referenceDate) return null;
  const remote = await prisma.remoteFileState.findUnique({ where: { dataset_externalId: { dataset: 'COTAHIST', externalId: latest.sourceFile.externalId } }, select: { lastCheckedAt: true, lastProcessedAt: true } });
  return {
    instrumentId: instrument.id, assetId: instrument.assetId, ticker: instrument.ticker, isin: instrument.isin,
    name: instrument.asset.name, type: instrument.asset.type, market: instrument.market, marketType: instrument.marketType,
    specification: instrument.specification, currency: instrument.asset.currency,
    coverage: { from: dateOnly(coverage._min.referenceDate), to: dateOnly(coverage._max.referenceDate) }, source: { ...source, sourceUrl: latest.sourceFile.sourceUrl }, freshness: { fetchedAt: latest.sourceFile.fetchedAt.toISOString(), lastCheckedAt: remote?.lastCheckedAt.toISOString() ?? null, lastProcessedAt: remote?.lastProcessedAt?.toISOString() ?? null }, warnings: [...marketWarnings],
  };
}

export async function getAssetHistory(identifier: string, from: Date, to: Date, limit = 500) {
  const asset = await getAsset(identifier); if (!asset) return null;
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from > to) throw new Error('Invalid date range');
  const rows = await prisma.instrumentPrice.findMany({
    where: { sourceFile: { status: 'PROCESSED' }, instrumentId: asset.instrumentId, referenceDate: { gte: from, lte: to } },
    orderBy: { referenceDate: 'asc' }, take: limit + 1,
    include: { sourceFile: { select: { sourceUrl: true, fetchedAt: true, checksum: true } } },
  });
  const prices = rows.slice(0, limit);
  return {
    asset, requestedRange: { from: dateOnly(from), to: dateOnly(to) },
    effectiveRange: prices.length ? { from: dateOnly(prices[0]!.referenceDate), to: dateOnly(prices.at(-1)!.referenceDate) } : null,
    prices: prices.map((price) => ({ date: dateOnly(price.referenceDate), distributionNumber: price.distributionNumber || null, open: price.open.toString(), high: price.high.toString(), low: price.low.toString(), average: price.average.toString(), close: price.close.toString(), trades: price.trades, quantity: price.quantity.toString(), volume: price.volume.toString(), sourceUrl: price.sourceFile.sourceUrl, fetchedAt: price.sourceFile.fetchedAt.toISOString(), checksum: price.sourceFile.checksum })),
    truncated: rows.length > limit, source: asset.source, warnings: prices.length ? [...marketWarnings, ...(asset.coverage.from > dateOnly(from) || asset.coverage.to < dateOnly(to) ? ['Available trading coverage does not span the entire requested range; use effectiveRange.'] : [])] : [...marketWarnings, 'No trading observations were found in the requested range.'],
  };
}

export async function getAssetPerformance(identifier: string, from: Date, to: Date) {
  const history = await getAssetHistory(identifier, from, to, 10_000); if (!history) return null;
  if (history.truncated) throw new Error('Performance exceeds supported coverage');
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
