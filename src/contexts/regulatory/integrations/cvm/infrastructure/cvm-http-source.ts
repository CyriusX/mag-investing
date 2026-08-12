import { env } from '../../../../../shared/config/env.js';
import { cvmSourceFileFor, type CvmDataset, type FetchValidators, type RegulatorySource, type SourceFile } from '../domain/datasets.js';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';

const parseContentLength = (value: string | null): number | null => {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

export class CvmHttpSource implements RegulatorySource {
  async discover(datasets: readonly CvmDataset[]): Promise<SourceFile[]> {
    const current = new Date().getUTCFullYear();
    const files: SourceFile[] = [];
    for (const dataset of datasets) {
      if (dataset === 'CAD') {
        files.push(cvmSourceFileFor(dataset, 'current', env.CVM_BASE_URL));
        continue;
      }
      const historyYears = dataset === 'IPE' ? env.CVM_IPE_SYNC_YEARS : env.CVM_FINANCIAL_SYNC_YEARS;
      const years = Array.from({ length: historyYears }, (_, index) => current - index);
      files.push(...years.map((year): SourceFile => cvmSourceFileFor(dataset, year, env.CVM_BASE_URL)));
    }
    return files;
  }

  async fetch(file: SourceFile, validators: FetchValidators = {}) {
    const disk = await statfs(tmpdir());
    const freeBytes = Number(disk.bavail) * Number(disk.bsize);
    if (freeBytes < env.CVM_MIN_TEMP_FREE_BYTES) throw new Error(`Insufficient temporary disk space: ${freeBytes} bytes free`);
    const directory = await mkdtemp(join(tmpdir(), 'mag-cvm-'));
    const artifactPath = join(directory, `${randomUUID()}.artifact`);
    const controller = new AbortController();
    let timeout = setTimeout(() => controller.abort(new Error('CVM connection timeout')), env.CVM_REQUEST_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {};
      if (validators.etag) headers['if-none-match'] = validators.etag;
      if (validators.lastModified) headers['if-modified-since'] = validators.lastModified;
      const response = await fetch(file.url, { signal: controller.signal, headers });
      const metadata = {
        etag: response.headers.get('etag'),
        lastModified: response.headers.get('last-modified'),
        contentLength: parseContentLength(response.headers.get('content-length')),
      };
      if (response.status === 304) {
        await rm(directory, { recursive: true, force: true });
        return { status: 'not-modified' as const, ...metadata };
      }
      clearTimeout(timeout);
      timeout = setTimeout(() => controller.abort(new Error('CVM download timeout')), env.CVM_DOWNLOAD_TIMEOUT_MS);
      if (!response.ok) throw new Error(`CVM download failed: ${response.status} ${file.url}`);
      if (!response.body) throw new Error(`CVM download returned no body: ${file.url}`);
      const declaredSize = metadata.contentLength ?? 0;
      if (declaredSize > env.CVM_MAX_DOWNLOAD_BYTES) throw new Error(`CVM download exceeds ${env.CVM_MAX_DOWNLOAD_BYTES} bytes`);
      const hash = createHash('sha256');
      let sizeBytes = 0;
      const guard = new Transform({ transform(chunk: Buffer, _encoding, callback) {
        sizeBytes += chunk.length;
        if (sizeBytes > env.CVM_MAX_DOWNLOAD_BYTES) { callback(new Error(`CVM download exceeds ${env.CVM_MAX_DOWNLOAD_BYTES} bytes`)); return; }
        hash.update(chunk); callback(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream), guard, createWriteStream(artifactPath, { flags: 'wx' }));
      return {
        status: 'downloaded' as const,
        path: artifactPath,
        checksum: hash.digest('hex'),
        sizeBytes,
        contentType: response.headers.get('content-type'),
        ...metadata,
        cleanup: () => rm(directory, { recursive: true, force: true }),
      };
    } catch (error) {
      await rm(directory, { recursive: true, force: true });
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
