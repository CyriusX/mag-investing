// Companion for MAG/scripts/test-investing-stack.mjs. Isolated test database only.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
if (process.env.DATABASE_URL !== 'postgresql://mag:mag@localhost:15432/mag_e2e?schema=public') throw new Error('Requires isolated E2E database');
process.env.RAW_STORAGE_PATH = await mkdtemp(join(tmpdir(), 'mag-b3-stack-'));
const migrate = spawnSync('node_modules/.bin/prisma', ['migrate', 'deploy'], { stdio: 'inherit', env: process.env });
if (migrate.status !== 0) throw new Error('Migration failed');
const { SyncB3Cotahist } = await import('../src/contexts/market/integrations/b3/application/sync-b3-cotahist.ts');
const { B3CotahistSource } = await import('../src/contexts/market/integrations/b3/infrastructure/b3-cotahist-source.ts');
const { B3CotahistProcessor } = await import('../src/contexts/market/integrations/b3/infrastructure/b3-cotahist-processor.ts');
const { LocalObjectStorage } = await import('../src/contexts/platform/storage/local-object-storage.ts');
const { prisma } = await import('../src/contexts/platform/database/prisma.ts');
const day = process.env.B3_SMOKE_DATE;
if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '')) throw new Error('B3_SMOKE_DATE must name an available trading day');
const externalId = `COTAHIST_D${day.slice(8)}${day.slice(5, 7)}${day.slice(0, 4)}.ZIP`;
await new SyncB3Cotahist(new B3CotahistSource(), new LocalObjectStorage(), new B3CotahistProcessor()).executeFile({ year: Number(day.slice(0, 4)), externalId, url: `https://bvmf.bmfbovespa.com.br/InstDados/SerHist/${externalId}` });
const { app } = await import('../src/apps/api/app.ts');
const { redis, cvmQueue, b3Queue } = await import('../src/contexts/platform/jobs/queues.ts');
const server = app.listen(0, '127.0.0.1', async () => console.log('STACK_READY ' + JSON.stringify({ port: server.address().port, prices: await prisma.instrumentPrice.count() })));
process.on('SIGTERM', async () => {
  server.close(); await b3Queue.close(); await cvmQueue.close(); await redis.quit(); await prisma.$disconnect();
});
