import { describe, expect, it } from 'vitest';
import { InvalidQueryError, parseDate, parseLimit } from './query.js';

describe('API query parsing', () => {
  it('bounds valid limits', () => {
    expect(parseLimit(undefined, 50, 100)).toBe(50);
    expect(parseLimit('250', 50, 100)).toBe(100);
  });

  it.each(['0', '-1', '1.5', 'abc'])('rejects invalid limit %s', (value) => {
    expect(() => parseLimit(value, 50, 100)).toThrow(InvalidQueryError);
  });

  it('accepts real ISO dates and rejects impossible dates', () => {
    expect(parseDate('2026-08-08', 'from')?.toISOString()).toBe('2026-08-08T00:00:00.000Z');
    expect(() => parseDate('2026-02-30', 'from')).toThrow(InvalidQueryError);
    expect(() => parseDate('08/08/2026', 'from')).toThrow(InvalidQueryError);
  });
});
