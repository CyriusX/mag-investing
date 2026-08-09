import { describe, expect, it } from 'vitest';
import { digits, parseCvmCsv, required } from './cvm-csv.js';

describe('CVM CSV parsing', () => {
  it('parses semicolon records and normalizes identifiers', () => {
    const bytes = new TextEncoder().encode('CD_CVM;CNPJ_CIA;DENOM_SOCIAL\r\n001023;00.000.000/0001-91;BCO BRASIL S.A.\r\n');
    const [row] = parseCvmCsv(bytes);
    expect(required(row!, 'CD_CVM')).toBe('001023');
    expect(digits(row!.CNPJ_CIA)).toBe('00000000000191');
  });

  it('treats all-zero placeholder identifiers as missing', () => {
    expect(digits('00.000.000/0000-00')).toBeNull();
  });
});
