import { parse } from 'csv-parse/sync';
import { parse as parseStream } from 'csv-parse';
import { Readable } from 'node:stream';

export type CvmRow = Record<string, string>;
const decoder = new TextDecoder('windows-1252');

export function parseCvmCsv(bytes: Uint8Array): CvmRow[] {
  return parse(decoder.decode(bytes), {
    columns: true,
    delimiter: ';',
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
    trim: true,
  }) as CvmRow[];
}

export async function* streamCvmCsv(input: Readable): AsyncGenerator<CvmRow> {
  const parser = input.pipe(parseStream({
    columns: true,
    delimiter: ';',
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
    trim: true,
    encoding: 'latin1',
  }));
  for await (const row of parser) yield row as CvmRow;
}

export function digits(value: string | undefined): string | null {
  const result = value?.replace(/\D/g, '') ?? '';
  return result && !/^0+$/.test(result) ? result : null;
}

export function required(row: CvmRow, field: string): string {
  const value = row[field]?.trim();
  if (!value) throw new Error(`Missing required CVM field: ${field}`);
  return value;
}
