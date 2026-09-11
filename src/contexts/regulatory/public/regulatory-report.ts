import { Prisma } from '@prisma/client';
import { prisma } from '../../platform/database/prisma.js';

const metricAccounts = {
  revenue: '3.01',
  netIncome: '3.11',
  totalAssets: '1',
  equity: '2.03',
  cash: '1.01.01',
} as const;

export async function resolveIssuer(query: string, limit = 10) {
  const aliases: Record<string, string> = { ABEV3: 'AMBEV', PETR3: 'PETROBRAS', PETR4: 'PETROBRAS', VALE3: 'VALE' };
  const normalized = aliases[query.trim().toUpperCase()] ?? query.trim();
  const numeric = /^[\d./\s-]+$/.test(normalized) ? normalized.replace(/\D/g, '') : '';
  const issuers = await prisma.issuer.findMany({
    where: { OR: [
      { legalName: { contains: normalized, mode: 'insensitive' } },
      { tradeName: { contains: normalized, mode: 'insensitive' } },
      ...(numeric ? [{ cnpj: { contains: numeric } }, { cvmCode: { equals: numeric.replace(/^0+/, '') || '0' } }] : []),
    ] },
    take: Math.min(limit, 20),
    orderBy: { legalName: 'asc' },
  });
  const lowered = normalized.toLocaleLowerCase('pt-BR');
  return issuers.map((issuer) => ({
    id: issuer.id,
    legalName: issuer.legalName,
    tradeName: issuer.tradeName,
    cnpj: issuer.cnpj,
    cvmCode: issuer.cvmCode,
    status: issuer.status,
    confidence: issuer.tradeName?.toLocaleLowerCase('pt-BR') === lowered || issuer.legalName.toLocaleLowerCase('pt-BR') === lowered ? 'exact' : 'partial',
  }));
}

export async function getRegulatoryReport(issuerId: string) {
  const issuer = await prisma.issuer.findUnique({ where: { id: issuerId } });
  if (!issuer) return null;
  const [documents, statements, runs, financialCoverage, documentCoverage] = await Promise.all([
    prisma.regulatoryDocument.findMany({ where: { issuerId }, take: 20, orderBy: { publishedAt: 'desc' }, select: { id: true, category: true, subject: true, sourceUrl: true, publishedAt: true, fetchedAt: true, currentVersion: true } }),
    prisma.financialStatement.findMany({ where: { issuerId, consolidated: true, accountCode: { in: Object.values(metricAccounts) } }, orderBy: [{ referenceDate: 'desc' }, { version: 'desc' }] }),
    prisma.integrationRun.findMany({ where: { dataset: { in: ['CAD', 'IPE', 'DFP', 'ITR'] } }, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.financialStatement.aggregate({ where: { issuerId }, _min: { referenceDate: true }, _max: { referenceDate: true, fetchedAt: true } }),
    prisma.regulatoryDocument.aggregate({ where: { issuerId }, _min: { publishedAt: true }, _max: { publishedAt: true, fetchedAt: true } }),
  ]);

  const uniqueFacts = new Map<string, (typeof statements)[number]>();
  for (const fact of statements) {
    const key = `${fact.kind}:${fact.referenceDate.toISOString()}:${fact.accountCode}`;
    if (!uniqueFacts.has(key)) uniqueFacts.set(key, fact);
  }
  const periods = new Map<string, Record<string, unknown>>();
  for (const fact of uniqueFacts.values()) {
    const key = `${fact.kind}:${fact.referenceDate.toISOString()}`;
    const period = periods.get(key) ?? { kind: fact.kind, referenceDate: fact.referenceDate.toISOString(), version: fact.version, consolidated: true, metrics: {} };
    const metric = Object.entries(metricAccounts).find(([, account]) => account === fact.accountCode)?.[0];
    if (metric) {
      (period.metrics as Record<string, unknown>)[metric] = {
        value: new Prisma.Decimal(fact.amount).mul(fact.scale).toFixed(),
        reportedAmount: fact.amount.toFixed(),
        scale: fact.scale,
        currency: fact.currency,
        accountCode: fact.accountCode,
        accountName: fact.accountName,
        sourceUrl: fact.sourceUrl,
      };
    }
    periods.set(key, period);
  }
  const series = [...periods.values()].slice(0, 12);
  const latestRuns = new Map<string, (typeof runs)[number]>();
  for (const run of runs) if (!latestRuns.has(run.dataset)) latestRuns.set(run.dataset, run);
  const freshness = [...latestRuns.values()].map((run) => ({ dataset: run.dataset, status: run.status, completedAt: run.completedAt?.toISOString() ?? null, rejected: run.rejected }));
  const warnings: string[] = [];
  if (runs.some((run) => run.status === 'PROCESSING')) warnings.push('A CVM historical backfill is still processing; coverage may increase.');
  if (!documents.length) warnings.push('No recent IPE disclosures are available for this issuer.');
  if (!series.length) warnings.push('No normalized DFP/ITR metrics are available for this issuer.');

  return {
    issuer: { id: issuer.id, legalName: issuer.legalName, tradeName: issuer.tradeName, cnpj: issuer.cnpj, cvmCode: issuer.cvmCode, status: issuer.status },
    coverage: {
      financialFrom: financialCoverage._min.referenceDate?.toISOString() ?? null,
      financialThrough: financialCoverage._max.referenceDate?.toISOString() ?? null,
      disclosuresFrom: documentCoverage._min.publishedAt?.toISOString() ?? null,
      disclosuresThrough: documentCoverage._max.publishedAt?.toISOString() ?? null,
    },
    freshness,
    recentDisclosures: documents.map((document) => ({ ...document, publishedAt: document.publishedAt.toISOString(), fetchedAt: document.fetchedAt.toISOString() })),
    financialSeries: series,
    warnings,
    interpretationRules: {
      factsAreDeterministic: true,
      valueDefinition: 'value = reportedAmount × scale',
      disclosuresAreOfficialNotEditorialNews: true,
      citationInstruction: 'Cite sourceUrl for every material factual claim.',
    },
  };
}
