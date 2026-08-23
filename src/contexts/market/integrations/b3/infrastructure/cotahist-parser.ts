export const COTAHIST_RECORD_LENGTH = 245;

export type CotahistQuote = {
  referenceDate: Date;
  bdiCode: string;
  ticker: string;
  marketType: number;
  shortName: string;
  specification: string;
  currency: string;
  open: string;
  high: string;
  low: string;
  average: string;
  close: string;
  bestBid: string | null;
  bestAsk: string | null;
  trades: number;
  quantity: bigint;
  volume: string;
  quotationFactor: number;
  isin: string | null;
  distributionNumber: number | null;
};

const field = (line: string, start: number, end: number) => line.slice(start - 1, end).trim();
const integer = (value: string, name: string) => {
  if (!/^\d+$/.test(value)) throw new Error(`Invalid ${name}: ${value}`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} exceeds safe integer range`);
  return parsed;
};
const decimal = (value: string, scale: number, name: string) => {
  if (!/^\d+$/.test(value)) throw new Error(`Invalid ${name}: ${value}`);
  const padded = value.padStart(scale + 1, '0');
  const whole = padded.slice(0, -scale).replace(/^0+(?=\d)/, '');
  return `${whole}.${padded.slice(-scale)}`;
};
const optionalDecimal = (value: string, scale: number, name: string) =>
  /^0+$/.test(value) ? null : decimal(value, scale, name);
const date = (value: string) => {
  if (!/^\d{8}$/.test(value)) throw new Error(`Invalid reference date: ${value}`);
  const iso = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) {
    throw new Error(`Invalid reference date: ${value}`);
  }
  return parsed;
};

export function parseCotahistLine(line: string): CotahistQuote | null {
  const normalized = line.replace(/\r?\n$/, '');
  if (normalized.length !== COTAHIST_RECORD_LENGTH) {
    throw new Error(`Invalid COTAHIST record length: expected ${COTAHIST_RECORD_LENGTH}, received ${normalized.length}`);
  }
  const recordType = field(normalized, 1, 2);
  if (recordType === '00' || recordType === '99') return null;
  if (recordType !== '01') throw new Error(`Unsupported COTAHIST record type: ${recordType}`);
  return {
    referenceDate: date(field(normalized, 3, 10)),
    bdiCode: field(normalized, 11, 12),
    ticker: field(normalized, 13, 24).toUpperCase(),
    marketType: integer(field(normalized, 25, 27), 'market type'),
    shortName: field(normalized, 28, 39),
    specification: field(normalized, 40, 49),
    currency: field(normalized, 53, 56) || 'BRL',
    open: decimal(field(normalized, 57, 69), 2, 'open'),
    high: decimal(field(normalized, 70, 82), 2, 'high'),
    low: decimal(field(normalized, 83, 95), 2, 'low'),
    average: decimal(field(normalized, 96, 108), 2, 'average'),
    close: decimal(field(normalized, 109, 121), 2, 'close'),
    bestBid: optionalDecimal(field(normalized, 122, 134), 2, 'best bid'),
    bestAsk: optionalDecimal(field(normalized, 135, 147), 2, 'best ask'),
    trades: integer(field(normalized, 148, 152), 'trades'),
    quantity: BigInt(field(normalized, 153, 170)),
    volume: decimal(field(normalized, 171, 188), 2, 'volume'),
    quotationFactor: integer(field(normalized, 211, 217), 'quotation factor'),
    isin: field(normalized, 231, 242) || null,
    distributionNumber: /^0+$/.test(field(normalized, 243, 245)) ? null : integer(field(normalized, 243, 245), 'distribution number'),
  };
}
