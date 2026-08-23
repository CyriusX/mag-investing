import { randomUUID } from 'node:crypto';
import express from 'express';
import pinoHttp from 'pino-http';
import { buildCvmBackfillPlan, cvmDatasets } from '../../contexts/regulatory/integrations/cvm/domain/datasets.js';
import { prisma } from '../../contexts/platform/database/prisma.js';
import { B3_COTAHIST_JOB, CVM_FILE_JOB, CVM_SYNC_JOB, b3Queue, cvmJobOptions, cvmQueue, redis } from '../../contexts/platform/jobs/queues.js';
import client from 'prom-client';
import { logger } from '../../shared/kernel/logger.js';
import { requireAdmin } from './auth.js';
import { InvalidQueryError, parseDate, parseLimit } from './query.js';
import { env } from '../../shared/config/env.js';
import { handleMcp, requireMcpToken } from '../mcp/server.js';
import { getRegulatoryReport, resolveIssuer } from '../../contexts/regulatory/public/regulatory-report.js';
import { getNotifications } from '../../contexts/regulatory/public/regulatory-notifications.js';
import { regulatoryEventTypes } from '../../contexts/regulatory/public/regulatory-notification-dtos.js';

export const app = express();
app.use(express.json({ limit: '1mb' }), pinoHttp({ logger }));
const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry, prefix: 'mag_' });
const mcpRequests = new client.Counter({ name: 'mag_mcp_requests_total', help: 'MCP HTTP requests', labelNames: ['status'], registers: [registry] });
const cvmLastChecked = new client.Gauge({ name: 'mag_cvm_remote_file_last_checked_timestamp_seconds', help: 'Unix timestamp of the last remote CVM check', labelNames: ['dataset', 'external_id'], registers: [registry] });
const cvmConsecutiveFailures = new client.Gauge({ name: 'mag_cvm_remote_file_consecutive_failures', help: 'Consecutive failures while checking a remote CVM file', labelNames: ['dataset', 'external_id'], registers: [registry] });
const regulatoryEventLastDetected = new client.Gauge({ name: 'mag_regulatory_event_last_detected_timestamp_seconds', help: 'Unix timestamp of the latest detected regulatory event', labelNames: ['type'], registers: [registry] });
async function refreshDomainMetrics() {
  const [files, events] = await Promise.all([
    prisma.remoteFileState.findMany({ where: { dataset: { in: [...cvmDatasets] } }, select: { dataset: true, externalId: true, lastCheckedAt: true, consecutiveFailures: true } }),
    prisma.regulatoryEvent.groupBy({ by: ['type'], _max: { detectedAt: true } }),
  ]);
  cvmLastChecked.reset();
  cvmConsecutiveFailures.reset();
  regulatoryEventLastDetected.reset();
  for (const file of files) {
    const labels = { dataset: file.dataset, external_id: file.externalId };
    cvmLastChecked.set(labels, file.lastCheckedAt.getTime() / 1_000);
    cvmConsecutiveFailures.set(labels, file.consecutiveFailures);
  }
  for (const event of events) if (event._max.detectedAt) regulatoryEventLastDetected.set({ type: event.type }, event._max.detectedAt.getTime() / 1_000);
}
const rateBuckets = new Map<string, { minute: number; count: number }>();
const mcpRateLimit: express.RequestHandler = (req, res, next) => {
  const key = req.ip || 'unknown';
  const minute = Math.floor(Date.now() / 60_000);
  if (rateBuckets.size > 10_000) for (const [ip, value] of rateBuckets) if (value.minute < minute) rateBuckets.delete(ip);
  const bucket = rateBuckets.get(key);
  if (!bucket || bucket.minute !== minute) rateBuckets.set(key, { minute, count: 1 });
  else if (++bucket.count > env.MCP_RATE_LIMIT_PER_MINUTE) { mcpRequests.inc({ status: 'limited' }); res.status(429).json({ error: 'rate_limit_exceeded' }); return; }
  next();
};
app.disable('x-powered-by');
app.get('/health/live', (_req, res) => res.json({ status: 'ok' }));
app.get('/health/ready', async (_req, res) => {
  try { await Promise.all([prisma.$queryRaw`SELECT 1`, redis.ping()]); res.json({ status: 'ready' }); }
  catch { res.status(503).json({ status: 'not_ready' }); }
});
app.get('/health', (_req, res) => res.json({ status: 'ok' }));
app.get('/metrics', async (_req, res) => {
  try { await refreshDomainMetrics(); } catch (error) { logger.warn({ error }, 'Failed to refresh domain metrics'); }
  res.type(registry.contentType).send(await registry.metrics());
});
app.all('/mcp', mcpRateLimit, requireMcpToken, (req, res, next) => { mcpRequests.inc({ status: 'accepted' }); void handleMcp(req, res, next); });

app.post('/internal/integrations/b3/cotahist/backfill', requireAdmin, async (req, res) => {
  const currentYear = new Date().getUTCFullYear();
  const fromYear = Number(req.body?.fromYear ?? currentYear);
  const toYear = Number(req.body?.toYear ?? currentYear);
  if (!Number.isInteger(fromYear) || !Number.isInteger(toYear) || fromYear < 1986 || toYear > currentYear || fromYear > toYear) {
    res.status(400).json({ error: 'fromYear/toYear must define a valid range between 1986 and the current year' }); return;
  }
  const correlationId = randomUUID(); const force = req.body?.force === true;
  const years = Array.from({ length: toYear - fromYear + 1 }, (_, index) => fromYear + index);
  const jobs = await b3Queue.addBulk(years.map((year, index) => ({ name: B3_COTAHIST_JOB, data: { year, correlationId, force }, opts: { ...cvmJobOptions, jobId: `b3-cotahist-${year}-${correlationId}`, priority: index + 1 } })));
  await prisma.auditLog.create({ data: { actor: 'admin-api-key', action: 'b3.cotahist.backfill.requested', entityType: 'bullmq_batch', entityId: correlationId, correlationId, metadata: { fromYear, toYear, force } } });
  res.status(202).json({ correlationId, force, jobs: jobs.map((job, index) => ({ jobId: job.id, year: years[index] })) });
});

app.get('/internal/integrations/b3/jobs/:id', requireAdmin, async (req, res) => {
  const job = await b3Queue.getJob(String(req.params.id));
  if (!job) { res.status(404).json({ error: 'job_not_found' }); return; }
  res.json({ id: job.id, name: job.name, data: job.data, state: await job.getState(), attemptsMade: job.attemptsMade, failedReason: job.failedReason || null, timestamp: job.timestamp, finishedOn: job.finishedOn });
});

app.get('/internal/integrations/b3/files', requireAdmin, async (_req, res) => {
  const files = await prisma.remoteFileState.findMany({ where: { dataset: 'COTAHIST' }, orderBy: { externalId: 'asc' } });
  res.json(files.map((file) => ({ ...file, contentLength: file.contentLength?.toString() ?? null })));
});
app.post('/internal/integrations/cvm/sync', requireAdmin, async (req, res) => {
  const requested = req.body?.datasets;
  if (requested !== undefined && (!Array.isArray(requested) || requested.some((item) => !cvmDatasets.includes(item)))) {
    res.status(400).json({ error: 'datasets must contain only supported values', allowed: cvmDatasets }); return;
  }
  const parsed = requested === undefined ? [...cvmDatasets] : cvmDatasets.filter((item) => requested.includes(item));
  if (!parsed.length) { res.status(400).json({ error: 'At least one dataset is required', allowed: cvmDatasets }); return; }
  const correlationId = randomUUID();
  const force = req.body?.force === true;
  const job = await cvmQueue.add(CVM_SYNC_JOB, { datasets: parsed, correlationId, force }, { ...cvmJobOptions, jobId: `sync-${correlationId}` });
  await prisma.auditLog.create({ data: { actor: 'admin-api-key', action: 'cvm.sync.requested', entityType: 'bullmq_job', entityId: job.id, correlationId, metadata: { datasets: parsed } } });
  res.status(202).json({ jobId: job.id, correlationId, datasets: parsed, force });
});

app.post('/internal/integrations/cvm/backfill', requireAdmin, async (req, res) => {
  const currentYear = new Date().getUTCFullYear();
  const throughYear = req.body?.throughYear === undefined ? currentYear : Number(req.body.throughYear);
  if (!Number.isInteger(throughYear) || throughYear < 2010 || throughYear > currentYear) {
    res.status(400).json({ error: 'throughYear must be an integer between 2010 and the current year' }); return;
  }
  const correlationId = randomUUID();
  const force = req.body?.force === true;
  const plan = buildCvmBackfillPlan(throughYear, env.CVM_IPE_SYNC_YEARS, env.CVM_FINANCIAL_SYNC_YEARS);
  const jobs = await cvmQueue.addBulk(plan.map((target, index) => ({
    name: CVM_FILE_JOB,
    data: { ...target, correlationId, force },
    opts: {
      jobId: `cvm-${target.dataset.toLowerCase()}-${target.year}-${correlationId}`,
      ...cvmJobOptions,
      priority: index + 1,
    },
  })));
  await prisma.auditLog.create({
    data: { actor: 'admin-api-key', action: 'cvm.backfill.requested', entityType: 'bullmq_batch', entityId: correlationId, correlationId, metadata: { plan, force } },
  });
  res.status(202).json({ correlationId, force, jobs: jobs.map((job, index) => ({ jobId: job.id, ...plan[index] })) });
});

app.get('/internal/integrations/cvm/jobs/:id', requireAdmin, async (req, res) => {
  const job = await cvmQueue.getJob(String(req.params.id));
  if (!job) { res.status(404).json({ error: 'job_not_found' }); return; }
  res.json({ id: job.id, name: job.name, data: job.data, state: await job.getState(), attemptsMade: job.attemptsMade, failedReason: job.failedReason || null, timestamp: job.timestamp, finishedOn: job.finishedOn });
});

app.get('/internal/integrations/cvm/runs', requireAdmin, async (req, res) => {
  const take = parseLimit(req.query.limit, 50, 100);
  res.json(await prisma.integrationRun.findMany({ take, orderBy: { createdAt: 'desc' } }));
});
app.get('/internal/integrations/cvm/errors', requireAdmin, async (req, res) => {
  const take = parseLimit(req.query.limit, 50, 100);
  res.json(await prisma.providerError.findMany({ take, orderBy: { createdAt: 'desc' } }));
});
app.get('/internal/integrations/cvm/files', requireAdmin, async (_req, res) => {
  const files = await prisma.remoteFileState.findMany({ where: { dataset: { in: [...cvmDatasets] } }, orderBy: [{ dataset: 'asc' }, { externalId: 'asc' }] });
  res.json(files.map((file) => ({ ...file, contentLength: file.contentLength?.toString() ?? null })));
});
app.get('/v1/regulatory/notifications', async (req, res) => {
  const issuerIds = typeof req.query.issuerIds === 'string' ? req.query.issuerIds.split(',').filter(Boolean) : undefined;
  const requestedTypes = typeof req.query.types === 'string' ? req.query.types.split(',') : undefined;
  const types = requestedTypes?.filter((value): value is (typeof regulatoryEventTypes)[number] => regulatoryEventTypes.includes(value as (typeof regulatoryEventTypes)[number]));
  if (requestedTypes && types?.length !== requestedTypes.length) { res.status(400).json({ error: 'invalid notification type', allowed: regulatoryEventTypes }); return; }
  const sinceRaw = typeof req.query.since === 'string' ? req.query.since : undefined;
  const since = sinceRaw ? new Date(sinceRaw) : undefined;
  if (since && Number.isNaN(since.getTime())) { res.status(400).json({ error: 'since must be an ISO date-time' }); return; }
  let data;
  try { data = await getNotifications({ issuerIds, types, since, cursor: typeof req.query.cursor === 'string' ? req.query.cursor : undefined, limit: parseLimit(req.query.limit, 50, 100) }); }
  catch (error) { if (error instanceof Error && error.message === 'Invalid notification cursor') { res.status(400).json({ error: 'invalid cursor' }); return; } throw error; }
  res.json({ data });
});
app.get('/v1/regulatory/issuers/:id/documents', async (req, res) => {
  const take = parseLimit(req.query.limit, 50, 100);
  const data = await prisma.regulatoryDocument.findMany({ where: { issuerId: req.params.id }, take, orderBy: { publishedAt: 'desc' }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
  res.json({ data });
});
app.get('/v1/regulatory/issuers', async (req, res) => {
  const take = parseLimit(req.query.limit, 50, 100);
  const query = String(req.query.q ?? '').trim();
  const numericQuery = query.replace(/\D/g, '');
  const data = await prisma.issuer.findMany({
    where: query ? { OR: [
      { legalName: { contains: query, mode: 'insensitive' } },
      { tradeName: { contains: query, mode: 'insensitive' } },
      ...(numericQuery ? [
        { cnpj: { contains: numericQuery } },
        { cvmCode: { equals: numericQuery.replace(/^0+/, '') || '0' } },
      ] : []),
    ] } : undefined,
    take,
    orderBy: { legalName: 'asc' },
  });
  res.json({ data });
});
app.get('/v1/regulatory/issuers/resolve', async (req, res) => {
  const query = String(req.query.q ?? '').trim();
  if (query.length < 2) { res.status(400).json({ error: 'q must contain at least 2 characters' }); return; }
  res.json({ data: await resolveIssuer(query, parseLimit(req.query.limit, 10, 20)) });
});
app.get('/v1/regulatory/issuers/:id/report', async (req, res) => {
  const data = await getRegulatoryReport(String(req.params.id));
  if (!data) { res.status(404).json({ error: 'issuer_not_found' }); return; }
  res.json({ data });
});
app.get('/v1/regulatory/documents/latest', async (req, res) => {
  const take = Math.min(Number(req.query.limit ?? 50), 100);
  const data = await prisma.regulatoryDocument.findMany({ take, orderBy: { publishedAt: 'desc' }, include: { issuer: true } });
  res.json({ data });
});
app.get('/v1/regulatory/documents/:id', async (req, res) => {
  const data = await prisma.regulatoryDocument.findUnique({ where: { id: req.params.id }, include: { issuer: true, versions: { orderBy: { version: 'desc' } } } });
  if (!data) { res.status(404).json({ error: 'document_not_found' }); return; }
  res.json({ data });
});
app.get('/v1/regulatory/issuers/:id/financial-statements', async (req, res) => {
  const kind = req.query.kind === 'DFP' || req.query.kind === 'ITR' ? req.query.kind : undefined;
  const from = parseDate(req.query.from, 'from');
  const to = parseDate(req.query.to, 'to');
  if (from && to && from > to) throw new InvalidQueryError('from must not be after to');
  const data = await prisma.financialStatement.findMany({
    where: {
      issuerId: req.params.id,
      ...(kind ? { kind } : {}),
      ...(req.query.statementType ? { statementType: { startsWith: String(req.query.statementType).toUpperCase() } } : {}),
      ...(req.query.accountCode ? { accountCode: String(req.query.accountCode) } : {}),
      ...(from || to ? { referenceDate: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    },
    take: parseLimit(req.query.limit, 100, 1000),
    orderBy: [{ referenceDate: 'desc' }, { accountCode: 'asc' }],
  });
  res.json({ data });
});

app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof InvalidQueryError) {
    res.status(400).json({ error: 'invalid_query', message: error.message }); return;
  }
  req.log.error({ error }, 'Unhandled API error');
  res.status(500).json({ error: 'internal_error' });
});
