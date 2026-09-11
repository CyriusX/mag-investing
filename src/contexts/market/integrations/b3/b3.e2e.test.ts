import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Queue, QueueEvents, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { prisma } from '../../../platform/database/prisma.js';
import type { ObjectStorage } from '../../../platform/storage/object-storage.js';
import type { CotahistFile, CotahistSource } from './domain/cotahist-files.js';
import { cotahistFileFor } from './domain/cotahist-files.js';
import { SyncB3Cotahist } from './application/sync-b3-cotahist.js';
import { B3CotahistProcessor } from './infrastructure/b3-cotahist-processor.js';
import { createMagMcpServer } from '../../../../apps/mcp/server.js';
import { COTAHIST_RECORD_LENGTH } from './infrastructure/cotahist-parser.js';

const enabled = process.env.RUN_E2E === 'true';

const put = (line: string[], start: number, end: number, value: string) => {
  const width = end - start + 1;
  const formatted = /^\d+$/.test(value) ? value.padStart(width, '0') : value.padEnd(width, ' ');
  line.splice(start - 1, width, ...formatted.slice(0, width));
};
const quoteLine = (date: string, ticker: string, shortName: string, isin: string, close: string, distributionNumber = '1') => {
  const line = Array<string>(COTAHIST_RECORD_LENGTH).fill(' ');
  put(line, 1, 2, '01'); put(line, 3, 10, date); put(line, 11, 12, '02');
  put(line, 13, 24, ticker); put(line, 25, 27, '010'); put(line, 28, 39, shortName);
  put(line, 40, 49, 'ON'); put(line, 53, 56, 'R$');
  put(line, 57, 69, close); put(line, 70, 82, close); put(line, 83, 95, close);
  put(line, 96, 108, close); put(line, 109, 121, close); put(line, 122, 134, close);
  put(line, 135, 147, close); put(line, 148, 152, '100'); put(line, 153, 170, '10000');
  put(line, 171, 188, String(Number(close) * 10000)); put(line, 211, 217, '1');
  put(line, 231, 242, isin); put(line, 243, 245, distributionNumber);
  return line.join('');
};
const cotahist = [
  '00'.padEnd(COTAHIST_RECORD_LENGTH),
  quoteLine('20260818', 'PETR4', 'PETROBRAS', 'BRPETRACNPR6', '3000'),
  quoteLine('20260819', 'PETR4', 'PETROBRAS', 'BRPETRACNPR6', '3300', '2'),
  quoteLine('20260818', 'VALE3', 'VALE', 'BRVALEACNOR0', '6000'),
  quoteLine('20260819', 'VALE3', 'VALE', 'BRVALEACNOR0', '6300'),
  '99'.padEnd(COTAHIST_RECORD_LENGTH),
].join('\r\n');
const cotahistZip = zipSync({ 'COTAHIST_A2026.TXT': strToU8(cotahist) });

class FixtureCotahistSource implements CotahistSource {
  constructor(private readonly bytes: Uint8Array = cotahistZip) {}
  async fetch(_file: CotahistFile) {
    const bytes = this.bytes;
    const directory = await mkdtemp(join(tmpdir(), 'mag-b3-e2e-'));
    const path = join(directory, 'artifact.zip');
    await writeFile(path, bytes);
    return { status: 'downloaded' as const, path, checksum: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.byteLength, contentType: 'application/zip', etag: null, lastModified: null, contentLength: bytes.byteLength, cleanup: () => rm(directory, { recursive: true, force: true }) };
  }
}
class MemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, Uint8Array>();
  async putFile(key: string, sourcePath: string) { this.objects.set(key, await readFile(sourcePath)); }
}

if (!enabled) {
  describe.skip('B3 COTAHIST ingestion with PostgreSQL, BullMQ and MCP', () => {
    it('is enabled by the test:e2e script', () => undefined);
  });
} else describe('B3 COTAHIST ingestion with PostgreSQL, BullMQ and MCP', () => {
  const connection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  const queueName = `b3-e2e-${randomUUID()}`;
  const queue = new Queue(queueName, { connection });
  const events = new QueueEvents(queueName, { connection });
  const storage = new MemoryStorage();
  const sync = new SyncB3Cotahist(new FixtureCotahistSource(), storage, new B3CotahistProcessor());
  const worker = new Worker(queueName, (job) => sync.executeFile(cotahistFileFor(job.data.year, 'https://example.test'), job.data.correlationId, job.data.force), { connection });

  beforeAll(async () => {
    await prisma.financialEntityAlias.deleteMany();
    await prisma.instrumentPrice.deleteMany();
    await prisma.instrument.deleteMany();
    await prisma.asset.deleteMany();
    await prisma.remoteFileState.deleteMany({ where: { dataset: 'COTAHIST' } });
    await prisma.providerError.deleteMany({ where: { run: { dataset: 'COTAHIST' } } });
    await prisma.providerFile.deleteMany({ where: { dataset: 'COTAHIST' } });
    await prisma.integrationRun.deleteMany({ where: { dataset: 'COTAHIST' } });
    await events.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close(); await events.close(); await queue.close(); await connection.quit(); await prisma.$disconnect();
  });

  it('ingests the same ZIP twice without duplicating instruments or prices', async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const job = await queue.add('b3.cotahist.process-year', { year: 2026, correlationId: randomUUID(), force: true });
      await job.waitUntilFinished(events, 30_000);
    }
    expect(await prisma.asset.count()).toBe(2);
    expect(await prisma.instrument.count()).toBe(2);
    expect(await prisma.instrumentPrice.count()).toBe(4);
    expect(await prisma.instrumentPrice.findMany({ where: { instrument: { ticker: 'PETR4' } }, orderBy: { referenceDate: 'asc' }, select: { distributionNumber: true } })).toEqual([{ distributionNumber: 1 }, { distributionNumber: 2 }]);
    expect(await prisma.providerFile.count({ where: { dataset: 'COTAHIST' } })).toBe(1);
    expect(await prisma.integrationRun.count({ where: { dataset: 'COTAHIST', status: 'COMPLETED' } })).toBe(2);
    expect(await prisma.providerError.count({ where: { run: { dataset: 'COTAHIST' } } })).toBe(0);
    expect(storage.objects.size).toBe(1);
  });

  it('exposes typed market tools through a real MCP client', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMagMcpServer();
    const client = new Client({ name: 'mag-b3-e2e-client', version: '1.0.0' });
    await server.connect(serverTransport); await client.connect(clientTransport);
    const resolved = await client.callTool({ name: 'resolve_financial_entity', arguments: { query: 'Petrobras' } });
    const result = (resolved.structuredContent as { result: { matches: Array<{ ticker: string; instrumentId: string }> } }).result;
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.ticker).toBe('PETR4');
    const history = await client.callTool({ name: 'get_asset_history', arguments: { asset: result.matches[0]!.instrumentId, from: '2026-08-18', to: '2026-08-19' } });
    expect((history.structuredContent as { result: { prices: unknown[] } }).result.prices).toHaveLength(2);
    const performance = await client.callTool({ name: 'get_asset_performance', arguments: { asset: 'PETR4', period: '30d' } });
    expect((performance.structuredContent as { result: { performance: { variationPercent: number }; source: { realtime: boolean } } }).result).toMatchObject({ performance: { variationPercent: 10 }, source: { realtime: false } });
    const comparison = await client.callTool({ name: 'compare_assets', arguments: { assets: ['PETR4', 'VALE3'], period: '30d' } });
    expect((comparison.structuredContent as { result: { assets: unknown[] } }).result.assets).toHaveLength(2);
    await client.close(); await server.close();
  });
  it('updates corrected observations without duplicating identities', async () => {
    const revised = cotahist.replace(quoteLine('20260819', 'PETR4', 'PETROBRAS', 'BRPETRACNPR6', '3300', '2'), quoteLine('20260819', 'PETR4', 'PETROBRAS', 'BRPETRACNPR6', '3400', '2'));
    const corrected = new SyncB3Cotahist(new FixtureCotahistSource(zipSync({ 'COTAHIST_A2026.TXT': strToU8(revised) })), storage, new B3CotahistProcessor());
    await corrected.executeFile(cotahistFileFor(2026, 'https://example.test'), randomUUID(), true);
    const price = await prisma.instrumentPrice.findFirstOrThrow({ where: { instrument: { ticker: 'PETR4' }, referenceDate: new Date('2026-08-19') } });
    expect(price.close.toString()).toBe('34');
    expect(await prisma.instrumentPrice.count()).toBe(4);
    expect(await prisma.instrument.count()).toBe(2);
  });

  it('rejects a malformed tail before persisting any records', async () => {
    const broken = '00'.padEnd(COTAHIST_RECORD_LENGTH) + '\r\n' + quoteLine('20260819', 'FAIL3', 'FAIL', 'BRFAILACNOR0', '1000') + '\r\n99invalid';
    const brokenSync = new SyncB3Cotahist(new FixtureCotahistSource(zipSync({ 'COTAHIST_A2026.TXT': strToU8(broken) })), storage, new B3CotahistProcessor());
    await expect(brokenSync.executeFile(cotahistFileFor(2026, 'https://example.test'), randomUUID(), true)).rejects.toThrow(/record length/);
    expect(await prisma.instrument.count({ where: { ticker: 'FAIL3' } })).toBe(0);
    expect(await prisma.instrumentPrice.count()).toBe(4);
  });

  it('normalizes quoted lots to unit prices while preserving monetary volume', async () => {
    const line = quoteLine('20260819', 'LOT3', 'LOT', 'BRLOTACNOR00', '6000').split('');
    put(line, 211, 217, '1000');
    const data = ['00'.padEnd(COTAHIST_RECORD_LENGTH), line.join(''), '99'.padEnd(COTAHIST_RECORD_LENGTH)].join('\r\n');
    const lotSync = new SyncB3Cotahist(new FixtureCotahistSource(zipSync({ 'COTAHIST_A2026.TXT': strToU8(data) })), storage, new B3CotahistProcessor());
    await lotSync.executeFile(cotahistFileFor(2026, 'https://example.test'), randomUUID(), true);
    const price = await prisma.instrumentPrice.findFirstOrThrow({ where: { instrument: { ticker: 'LOT3' } } });
    expect(price.close.toString()).toBe('0.06');
    expect(price.volume.toString()).toBe('600000');
  });

});
