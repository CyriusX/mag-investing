import type { SourceFile } from '../domain/datasets.js';

export type ProcessingResult = { read: number; normalized: number; rejected: number };

export interface ArtifactProcessor {
  process(file: SourceFile, artifactPath: string, checksum: string, fetchedAt: Date): Promise<ProcessingResult>;
}
