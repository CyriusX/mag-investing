import { randomUUID } from 'node:crypto';
import { prisma } from '../../../../platform/database/prisma.js';
import type { ObjectStorage } from '../../../../platform/storage/object-storage.js';
import type { CotahistFile, CotahistSource } from '../domain/cotahist-files.js';
import type { B3CotahistProcessor } from '../infrastructure/b3-cotahist-processor.js';

export class SyncB3Cotahist {
  constructor(private readonly source: CotahistSource, private readonly storage: ObjectStorage, private readonly processor: B3CotahistProcessor) {}

  async executeFile(file: CotahistFile, correlationId = randomUUID(), force = false): Promise<void> {
    // Transaction-scoped advisory lock is released on disconnect/error and serializes
    // annual ingestions across workers (instrument identities can span years).
    await prisma.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(73400231) AS locked`;
      if (!lock?.locked) throw new Error('B3 ingestion already running; retry later');
      await this.executeLocked(file, correlationId, force);
    }, { timeout: 1_800_000, maxWait: 5_000 });
  }

  private async executeLocked(file: CotahistFile, correlationId: string, force: boolean): Promise<void> {
    const dataset = 'COTAHIST' as const;
    const run = await prisma.integrationRun.create({ data: { dataset, correlationId, status: 'PROCESSING', startedAt: new Date(), discovered: 1 } });
    const previous = await prisma.remoteFileState.findUnique({ where: { dataset_externalId: { dataset, externalId: file.externalId } } });
    const checkedAt = new Date(); let artifact; let providerFileId: string | undefined; let stage = 'fetch';
    try {
      artifact = await this.source.fetch(file, force ? {} : { etag: previous?.etag, lastModified: previous?.lastModified });
      if (artifact.status === 'not-modified') {
        await prisma.remoteFileState.upsert({
          where: { dataset_externalId: { dataset, externalId: file.externalId } },
          create: { dataset, externalId: file.externalId, sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength, lastCheckedAt: checkedAt },
          update: { sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength, lastCheckedAt: checkedAt, consecutiveFailures: 0, lastError: null },
        });
        await prisma.integrationRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', completedAt: new Date() } }); return;
      }
      const existing = await prisma.providerFile.findUnique({ where: { dataset_externalId_checksum: { dataset, externalId: file.externalId, checksum: artifact.checksum } } });
      if (existing?.status === 'PROCESSED' && !force) {
        await this.completeUnchanged(run.id, file, artifact, previous?.lastChangedAt ?? existing.fetchedAt, checkedAt); return;
      }
      if (!existing) {
        stage = 'store';
        await this.storage.putFile(`b3/cotahist/${artifact.checksum}/${file.externalId}`, artifact.path);
        const created = await prisma.providerFile.create({ data: { runId: run.id, dataset, externalId: file.externalId, sourceUrl: file.url, checksum: artifact.checksum, contentType: artifact.contentType, sizeBytes: artifact.sizeBytes, objectKey: `b3/cotahist/${artifact.checksum}/${file.externalId}`, status: 'DOWNLOADED' } });
        providerFileId = created.id;
      } else providerFileId = existing.id;
      stage = 'process';
      await prisma.providerFile.update({ where: { id: providerFileId }, data: { status: 'DOWNLOADED' } });
      const result = await this.processor.process(file, artifact.path, providerFileId);
      await prisma.providerFile.update({ where: { id: providerFileId }, data: { status: 'PROCESSED' } });
      const now = new Date();
      await prisma.remoteFileState.upsert({
        where: { dataset_externalId: { dataset, externalId: file.externalId } },
        create: { dataset, externalId: file.externalId, sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength ?? artifact.sizeBytes, lastCheckedAt: checkedAt, lastChangedAt: now, lastDownloadedAt: now, lastProcessedAt: now },
        update: { sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength ?? artifact.sizeBytes, lastCheckedAt: checkedAt, lastChangedAt: now, lastDownloadedAt: now, lastProcessedAt: now, consecutiveFailures: 0, lastError: null },
      });
      await prisma.integrationRun.update({ where: { id: run.id }, data: { processed: 1, rejected: result.rejected, status: 'COMPLETED', completedAt: now } });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (providerFileId) await prisma.providerFile.update({ where: { id: providerFileId }, data: { status: 'FAILED' } });
      await prisma.remoteFileState.upsert({
        where: { dataset_externalId: { dataset, externalId: file.externalId } },
        create: { dataset, externalId: file.externalId, sourceUrl: file.url, lastCheckedAt: checkedAt, consecutiveFailures: 1, lastError: message },
        update: { lastCheckedAt: checkedAt, consecutiveFailures: { increment: 1 }, lastError: message },
      });
      await prisma.providerError.create({ data: { runId: run.id, stage, externalId: file.externalId, message, context: { url: file.url, year: file.year } } });
      await prisma.integrationRun.update({ where: { id: run.id }, data: { status: 'FAILED', rejected: 1, completedAt: new Date() } });
      throw error;
    } finally { if (artifact?.status === 'downloaded') await artifact.cleanup(); }
  }

  private async completeUnchanged(runId: string, file: CotahistFile, artifact: Extract<Awaited<ReturnType<CotahistSource['fetch']>>, { status: 'downloaded' }>, lastChangedAt: Date, checkedAt: Date) {
    await prisma.remoteFileState.upsert({
      where: { dataset_externalId: { dataset: 'COTAHIST', externalId: file.externalId } },
      create: { dataset: 'COTAHIST', externalId: file.externalId, sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength ?? artifact.sizeBytes, lastCheckedAt: checkedAt, lastChangedAt, lastDownloadedAt: checkedAt, lastProcessedAt: lastChangedAt },
      update: { lastCheckedAt: checkedAt, lastDownloadedAt: checkedAt, consecutiveFailures: 0, lastError: null },
    });
    await prisma.integrationRun.update({ where: { id: runId }, data: { status: 'COMPLETED', completedAt: new Date() } });
  }
}
