import type { ArtifactValidators, HttpArtifactResult } from '../../../../platform/http/http-artifact-downloader.js';

export type CotahistFile = { year: number; externalId: string; url: string };
export interface CotahistSource { fetch(file: CotahistFile, validators?: ArtifactValidators): Promise<HttpArtifactResult>; }

export function cotahistFileFor(year: number, baseUrl: string): CotahistFile {
  if (!Number.isInteger(year) || year < 1986 || year > new Date().getUTCFullYear()) throw new Error('COTAHIST year is outside the supported range');
  const externalId = `COTAHIST_A${year}.ZIP`;
  return { year, externalId, url: `${baseUrl.replace(/\/$/, '')}/${externalId}` };
}
