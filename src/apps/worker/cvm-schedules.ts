import { cvmQueue, CVM_FILE_JOB, cvmJobOptions } from '../../contexts/platform/jobs/queues.js';
import { env } from '../../shared/config/env.js';
import { logger } from '../../shared/kernel/logger.js';

export const buildCvmSchedules = (currentYear = new Date().getUTCFullYear()) => {
  const previousYear = currentYear - 1;
  return [
    { id: 'cvm-ipe-current-hourly', pattern: env.CVM_SCHEDULE_IPE, dataset: 'IPE', year: currentYear },
    { id: 'cvm-cad-current-daily', pattern: env.CVM_SCHEDULE_CAD, dataset: 'CAD', year: 'current' },
    { id: 'cvm-dfp-current-daily', pattern: env.CVM_SCHEDULE_FINANCIAL, dataset: 'DFP', year: currentYear },
    { id: 'cvm-itr-current-daily', pattern: env.CVM_SCHEDULE_FINANCIAL, dataset: 'ITR', year: currentYear },
    { id: 'cvm-ipe-previous-weekly', pattern: env.CVM_SCHEDULE_PREVIOUS_YEAR, dataset: 'IPE', year: previousYear },
    { id: 'cvm-dfp-previous-weekly', pattern: env.CVM_SCHEDULE_PREVIOUS_YEAR, dataset: 'DFP', year: previousYear },
    { id: 'cvm-itr-previous-weekly', pattern: env.CVM_SCHEDULE_PREVIOUS_YEAR, dataset: 'ITR', year: previousYear },
  ] as const;
};

export async function registerCvmSchedules() {
  const schedules = buildCvmSchedules();
  for (const schedule of schedules) {
    await cvmQueue.upsertJobScheduler(
      schedule.id,
      { pattern: schedule.pattern, tz: env.CVM_SCHEDULE_TIMEZONE },
      { name: CVM_FILE_JOB, data: { dataset: schedule.dataset, year: schedule.year, force: false }, opts: cvmJobOptions },
    );
    logger.info({ schedulerId: schedule.id, pattern: schedule.pattern, timezone: env.CVM_SCHEDULE_TIMEZONE, year: schedule.year }, 'CVM schedule registered');
  }
  return schedules;
}
