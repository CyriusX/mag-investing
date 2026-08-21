import { describe, expect, it } from 'vitest';
import { cotahistFileFor } from './cotahist-files.js';

describe('COTAHIST files', () => {
  it('builds the official annual archive URL', () => {
    expect(cotahistFileFor(2025, 'https://example.test/SerHist/')).toEqual({
      year: 2025, externalId: 'COTAHIST_A2025.ZIP', url: 'https://example.test/SerHist/COTAHIST_A2025.ZIP',
    });
  });
  it.each([1985, new Date().getUTCFullYear() + 1, 2025.5])('rejects unsupported year %s', (year) => {
    expect(() => cotahistFileFor(year, 'https://example.test')).toThrow(/supported range/);
  });
});
