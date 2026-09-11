// Run with: node --import tsx scripts/test-b3-live.mjs
// Uses only the disposable database from docker-compose.e2e.yml.
import { spawnSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: 'postgresql://mag:mag@localhost:15432/mag_e2e?schema=public',
  REDIS_URL: 'redis://localhost:16379', ADMIN_API_KEY: 'live-test-admin-key',
  MCP_SERVICE_TOKEN: 'live-test-mcp-service-token',
  B3_COTAHIST_BASE_URL: 'https://bvmf.bmfbovespa.com.br/InstDados/SerHist',
  RAW_STORAGE_PATH: await mkdtemp(join(tmpdir(), 'mag-b3-live-')),
});
const migration = spawnSync('node_modules/.bin/prisma', ['migrate', 'deploy'], { env: process.env, stdio: 'inherit' });
assert.equal(migration.status, 0);
const { app } = await import('../src/apps/api/app.ts');
const { prisma } = await import('../src/contexts/platform/database/prisma.ts');
const { b3Queue, cvmQueue, redis } = await import('../src/contexts/platform/jobs/queues.ts');
const { SyncB3Cotahist } = await import('../src/contexts/market/integrations/b3/application/sync-b3-cotahist.ts');
const { B3CotahistSource } = await import('../src/contexts/market/integrations/b3/infrastructure/b3-cotahist-source.ts');
const { B3CotahistProcessor } = await import('../src/contexts/market/integrations/b3/infrastructure/b3-cotahist-processor.ts');
const { cotahistFileFor } = await import('../src/contexts/market/integrations/b3/domain/cotahist-files.ts');
const { LocalObjectStorage } = await import('../src/contexts/platform/storage/local-object-storage.ts');
const { Worker, QueueEvents } = await import('bullmq');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const sync = new SyncB3Cotahist(new B3CotahistSource(), new LocalObjectStorage(), new B3CotahistProcessor());
const worker = new Worker('b3-ingestion', job => sync.executeFile(cotahistFileFor(job.data.year, process.env.B3_COTAHIST_BASE_URL), job.data.correlationId, job.data.force), { connection: redis, lockDuration: 900000 });
worker.on('failed', (_job, error) => console.error('JOB FAILED', error.message));
const events = new QueueEvents('b3-ingestion', { connection: redis });
await events.waitUntilReady();
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const client = new Client({ name: 'b3-live-smoke', version: '1.0.0' });
const timer = setInterval(async () => {
  console.log('PROGRESS', JSON.stringify({ prices: await prisma.instrumentPrice.count(), instruments: await prisma.instrument.count() }));
}, 30000);
try {
  const year = new Date().getUTCFullYear();
  const response = await fetch(`${base}/internal/integrations/b3/cotahist/backfill`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': process.env.ADMIN_API_KEY }, body: JSON.stringify({ fromYear: year, toYear: year }) });
  const body = await response.json();
  console.log('BACKFILL', response.status, JSON.stringify(body));
  assert.equal(response.status, 202);
  const job = await b3Queue.getJob(body.jobs[0].jobId);
  await job.waitUntilFinished(events, 1200000);
  console.log('COUNTS', JSON.stringify({ prices: await prisma.instrumentPrice.count(), instruments: await prisma.instrument.count() }));
  console.log('RUNS', JSON.stringify(await prisma.integrationRun.findMany({ where: { dataset: 'COTAHIST' }, select: { status: true, processed: true, rejected: true } })));
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${process.env.MCP_SERVICE_TOKEN}` } } }));
  for (const [name, args] of [
    ['resolve_financial_entity', { query: 'PETR4' }],
    ['get_asset_history', { asset: 'PETR4', from: `${year}-09-01`, to: `${year}-09-10`, limit: 10 }],
    ['get_asset_performance', { asset: 'PETR4', period: '30d' }],
    ['compare_assets', { assets: ['PETR4', 'VALE3'], period: '30d' }],
  ]) {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result));
    console.log('MCP', name, JSON.stringify(result.structuredContent));
  }
  console.log('LIVE_TEST_PASSED', process.env.RAW_STORAGE_PATH);
} finally {
  clearInterval(timer);
  await client.close();
  await new Promise(resolve => server.close(resolve));
  await worker.close(); await events.close(); await b3Queue.close(); await cvmQueue.close(); await redis.quit(); await prisma.$disconnect();
}
