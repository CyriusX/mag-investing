import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import { CVM_FILE_JOB, CVM_SYNC_JOB, cvmQueue, redis } from '../../contexts/platform/jobs/queues.js';
import { CvmHttpSource } from '../../contexts/regulatory/integrations/cvm/infrastructure/cvm-http-source.js';
import { SyncCvm } from '../../contexts/regulatory/integrations/cvm/application/sync-cvm.js';
import { LocalObjectStorage } from '../../contexts/platform/storage/local-object-storage.js';
import { logger } from '../../shared/kernel/logger.js';
import { cvmSourceFileFor, type CvmDataset } from '../../contexts/regulatory/integrations/cvm/domain/datasets.js';
import { CvmArtifactProcessor } from '../../contexts/regulatory/integrations/cvm/infrastructure/cvm-artifact-processor.js';
import { prisma } from '../../contexts/platform/database/prisma.js';
import { env } from '../../shared/config/env.js';
import { registerCvmSchedules } from './cvm-schedules.js';

const sync = new SyncCvm(new CvmHttpSource(), new LocalObjectStorage(), new CvmArtifactProcessor());

async function main() {
  const schedules = await registerCvmSchedules();
  await prisma.auditLog.create({
    data: {
      actor: 'worker',
      action: 'cvm.schedules.registered',
      entityType: 'bullmq_scheduler',
      correlationId: randomUUID(),
      metadata: { schedules, timezone: env.CVM_SCHEDULE_TIMEZONE },
    },
  });

  const worker = new Worker('cvm-ingestion', async (job) => {
    if (job.name === CVM_SYNC_JOB) {
      await sync.execute(job.data.datasets as CvmDataset[], (job.data.correlationId as string | undefined) ?? randomUUID(), job.data.force === true);
      return;
    }
    if (job.name === CVM_FILE_JOB) {
      const dataset = job.data.dataset as CvmDataset;
      const year = job.data.year as number | 'current';
      await sync.executeFile(cvmSourceFileFor(dataset, year, env.CVM_BASE_URL), (job.data.correlationId as string | undefined) ?? randomUUID(), job.data.force === true);
      return;
    }
    throw new Error(`Unsupported job: ${job.name}`);
  }, { connection: redis, concurrency: env.CVM_WORKER_CONCURRENCY, lockDuration: 120_000 });

  worker.on('completed', (job) => logger.info({ jobId: job.id }, 'CVM job completed'));
  worker.on('failed', (job, error) => logger.error({ jobId: job?.id, error }, 'CVM job failed'));

  const refreshTimer = setInterval(() => {
    void registerCvmSchedules().catch((error) => logger.error({ error }, 'CVM schedule refresh failed'));
  }, 6 * 60 * 60 * 1_000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(refreshTimer);
    logger.info({ signal }, 'Shutting down worker');
    await worker.close();
    await Promise.allSettled([cvmQueue.close(), redis.quit(), prisma.$disconnect()]);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
  logger.info({ concurrency: env.CVM_WORKER_CONCURRENCY, schedules: schedules.length }, 'mag-worker listening');
}

void main().catch(async (error) => {
  logger.error({ error }, 'Worker startup failed');
  await Promise.allSettled([cvmQueue.close(), redis.quit(), prisma.$disconnect()]);
  process.exitCode = 1;
});
