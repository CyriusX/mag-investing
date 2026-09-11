import { b3Queue, B3_COTAHIST_JOB, cvmJobOptions } from '../../contexts/platform/jobs/queues.js';
import { env } from '../../shared/config/env.js';
export async function registerB3Schedules(year = new Date().getUTCFullYear()) {
  const schedules = [
    { id: 'b3-current-daily', pattern: env.B3_SCHEDULE_CURRENT, year },
    { id: 'b3-previous-weekly', pattern: env.B3_SCHEDULE_PREVIOUS, year: year - 1 },
  ];
  for (const schedule of schedules) {
    if (!env.B3_SCHEDULE_ENABLED) { await b3Queue.removeJobScheduler(schedule.id); continue; }
    await b3Queue.upsertJobScheduler(schedule.id, { pattern: schedule.pattern, tz: env.B3_SCHEDULE_TIMEZONE }, {
      name: B3_COTAHIST_JOB, data: { year: schedule.year, force: false }, opts: cvmJobOptions,
    });
  }
  return env.B3_SCHEDULE_ENABLED ? schedules : [];
}
