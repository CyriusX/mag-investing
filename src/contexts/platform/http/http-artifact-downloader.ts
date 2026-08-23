import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm, statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

export type ArtifactValidators = { etag?: string | null; lastModified?: string | null };
export type DownloadedArtifact = {
  status: 'downloaded'; path: string; checksum: string; sizeBytes: number; contentType: string | null;
  etag: string | null; lastModified: string | null; contentLength: number | null; cleanup(): Promise<void>;
};
export type NotModifiedArtifact = {
  status: 'not-modified'; etag: string | null; lastModified: string | null; contentLength: number | null;
};
export type HttpArtifactResult = DownloadedArtifact | NotModifiedArtifact;
export type HttpArtifactLimits = {
  label: string; temporaryPrefix: string; connectionTimeoutMs: number; downloadTimeoutMs: number;
  maxDownloadBytes: number; minTemporaryFreeBytes: number;
};

const contentLength = (value: string | null) => {
  if (!value) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

export class HttpArtifactDownloader {
  constructor(private readonly limits: HttpArtifactLimits) {}

  async fetch(url: string, validators: ArtifactValidators = {}): Promise<HttpArtifactResult> {
    const disk = await statfs(tmpdir());
    const freeBytes = Number(disk.bavail) * Number(disk.bsize);
    if (freeBytes < this.limits.minTemporaryFreeBytes) throw new Error(`Insufficient temporary disk space: ${freeBytes} bytes free`);
    const directory = await mkdtemp(join(tmpdir(), this.limits.temporaryPrefix));
    const artifactPath = join(directory, `${randomUUID()}.artifact`);
    const controller = new AbortController();
    let timeout = setTimeout(() => controller.abort(new Error(`${this.limits.label} connection timeout`)), this.limits.connectionTimeoutMs);
    try {
      const headers: Record<string, string> = {};
      if (validators.etag) headers['if-none-match'] = validators.etag;
      if (validators.lastModified) headers['if-modified-since'] = validators.lastModified;
      const response = await fetch(url, { signal: controller.signal, headers });
      const metadata = { etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified'), contentLength: contentLength(response.headers.get('content-length')) };
      if (response.status === 304) { await rm(directory, { recursive: true, force: true }); return { status: 'not-modified', ...metadata }; }
      clearTimeout(timeout);
      timeout = setTimeout(() => controller.abort(new Error(`${this.limits.label} download timeout`)), this.limits.downloadTimeoutMs);
      if (!response.ok) throw new Error(`${this.limits.label} download failed: ${response.status} ${url}`);
      if (!response.body) throw new Error(`${this.limits.label} download returned no body: ${url}`);
      if ((metadata.contentLength ?? 0) > this.limits.maxDownloadBytes) throw new Error(`${this.limits.label} download exceeds ${this.limits.maxDownloadBytes} bytes`);
      const hash = createHash('sha256'); let sizeBytes = 0;
      const guard = new Transform({ transform: (chunk: Buffer, _encoding, callback) => {
        sizeBytes += chunk.length;
        if (sizeBytes > this.limits.maxDownloadBytes) { callback(new Error(`${this.limits.label} download exceeds ${this.limits.maxDownloadBytes} bytes`)); return; }
        hash.update(chunk); callback(null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body as NodeReadableStream), guard, createWriteStream(artifactPath, { flags: 'wx' }));
      if (metadata.contentLength !== null && sizeBytes !== metadata.contentLength) throw new Error(`${this.limits.label} download size mismatch: expected ${metadata.contentLength}, received ${sizeBytes}`);
      return { status: 'downloaded', path: artifactPath, checksum: hash.digest('hex'), sizeBytes, contentType: response.headers.get('content-type'), ...metadata, cleanup: () => rm(directory, { recursive: true, force: true }) };
    } catch (error) { await rm(directory, { recursive: true, force: true }); throw error; }
    finally { clearTimeout(timeout); }
  }
}
