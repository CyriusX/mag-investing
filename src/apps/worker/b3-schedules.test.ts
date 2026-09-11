import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ env: { B3_SCHEDULE_ENABLED: true, B3_SCHEDULE_CURRENT: '30 2 * * *', B3_SCHEDULE_PREVIOUS: '30 3 * * 0', B3_SCHEDULE_TIMEZONE: 'America/Sao_Paulo' }, queue: { upsertJobScheduler: vi.fn(), removeJobScheduler: vi.fn() } }));
vi.mock('../../shared/config/env.js', () => ({ env: state.env }));
vi.mock('../../contexts/platform/jobs/queues.js', () => ({ b3Queue: state.queue, B3_COTAHIST_JOB: 'b3.cotahist.process-year', cvmJobOptions: {} }));
import { registerB3Schedules } from './b3-schedules.js';
beforeEach(() => { vi.clearAllMocks(); state.env.B3_SCHEDULE_ENABLED = true; });
describe('B3 schedules', () => {
  it('refreshes current and previous year without changing scheduler identities', async () => {
    const schedules = await registerB3Schedules(2027);
    expect(schedules.map(s => s.year)).toEqual([2027, 2026]);
    expect(state.queue.upsertJobScheduler).toHaveBeenCalledTimes(2);
    expect(state.queue.upsertJobScheduler.mock.calls[0]![1].tz).toBe('America/Sao_Paulo');
  });
  it('removes schedules when disabled', async () => {
    state.env.B3_SCHEDULE_ENABLED = false; expect(await registerB3Schedules()).toEqual([]);
    expect(state.queue.removeJobScheduler).toHaveBeenCalledTimes(2); expect(state.queue.upsertJobScheduler).not.toHaveBeenCalled();
  });
});
