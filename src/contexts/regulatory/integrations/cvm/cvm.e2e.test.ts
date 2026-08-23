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
import { SyncCvm } from './application/sync-cvm.js';
import { cvmSourceFileFor, type CvmDataset, type RegulatorySource, type SourceFile } from './domain/datasets.js';
import { CvmArtifactProcessor } from './infrastructure/cvm-artifact-processor.js';
import { createMagMcpServer } from '../../../../apps/mcp/server.js';

const enabled = process.env.RUN_E2E === 'true';

const cad = [
  'CNPJ_CIA;DENOM_SOCIAL;DENOM_COMERC;SIT;SIT_EMISSOR;CD_CVM',
  '33.000.167/0001-01;PETROLEO BRASILEIRO S.A. PETROBRAS;PETROBRAS;ATIVO;ATIVO;009512',
].join('\r\n');

let ipe = [
  'CNPJ_Companhia;Nome_Companhia;Codigo_CVM;Data_Referencia;Categoria;Tipo;Especie;Assunto;Data_Entrega;Tipo_Apresentacao;Protocolo_Entrega;Versao;Link_Download',
  '33.000.167/0001-01;PETROLEO BRASILEIRO S.A. PETROBRAS;009512;2026-08-01;Comunicado;Mercado;Comunicado;Resultado;2026-08-01;AP;PROTOCOLO-1;1;https://example.test/doc-1',
  '33.000.167/0001-01;PETROLEO BRASILEIRO S.A. PETROBRAS;009512;2026-08-02;Comunicado;Mercado;Comunicado;Sem protocolo;2026-08-02;AP;;1;https://example.test/doc-2',
].join('\r\n');

class FixtureSource implements RegulatorySource {
  async discover(datasets: readonly CvmDataset[]): Promise<SourceFile[]> {
    return datasets.map((dataset) => ({ dataset, externalId: dataset === 'CAD' ? 'cad.csv' : 'ipe.zip', url: `https://example.test/${dataset}` }));
  }
  async fetch(file: SourceFile) {
    const bytes = file.dataset === 'CAD' ? strToU8(cad) : zipSync({ 'ipe_cia_aberta_2026.csv': strToU8(ipe) });
    const directory = await mkdtemp(join(tmpdir(), 'mag-e2e-'));
    const path = join(directory, 'artifact');
    await writeFile(path, bytes);
    return { status: 'downloaded' as const, path, checksum: createHash('sha256').update(bytes).digest('hex'), sizeBytes: bytes.byteLength, contentType: file.dataset === 'CAD' ? 'text/csv' : 'application/zip', etag: null, lastModified: null, contentLength: bytes.byteLength, cleanup: () => rm(directory, { recursive: true, force: true }) };
  }
}

class MemoryStorage implements ObjectStorage {
  readonly objects = new Map<string, Uint8Array>();
  async putFile(key: string, sourcePath: string) { this.objects.set(key, await readFile(sourcePath)); }
}

if (!enabled) {
  describe.skip('CVM ingestion with PostgreSQL and BullMQ', () => {
    it('is enabled by the test:e2e script', () => undefined);
  });
} else describe('CVM ingestion with PostgreSQL and BullMQ', () => {
  const connection = new IORedis(process.env.REDIS_URL!, { maxRetriesPerRequest: null });
  const queueName = `cvm-e2e-${randomUUID()}`;
  const queue = new Queue(queueName, { connection });
  const events = new QueueEvents(queueName, { connection });
  const sync = new SyncCvm(new FixtureSource(), new MemoryStorage(), new CvmArtifactProcessor());
  const worker = new Worker(queueName, (job) => sync.executeFile(cvmSourceFileFor(job.data.dataset, job.data.year, 'https://example.test'), job.data.correlationId, job.data.force), { connection });

  beforeAll(async () => {
    await prisma.regulatoryEvent.deleteMany();
    await prisma.remoteFileState.deleteMany({ where: { dataset: { in: ['CAD', 'IPE', 'DFP', 'ITR'] } } });
    await prisma.providerError.deleteMany({ where: { run: { dataset: { in: ['CAD', 'IPE', 'DFP', 'ITR'] } } } });
    await prisma.providerFile.deleteMany({ where: { dataset: { in: ['CAD', 'IPE', 'DFP', 'ITR'] } } });
    await prisma.integrationRun.deleteMany({ where: { dataset: { in: ['CAD', 'IPE', 'DFP', 'ITR'] } } });
    await prisma.documentVersion.deleteMany();
    await prisma.regulatoryDocument.deleteMany();
    await prisma.financialStatement.deleteMany();
    await prisma.issuer.deleteMany();
    await events.waitUntilReady();
  });

  afterAll(async () => {
    await worker.close();
    await events.close();
    await queue.close();
    await connection.quit();
    await prisma.$disconnect();
  });

  it('processes CAD and IPE twice without duplication', async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const correlationId = randomUUID();
      const jobs = await queue.addBulk([
        { name: 'cvm.process-file', data: { dataset: 'CAD', year: 'current', correlationId, force: true } },
        { name: 'cvm.process-file', data: { dataset: 'IPE', year: 2026, correlationId, force: true } },
      ]);
      await Promise.all(jobs.map((job) => job.waitUntilFinished(events, 30_000)));
    }
    expect(await prisma.issuer.count()).toBe(1);
    expect(await prisma.regulatoryDocument.count()).toBe(2);
    expect(await prisma.documentVersion.count()).toBe(2);
    expect(await prisma.integrationRun.count({ where: { dataset: { in: ['CAD', 'IPE', 'DFP', 'ITR'] }, status: 'COMPLETED', rejected: 0 } })).toBe(4);
    expect(await prisma.providerError.count({ where: { run: { dataset: { in: ['CAD', 'IPE', 'DFP', 'ITR'] } } } })).toBe(0);
    expect(await prisma.regulatoryEvent.count()).toBe(0);

    ipe = [
      ipe,
      '33.000.167/0001-01;PETROLEO BRASILEIRO S.A. PETROBRAS;009512;2026-08-01;Comunicado;Mercado;Comunicado;Resultado revisado;2026-08-01;AP;PROTOCOLO-1;2;https://example.test/doc-1-v2',
      '33.000.167/0001-01;PETROLEO BRASILEIRO S.A. PETROBRAS;009512;2026-08-03;Fato Relevante;Mercado;Fato Relevante;Nova informação;2026-08-03;AP;PROTOCOLO-3;1;https://example.test/doc-3',
    ].join('\r\n');
    const update = await queue.add('cvm.process-file', { dataset: 'IPE', year: 2026, correlationId: randomUUID(), force: true });
    await update.waitUntilFinished(events, 30_000);
    expect(await prisma.regulatoryDocument.count()).toBe(3);
    expect(await prisma.regulatoryEvent.count({ where: { type: 'DISCLOSURE_NEW' } })).toBe(1);
    expect(await prisma.regulatoryEvent.count({ where: { type: 'DISCLOSURE_REVISED' } })).toBe(1);
  });

  it('exposes issuer resolution and reports as typed MCP tools', async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMagMcpServer();
    const client = new Client({ name: 'mag-e2e-client', version: '1.0.0' });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const resolved = await client.callTool({ name: 'resolve_issuer', arguments: { query: 'Petrobras' } });
    const candidates = (resolved.structuredContent as { candidates: Array<{ id: string }> }).candidates;
    expect(candidates).toHaveLength(1);
    const report = await client.callTool({ name: 'get_regulatory_report', arguments: { issuerId: candidates[0]!.id } });
    expect((report.structuredContent as { report: { issuer: { cvmCode: string }; recentDisclosures: unknown[] } }).report).toMatchObject({ issuer: { cvmCode: '9512' } });
    expect((report.structuredContent as { report: { recentDisclosures: unknown[] } }).report.recentDisclosures).toHaveLength(3);
    const notifications = await client.callTool({ name: 'get_notifications', arguments: { issuerIds: [candidates[0]!.id], limit: 1 } });
    const notificationResult = (notifications.structuredContent as { result: { notifications: unknown[]; hasMore: boolean; nextCursor: string | null } }).result;
    expect(notificationResult.notifications).toHaveLength(1);
    expect(notificationResult.hasMore).toBe(true);
    expect(notificationResult.nextCursor).toBeTruthy();
    await client.close();
    await server.close();
  });
});
