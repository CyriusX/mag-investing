import { describe, expect, it } from 'vitest';
import { COTAHIST_RECORD_LENGTH, parseCotahistLine } from './cotahist-parser.js';

const put = (line: string[], start: number, end: number, value: string) => {
  const width = end - start + 1;
  const formatted = /^\d+$/.test(value) ? value.padStart(width, '0') : value.padEnd(width, ' ');
  line.splice(start - 1, width, ...formatted.slice(0, width));
};
const quoteLine = () => {
  const line = Array<string>(COTAHIST_RECORD_LENGTH).fill(' ');
  put(line, 1, 2, '01'); put(line, 3, 10, '20260818'); put(line, 11, 12, '02');
  put(line, 13, 24, 'PETR4'); put(line, 25, 27, '010'); put(line, 28, 39, 'PETROBRAS');
  put(line, 40, 49, 'PN'); put(line, 53, 56, 'R$'); put(line, 57, 69, '3125');
  put(line, 70, 82, '3200'); put(line, 83, 95, '3090'); put(line, 96, 108, '3150');
  put(line, 109, 121, '3188'); put(line, 122, 134, '3187'); put(line, 135, 147, '3189');
  put(line, 148, 152, '1234'); put(line, 153, 170, '987654'); put(line, 171, 188, '3145678900');
  put(line, 211, 217, '1'); put(line, 231, 242, 'BRPETRACNPR6'); put(line, 243, 245, '121');
  return line.join('');
};

describe('COTAHIST parser', () => {
  it('parses a fixed-width quote without floating point conversion', () => {
    const quote = parseCotahistLine(quoteLine());
    expect(quote).toMatchObject({ ticker: 'PETR4', marketType: 10, open: '31.25', close: '31.88', volume: '31456789.00', trades: 1234, isin: 'BRPETRACNPR6' });
    expect(quote?.quantity).toBe(987654n);
    expect(quote?.referenceDate.toISOString()).toBe('2026-08-18T00:00:00.000Z');
  });
  it('ignores header and trailer records', () => {
    expect(parseCotahistLine('00'.padEnd(COTAHIST_RECORD_LENGTH))).toBeNull();
    expect(parseCotahistLine('99'.padEnd(COTAHIST_RECORD_LENGTH))).toBeNull();
  });
  it('fails closed when the official layout length changes', () => {
    expect(() => parseCotahistLine('01short')).toThrow(/record length/);
  });
});
