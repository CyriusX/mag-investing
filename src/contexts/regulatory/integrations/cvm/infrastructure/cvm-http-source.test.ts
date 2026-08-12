import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('CvmHttpSource discovery', () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';
    process.env.REDIS_URL = 'redis://localhost:6379';
    process.env.ADMIN_API_KEY = 'test-api-key-long';
    process.env.CVM_BASE_URL = 'https://dados.cvm.gov.br/dados';
    process.env.CVM_IPE_SYNC_YEARS = '2';
    process.env.CVM_FINANCIAL_SYNC_YEARS = '5';
    process.env.CVM_MIN_TEMP_FREE_BYTES = '0';
  });

  it('discovers CAD once and five annual files for each document dataset', async () => {
    const { CvmHttpSource } = await import('./cvm-http-source.js');
    const files = await new CvmHttpSource().discover(['CAD', 'IPE', 'DFP', 'ITR']);
    expect(files).toHaveLength(13);
    expect(files.filter((file) => file.dataset === 'CAD')).toHaveLength(1);
    expect(files.filter((file) => file.dataset === 'IPE')).toHaveLength(2);
    expect(files.filter((file) => file.dataset === 'DFP')).toHaveLength(5);
    expect(files.filter((file) => file.dataset === 'ITR')).toHaveLength(5);
    expect(files.every((file) => file.url.startsWith('https://dados.cvm.gov.br/dados/'))).toBe(true);
  });

  it('uses remote validators and skips the body on 304', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, {
      status: 304,
      headers: { etag: '"v2"', 'last-modified': 'Wed, 12 Aug 2026 12:00:00 GMT' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { CvmHttpSource } = await import('./cvm-http-source.js');
    const result = await new CvmHttpSource().fetch(
      { dataset: 'CAD', externalId: 'cad.csv', url: 'https://example.test/cad.csv' },
      { etag: '"v1"', lastModified: 'Tue, 11 Aug 2026 12:00:00 GMT' },
    );
    expect(result.status).toBe('not-modified');
    expect(fetchMock).toHaveBeenCalledWith('https://example.test/cad.csv', expect.objectContaining({
      headers: { 'if-none-match': '"v1"', 'if-modified-since': 'Tue, 11 Aug 2026 12:00:00 GMT' },
    }));
    vi.unstubAllGlobals();
  });});
