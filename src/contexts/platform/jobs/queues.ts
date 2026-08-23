import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import { env } from '../../../shared/config/env.js';

export const redis = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
export const cvmQueue = new Queue('cvm-ingestion', { connection: redis });
export const b3Queue = new Queue('b3-ingestion', { connection: redis });
export const B3_COTAHIST_JOB = 'b3.cotahist.process-year';
export const CVM_SYNC_JOB = 'cvm.sync';
export const CVM_FILE_JOB = 'cvm.process-file';
export const cvmJobOptions = {
  attempts: 5,
  backoff: { type: 'exponential' as const, delay: 5_000 },
  removeOnComplete: env.BULLMQ_COMPLETED_RETENTION,
  removeOnFail: env.BULLMQ_FAILED_RETENTION,
};
