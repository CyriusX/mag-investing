import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().url(),
  ADMIN_API_KEY: z.string().min(12),
  MCP_SERVICE_TOKEN: z.string().min(16).default('local-mcp-service-token'),
  CVM_BASE_URL: z.string().url().default('https://dados.cvm.gov.br/dados'),
  B3_COTAHIST_BASE_URL: z.string().url().default('https://bvmf.bmfbovespa.com.br/InstDados/SerHist'),
  B3_REQUEST_TIMEOUT_MS: z.coerce.number().positive().default(30_000),
  B3_DOWNLOAD_TIMEOUT_MS: z.coerce.number().positive().default(600_000),
  B3_MAX_DOWNLOAD_BYTES: z.coerce.number().int().positive().default(1_500_000_000),
  B3_MAX_UNCOMPRESSED_BYTES: z.coerce.number().int().positive().default(8_000_000_000),
  B3_MIN_TEMP_FREE_BYTES: z.coerce.number().int().nonnegative().default(2_000_000_000),
  RAW_STORAGE_PATH: z.string().default('./storage/raw'),
  CVM_REQUEST_TIMEOUT_MS: z.coerce.number().positive().default(30_000),
  CVM_DOWNLOAD_TIMEOUT_MS: z.coerce.number().positive().default(600_000),
  CVM_MAX_DOWNLOAD_BYTES: z.coerce.number().int().positive().default(750_000_000),
  CVM_MAX_UNCOMPRESSED_BYTES: z.coerce.number().int().positive().default(5_000_000_000),
  CVM_MAX_ZIP_ENTRIES: z.coerce.number().int().positive().default(200),
  CVM_MIN_TEMP_FREE_BYTES: z.coerce.number().int().nonnegative().default(1_000_000_000),
  CVM_IPE_SYNC_YEARS: z.coerce.number().int().min(1).max(20).default(2),
  CVM_FINANCIAL_SYNC_YEARS: z.coerce.number().int().min(1).max(20).default(5),
  CVM_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  B3_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(4).default(1),
  BULLMQ_COMPLETED_RETENTION: z.coerce.number().int().min(10).default(500),
  BULLMQ_FAILED_RETENTION: z.coerce.number().int().min(10).default(1000),
  MCP_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).default(120),
  CVM_SCHEDULE_TIMEZONE: z.string().default('America/Sao_Paulo'),
  CVM_SCHEDULE_IPE: z.string().default('5 * * * *'),
  CVM_SCHEDULE_CAD: z.string().default('0 3 * * *'),
  CVM_SCHEDULE_FINANCIAL: z.string().default('15 3 * * *'),
  CVM_SCHEDULE_PREVIOUS_YEAR: z.string().default('30 4 * * 0'),
});

export const env = schema.parse(process.env);
