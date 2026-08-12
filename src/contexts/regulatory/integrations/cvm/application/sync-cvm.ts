import { randomUUID } from 'node:crypto';
import type { Dataset } from '@prisma/client';
import { prisma } from '../../../../platform/database/prisma.js';
import type { ObjectStorage } from '../../../../platform/storage/object-storage.js';
import type { FetchResult, CvmDataset, RegulatorySource, SourceFile } from '../domain/datasets.js';
import type { ArtifactProcessor } from './artifact-processor.js';

export class SyncCvm {
  constructor(
    private readonly source: RegulatorySource,
    private readonly storage: ObjectStorage,
    private readonly processor: ArtifactProcessor,
  ) {}

  async execute(datasets: readonly CvmDataset[], correlationId: string = randomUUID(), force = false): Promise<void> {
    const files = await this.source.discover(datasets);
    for (const file of files) await this.executeFile(file, correlationId, force);
  }

  async executeFile(file: SourceFile, correlationId: string = randomUUID(), force = false): Promise<void> {
    const dataset = file.dataset as Dataset;
    const run = await prisma.integrationRun.create({
      data: { dataset, correlationId, status: 'PROCESSING', startedAt: new Date(), discovered: 1 },
    });
    const previousState = await prisma.remoteFileState.findUnique({
      where: { dataset_externalId: { dataset, externalId: file.externalId } },
    });
    let stage = 'fetch';
    let providerFileId: string | undefined;
    let artifact: FetchResult | undefined;
    const checkedAt = new Date();
    try {
      artifact = await this.source.fetch(file, force ? {} : { etag: previousState?.etag, lastModified: previousState?.lastModified });
      if (artifact.status === 'not-modified') {
        await prisma.remoteFileState.upsert({
          where: { dataset_externalId: { dataset, externalId: file.externalId } },
          create: { dataset, externalId: file.externalId, sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength, lastCheckedAt: checkedAt },
          update: { sourceUrl: file.url, etag: artifact.etag ?? previousState?.etag, lastModified: artifact.lastModified ?? previousState?.lastModified, contentLength: artifact.contentLength ?? previousState?.contentLength, lastCheckedAt: checkedAt, consecutiveFailures: 0, lastError: null },
        });
        await prisma.integrationRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', completedAt: new Date() } });
        return;
      }

      const checksum = artifact.checksum;
      const objectKey = `cvm/${file.dataset.toLowerCase()}/${checksum}/${file.externalId}`;
      const exists = await prisma.providerFile.findUnique({
        where: { dataset_externalId_checksum: { dataset, externalId: file.externalId, checksum } },
      });
      let rejected = 0;
      let processed = false;
      if (!exists) {
        stage = 'store';
        await this.storage.putFile(objectKey, artifact.path);
        const providerFile = await prisma.providerFile.create({
          data: { runId: run.id, dataset, externalId: file.externalId, sourceUrl: file.url, checksum, contentType: artifact.contentType, sizeBytes: artifact.sizeBytes, objectKey, status: 'DOWNLOADED' },
        });
        providerFileId = providerFile.id;
        stage = 'process';
        const result = await this.processor.process(file, artifact.path, checksum, providerFile.fetchedAt, { emitEvents: Boolean(previousState?.lastProcessedAt) });
        rejected = result.rejected;
        processed = true;
        await prisma.providerFile.update({ where: { id: providerFile.id }, data: { status: 'PROCESSED' } });
        await this.recordRejections(run.id, file, result);
      } else if (force || exists.status !== 'PROCESSED') {
        providerFileId = exists.id;
        stage = 'process';
        const result = await this.processor.process(file, artifact.path, checksum, exists.fetchedAt, { emitEvents: Boolean(previousState?.lastProcessedAt) });
        rejected = result.rejected;
        processed = true;
        await prisma.providerFile.update({ where: { id: exists.id }, data: { status: 'PROCESSED' } });
        await this.recordRejections(run.id, file, result);
      }
      const now = new Date();
      await prisma.remoteFileState.upsert({
        where: { dataset_externalId: { dataset, externalId: file.externalId } },
        create: { dataset, externalId: file.externalId, sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength ?? artifact.sizeBytes, lastCheckedAt: checkedAt, lastChangedAt: exists?.fetchedAt ?? now, lastDownloadedAt: now, lastProcessedAt: processed ? now : (exists?.status === 'PROCESSED' ? exists.fetchedAt : undefined) },
        update: { sourceUrl: file.url, etag: artifact.etag, lastModified: artifact.lastModified, contentLength: artifact.contentLength ?? artifact.sizeBytes, lastCheckedAt: checkedAt, lastChangedAt: exists ? previousState?.lastChangedAt : now, lastDownloadedAt: now, ...(processed ? { lastProcessedAt: now } : {}), consecutiveFailures: 0, lastError: null },
      });
      await prisma.integrationRun.update({
        where: { id: run.id },
        data: { processed: processed ? 1 : 0, rejected, status: 'COMPLETED', completedAt: now },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (providerFileId) await prisma.providerFile.update({ where: { id: providerFileId }, data: { status: 'FAILED' } });
      await prisma.remoteFileState.upsert({
        where: { dataset_externalId: { dataset, externalId: file.externalId } },
        create: { dataset, externalId: file.externalId, sourceUrl: file.url, lastCheckedAt: checkedAt, consecutiveFailures: 1, lastError: message },
        update: { lastCheckedAt: checkedAt, consecutiveFailures: { increment: 1 }, lastError: message },
      });
      await prisma.providerError.create({
        data: { runId: run.id, stage, externalId: file.externalId, message, context: { url: file.url, year: file.year } },
      });
      await prisma.integrationRun.update({
        where: { id: run.id }, data: { processed: 0, rejected: 1, status: 'FAILED', completedAt: new Date() },
      });
      throw error;
    } finally {
      if (artifact?.status === 'downloaded') await artifact.cleanup();
    }
  }

  private async recordRejections(runId: string, file: SourceFile, result: { read: number; normalized: number; rejected: number }) {
    if (!result.rejected) return;
    await prisma.providerError.create({
      data: { runId, stage: 'normalize', externalId: file.externalId, message: `${result.rejected} of ${result.read} rows rejected`, context: result },
    });
  }
}
