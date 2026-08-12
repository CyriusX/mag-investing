import type { SourceFile } from '../domain/datasets.js';

export type ProcessingResult = { read: number; normalized: number; rejected: number };
export type ProcessingOptions = { emitEvents: boolean };

export interface ArtifactProcessor {
  process(file: SourceFile, artifactPath: string, checksum: string, fetchedAt: Date, options: ProcessingOptions): Promise<ProcessingResult>;
}
