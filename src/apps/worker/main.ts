import { registerB3Schedules } from './b3-schedules.js';
import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import { B3_COTAHIST_JOB, CVM_FILE_JOB, CVM_SYNC_JOB, b3Queue, cvmQueue, redis } from '../../contexts/platform/jobs/queues.js';
import { CvmHttpSource } from '../../contexts/regulatory/integrations/cvm/infrastructure/cvm-http-source.js';
import { SyncCvm } from '../../contexts/regulatory/integrations/cvm/application/sync-cvm.js';
import { LocalObjectStorage } from '../../contexts/platform/storage/local-object-storage.js';
import { logger } from '../../shared/kernel/logger.js';
import { cvmSourceFileFor, type CvmDataset } from '../../contexts/regulatory/integrations/cvm/domain/datasets.js';
import { CvmArtifactProcessor } from '../../contexts/regulatory/integrations/cvm/infrastructure/cvm-artifact-processor.js';
import { prisma } from '../../contexts/platform/database/prisma.js';
import { env } from '../../shared/config/env.js';
import { registerCvmSchedules } from './cvm-schedules.js';
import { SyncB3Cotahist } from '../../contexts/market/integrations/b3/application/sync-b3-cotahist.js';
import { B3CotahistSource } from '../../contexts/market/integrations/b3/infrastructure/b3-cotahist-source.js';
import { B3CotahistProcessor } from '../../contexts/market/integrations/b3/infrastructure/b3-cotahist-processor.js';
import { cotahistFileFor } from '../../contexts/market/integrations/b3/domain/cotahist-files.js';

const storage = new LocalObjectStorage();
const cvmSync = new SyncCvm(new CvmHttpSource(), storage, new CvmArtifactProcessor());
const b3Sync = new SyncB3Cotahist(new B3CotahistSource(), storage, new B3CotahistProcessor());

async function main() {
  const schedules = await registerCvmSchedules();
  await registerB3Schedules();
  await prisma.auditLog.create({ data: { actor: 'worker', action: 'schedules.registered', entityType: 'bullmq_scheduler', correlationId: randomUUID(), metadata: { cvm: schedules, timezone: env.CVM_SCHEDULE_TIMEZONE } } });

  const cvmWorker = new Worker('cvm-ingestion', async (job) => {
    if (job.name === CVM_SYNC_JOB) { await cvmSync.execute(job.data.datasets as CvmDataset[], job.data.correlationId ?? randomUUID(), job.data.force === true); return; }
    if (job.name === CVM_FILE_JOB) { await cvmSync.executeFile(cvmSourceFileFor(job.data.dataset as CvmDataset, job.data.year, env.CVM_BASE_URL), job.data.correlationId ?? randomUUID(), job.data.force === true); return; }
    throw new Error(`Unsupported CVM job: ${job.name}`);
  }, { connection: redis, concurrency: env.CVM_WORKER_CONCURRENCY, lockDuration: 120_000 });

  const b3Worker = new Worker('b3-ingestion', async (job) => {
    if (job.name !== B3_COTAHIST_JOB) throw new Error(`Unsupported B3 job: ${job.name}`);
    await b3Sync.executeFile(cotahistFileFor(Number(job.data.year), env.B3_COTAHIST_BASE_URL), job.data.correlationId ?? randomUUID(), job.data.force === true);
  }, { connection: redis, concurrency: env.B3_WORKER_CONCURRENCY, lockDuration: 900_000 });

  cvmWorker.on('completed', (job) => logger.info({ jobId: job.id }, 'CVM job completed'));
  cvmWorker.on('failed', (job, error) => logger.error({ jobId: job?.id, error }, 'CVM job failed'));
  b3Worker.on('completed', (job) => logger.info({ jobId: job.id }, 'B3 job completed'));
  b3Worker.on('failed', (job, error) => logger.error({ jobId: job?.id, error }, 'B3 job failed'));

  const refreshTimer = setInterval(() => {
    void Promise.all([registerCvmSchedules(), registerB3Schedules()]).catch((error) => logger.error({ error }, 'CVM schedule refresh failed'));
  }, 6 * 60 * 60 * 1_000);

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(refreshTimer);
    logger.info({ signal }, 'Shutting down worker');
    await Promise.allSettled([cvmWorker.close(), b3Worker.close()]);
    await Promise.allSettled([cvmQueue.close(), b3Queue.close(), redis.quit(), prisma.$disconnect()]);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
  logger.info({ cvmConcurrency: env.CVM_WORKER_CONCURRENCY, b3Concurrency: env.B3_WORKER_CONCURRENCY }, 'mag-worker listening');
}

void main().catch(async (error) => {
  logger.error({ error }, 'Worker startup failed');
  await Promise.allSettled([cvmQueue.close(), b3Queue.close(), redis.quit(), prisma.$disconnect()]);
  process.exitCode = 1;
});
