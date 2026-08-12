export const cvmDatasets = ['CAD', 'IPE', 'DFP', 'ITR'] as const;
export type CvmDataset = (typeof cvmDatasets)[number];
export type CvmBackfillTarget = { dataset: CvmDataset; year: number | 'current' };

export function buildCvmBackfillPlan(currentYear: number, ipeYears: number, financialYears: number): CvmBackfillTarget[] {
  const plan: CvmBackfillTarget[] = [{ dataset: 'CAD', year: 'current' }];
  for (let offset = 0; offset < ipeYears; offset++) plan.push({ dataset: 'IPE', year: currentYear - offset });
  for (let offset = 0; offset < financialYears; offset++) {
    const year = currentYear - offset;
    plan.push({ dataset: 'DFP', year }, { dataset: 'ITR', year });
  }
  return plan;
}

export function buildCvmIncrementalPlan(currentYear: number): CvmBackfillTarget[] {
  return [
    { dataset: 'CAD', year: 'current' },
    { dataset: 'IPE', year: currentYear },
    { dataset: 'DFP', year: currentYear },
    { dataset: 'ITR', year: currentYear },
  ];
}

export function cvmSourceFileFor(dataset: CvmDataset, year: number | 'current', baseUrl: string): SourceFile {
  if (dataset === 'CAD') {
    if (year !== 'current') throw new Error('CAD only supports the current snapshot');
    return { dataset, url: `${baseUrl}/CIA_ABERTA/CAD/DADOS/cad_cia_aberta.csv`, externalId: 'cad_cia_aberta.csv' };
  }
  if (typeof year !== 'number') throw new Error(`${dataset} requires a numeric year`);
  const slug = dataset.toLowerCase();
  return { dataset, year, url: `${baseUrl}/CIA_ABERTA/DOC/${dataset}/DADOS/${slug}_cia_aberta_${year}.zip`, externalId: `${slug}_cia_aberta_${year}.zip` };
}

export type SourceFile = {
  dataset: CvmDataset;
  year?: number;
  url: string;
  externalId: string;
};

export type FetchValidators = { etag?: string | null; lastModified?: string | null };
export type RemoteMetadata = { etag: string | null; lastModified: string | null; contentLength: number | null };

export interface RegulatorySource {
  discover(datasets: readonly CvmDataset[]): Promise<SourceFile[]>;
  fetch(file: SourceFile, validators?: FetchValidators): Promise<FetchResult>;
}

export type FetchResult = DownloadedArtifact | NotModifiedArtifact;

export type DownloadedArtifact = RemoteMetadata & {
  status: 'downloaded';
  path: string;
  checksum: string;
  sizeBytes: number;
  contentType: string | null;
  cleanup(): Promise<void>;
};

export type NotModifiedArtifact = RemoteMetadata & {
  status: 'not-modified';
};
