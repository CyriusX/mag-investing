import { app } from './app.js';
import { env } from '../../shared/config/env.js';
import { logger } from '../../shared/kernel/logger.js';
import { prisma } from '../../contexts/platform/database/prisma.js';
import { b3Queue, cvmQueue, redis } from '../../contexts/platform/jobs/queues.js';

const server = app.listen(env.PORT, () => logger.info({ port: env.PORT }, 'mag-api listening'));

let shuttingDown = false;
const shutdown = async (signal: string) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down API');
  server.close();
  await Promise.allSettled([cvmQueue.close(), b3Queue.close(), redis.quit(), prisma.$disconnect()]);
};

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
