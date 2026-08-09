import { randomUUID } from 'node:crypto';
import type { Dataset } from '@prisma/client';
import { prisma } from '../../../../platform/database/prisma.js';
import type { ObjectStorage } from '../../../../platform/storage/object-storage.js';
import type { CvmDataset, DownloadedArtifact, RegulatorySource, SourceFile } from '../domain/datasets.js';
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
    let stage = 'fetch';
    let providerFileId: string | undefined;
    let artifact: DownloadedArtifact | undefined;
    try {
      artifact = await this.source.fetch(file);
      const checksum = artifact.checksum;
      const objectKey = `cvm/${file.dataset.toLowerCase()}/${checksum}/${file.externalId}`;
      const exists = await prisma.providerFile.findUnique({
        where: { dataset_externalId_checksum: { dataset, externalId: file.externalId, checksum } },
      });
      let rejected = 0;
      if (!exists) {
        stage = 'store';
        await this.storage.putFile(objectKey, artifact.path);
        const providerFile = await prisma.providerFile.create({
          data: { runId: run.id, dataset, externalId: file.externalId, sourceUrl: file.url, checksum, contentType: artifact.contentType, sizeBytes: artifact.sizeBytes, objectKey, status: 'DOWNLOADED' },
        });
        providerFileId = providerFile.id;
        stage = 'process';
        const result = await this.processor.process(file, artifact.path, checksum, providerFile.fetchedAt);
        rejected = result.rejected;
        await prisma.providerFile.update({ where: { id: providerFile.id }, data: { status: 'PROCESSED' } });
        await this.recordRejections(run.id, file, result);
      } else if (force || exists.status !== 'PROCESSED') {
        providerFileId = exists.id;
        stage = 'process';
        const result = await this.processor.process(file, artifact.path, checksum, exists.fetchedAt);
        rejected = result.rejected;
        await prisma.providerFile.update({ where: { id: exists.id }, data: { status: 'PROCESSED' } });
        await this.recordRejections(run.id, file, result);
      }
      await prisma.integrationRun.update({
        where: { id: run.id },
        data: { processed: 1, rejected, status: 'COMPLETED', completedAt: new Date() },
      });
    } catch (error) {
      if (providerFileId) await prisma.providerFile.update({ where: { id: providerFileId }, data: { status: 'FAILED' } });
      await prisma.providerError.create({
        data: { runId: run.id, stage, externalId: file.externalId, message: error instanceof Error ? error.message : String(error), context: { url: file.url, year: file.year } },
      });
      await prisma.integrationRun.update({
        where: { id: run.id }, data: { processed: 0, rejected: 1, status: 'FAILED', completedAt: new Date() },
      });
      throw error;
    } finally {
      await artifact?.cleanup();
    }
  }

  private async recordRejections(runId: string, file: SourceFile, result: { read: number; normalized: number; rejected: number }) {
    if (!result.rejected) return;
    await prisma.providerError.create({
      data: { runId, stage: 'normalize', externalId: file.externalId, message: `${result.rejected} of ${result.read} rows rejected`, context: result },
    });
  }
}
