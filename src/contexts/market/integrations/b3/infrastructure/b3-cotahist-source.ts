import { env } from '../../../../../shared/config/env.js';
import { HttpArtifactDownloader, type ArtifactValidators } from '../../../../platform/http/http-artifact-downloader.js';
import type { CotahistFile, CotahistSource } from '../domain/cotahist-files.js';

export class B3CotahistSource implements CotahistSource {
  private readonly downloader = new HttpArtifactDownloader({
    label: 'B3 COTAHIST', temporaryPrefix: 'mag-b3-', connectionTimeoutMs: env.B3_REQUEST_TIMEOUT_MS,
    downloadTimeoutMs: env.B3_DOWNLOAD_TIMEOUT_MS, maxDownloadBytes: env.B3_MAX_DOWNLOAD_BYTES,
    minTemporaryFreeBytes: env.B3_MIN_TEMP_FREE_BYTES,
  });

  fetch(file: CotahistFile, validators: ArtifactValidators = {}) {
    return this.downloader.fetch(file.url, validators);
  }
}
