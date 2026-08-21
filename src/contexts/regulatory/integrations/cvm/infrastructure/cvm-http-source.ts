import { env } from '../../../../../shared/config/env.js';
import { HttpArtifactDownloader } from '../../../../platform/http/http-artifact-downloader.js';
import { cvmSourceFileFor, type CvmDataset, type FetchValidators, type RegulatorySource, type SourceFile } from '../domain/datasets.js';

const downloader = new HttpArtifactDownloader({
  label: 'CVM', temporaryPrefix: 'mag-cvm-', connectionTimeoutMs: env.CVM_REQUEST_TIMEOUT_MS,
  downloadTimeoutMs: env.CVM_DOWNLOAD_TIMEOUT_MS, maxDownloadBytes: env.CVM_MAX_DOWNLOAD_BYTES,
  minTemporaryFreeBytes: env.CVM_MIN_TEMP_FREE_BYTES,
});

export class CvmHttpSource implements RegulatorySource {
  async discover(datasets: readonly CvmDataset[]): Promise<SourceFile[]> {
    const current = new Date().getUTCFullYear();
    const files: SourceFile[] = [];
    for (const dataset of datasets) {
      if (dataset === 'CAD') { files.push(cvmSourceFileFor(dataset, 'current', env.CVM_BASE_URL)); continue; }
      const historyYears = dataset === 'IPE' ? env.CVM_IPE_SYNC_YEARS : env.CVM_FINANCIAL_SYNC_YEARS;
      files.push(...Array.from({ length: historyYears }, (_, index) => cvmSourceFileFor(dataset, current - index, env.CVM_BASE_URL)));
    }
    return files;
  }

  fetch(file: SourceFile, validators: FetchValidators = {}) {
    return downloader.fetch(file.url, validators);
  }
}
