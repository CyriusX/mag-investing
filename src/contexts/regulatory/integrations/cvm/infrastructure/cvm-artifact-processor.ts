import { createHash } from 'node:crypto';
import type { DocumentKind, Prisma } from '@prisma/client';
import unzipper from 'unzipper';
import { createReadStream } from 'node:fs';
import { Transform } from 'node:stream';
import { env } from '../../../../../shared/config/env.js';
import { prisma } from '../../../../platform/database/prisma.js';
import type { ArtifactProcessor, ProcessingOptions, ProcessingResult } from '../application/artifact-processor.js';
import type { SourceFile } from '../domain/datasets.js';
import { digits, required, streamCvmCsv, type CvmRow } from './cvm-csv.js';

const rowChecksum = (row: CvmRow) => createHash('sha256').update(JSON.stringify(row)).digest('hex');
const date = (value: string) => new Date(`${value}T00:00:00.000Z`);
const scale = (value: string | undefined) => value?.toUpperCase() === 'MIL' ? 1_000 : 1;
const chunks = <T>(items: readonly T[], size: number): T[][] => {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
};

export class CvmArtifactProcessor implements ArtifactProcessor {
  private readonly issuerIds = new Map<string, string>();

  async process(file: SourceFile, artifactPath: string, _checksum: string, fetchedAt: Date, options: ProcessingOptions): Promise<ProcessingResult> {
    if (file.dataset === 'CAD') return this.processCad(streamCvmCsv(createReadStream(artifactPath)));
    const directory = await unzipper.Open.file(artifactPath);
    if (directory.files.length > env.CVM_MAX_ZIP_ENTRIES) throw new Error(`ZIP contains more than ${env.CVM_MAX_ZIP_ENTRIES} entries`);
    const csvFiles = directory.files.filter((entry) => {
      if (entry.type !== 'File' || !entry.path.toLowerCase().endsWith('.csv')) return false;
      if (file.dataset === 'IPE') return true;
      return /_(BPA|BPP|DFC_MD|DFC_MI|DMPL|DRA|DRE|DVA)_(con|ind)_/i.test(entry.path);
    });
    let uncompressedBytes = 0;
    let total: ProcessingResult = { read: 0, normalized: 0, rejected: 0 };
    for (const entry of csvFiles) {
      const guard = new Transform({ transform(chunk: Buffer, _encoding, callback) {
        uncompressedBytes += chunk.length;
        if (uncompressedBytes > env.CVM_MAX_UNCOMPRESSED_BYTES) { callback(new Error(`ZIP expands beyond ${env.CVM_MAX_UNCOMPRESSED_BYTES} bytes`)); return; }
        callback(null, chunk);
      } });
      const csv = streamCvmCsv(entry.stream().pipe(guard));
      const result = file.dataset === 'IPE'
        ? await this.processIpe(csv, file, fetchedAt, options)
        : await this.processStatements(csv, entry.path, file, fetchedAt, options);
      total = { read: total.read + result.read, normalized: total.normalized + result.normalized, rejected: total.rejected + result.rejected };
    }
    return total;
  }

  private async processCad(rows: AsyncIterable<CvmRow>): Promise<ProcessingResult> {
    let read = 0;
    let normalized = 0;
    let rejected = 0;
    for await (const row of rows) {
      read++;
      try {
        const cvmCode = required(row, 'CD_CVM').replace(/^0+/, '') || '0';
        const issuer = await prisma.issuer.upsert({
          where: { cvmCode },
          create: { cvmCode, cnpj: digits(row.CNPJ_CIA), legalName: required(row, 'DENOM_SOCIAL'), tradeName: row.DENOM_COMERC || null, status: row.SIT || row.SIT_EMISSOR || null },
          update: { cnpj: digits(row.CNPJ_CIA), legalName: required(row, 'DENOM_SOCIAL'), tradeName: row.DENOM_COMERC || null, status: row.SIT || row.SIT_EMISSOR || null },
        });
        this.issuerIds.set(cvmCode, issuer.id);
        normalized++;
      } catch { rejected++; }
    }
    return { read, normalized, rejected };
  }

  private async processIpe(rows: AsyncIterable<CvmRow>, file: SourceFile, fetchedAt: Date, options: ProcessingOptions): Promise<ProcessingResult> {
    let read = 0; let normalized = 0; let rejected = 0;
    let batch: CvmRow[] = [];
    for await (const row of rows) {
      read++; batch.push(row);
      if (batch.length === 1_000) { const result = await this.processIpeBatch(batch, file, fetchedAt, options); normalized += result.normalized; rejected += result.rejected; batch = []; }
    }
    if (batch.length) { const result = await this.processIpeBatch(batch, file, fetchedAt, options); normalized += result.normalized; rejected += result.rejected; }
    return { read, normalized, rejected };
  }

  private async processIpeBatch(rows: CvmRow[], file: SourceFile, fetchedAt: Date, options: ProcessingOptions): Promise<ProcessingResult> {
    let rejected = 0;
    const issuerRows = new Map<string, CvmRow>();
    for (const row of rows) {
      const cvmCode = row.Codigo_CVM?.replace(/^0+/, '') || '0';
      if (row.Codigo_CVM && row.Nome_Companhia) issuerRows.set(cvmCode, row);
    }
    await this.primeIssuerCache(issuerRows, 'CNPJ_Companhia', 'Nome_Companhia');

    type PreparedIpe = { document: Prisma.RegulatoryDocumentCreateManyInput; checksum: string; version: number; payload: CvmRow };
    const prepared: PreparedIpe[] = [];
    for (const row of rows) {
      try {
        const cvmCode = required(row, 'Codigo_CVM').replace(/^0+/, '') || '0';
        const issuerId = this.issuerIds.get(cvmCode);
        if (!issuerId) throw new Error(`Issuer not resolved: ${cvmCode}`);
        const checksum = rowChecksum(row);
        const externalId = row.Protocolo_Entrega?.trim() || `natural:${checksum}`;
        const version = Number(row.Versao || 1);
        prepared.push({
          document: { issuerId, kind: 'IPE', externalId, category: [row.Categoria, row.Tipo, row.Especie].filter(Boolean).join(' / '), subject: row.Assunto || null, sourceUrl: required(row, 'Link_Download'), publishedAt: date(required(row, 'Data_Entrega')), fetchedAt, currentVersion: version },
          checksum,
          version,
          payload: row,
        });
      } catch { rejected++; }
    }

    const latestByExternalId = new Map<string, PreparedIpe>();
    for (const item of prepared) {
      const current = latestByExternalId.get(item.document.externalId);
      if (!current || item.version > current.version) latestByExternalId.set(item.document.externalId, item);
    }
    const existingDocuments = [];
    for (const externalIds of chunks([...latestByExternalId.keys()], 5_000)) {
      existingDocuments.push(...await prisma.regulatoryDocument.findMany({ where: { kind: 'IPE', externalId: { in: externalIds } }, select: { id: true, externalId: true, currentVersion: true } }));
    }
    const existingByExternalId = new Map(existingDocuments.map((document) => [document.externalId, document]));
    for (const batch of chunks([...latestByExternalId.values()], 1_000)) {
      await prisma.regulatoryDocument.createMany({ data: batch.map((item) => item.document), skipDuplicates: true });
    }

    const documents = [];
    for (const externalIds of chunks([...latestByExternalId.keys()], 5_000)) {
      documents.push(...await prisma.regulatoryDocument.findMany({ where: { kind: 'IPE', externalId: { in: externalIds } }, select: { id: true, externalId: true, currentVersion: true } }));
    }
    const documentByExternalId = new Map(documents.map((document) => [document.externalId, document]));
    const updates = [...latestByExternalId.values()].filter((item) => {
      const document = existingByExternalId.get(item.document.externalId);
      return document && item.version > document.currentVersion;
    });
    for (const batch of chunks(updates, 100)) {
      await prisma.$transaction(batch.map((item) => prisma.regulatoryDocument.update({
        where: { kind_externalId: { kind: 'IPE', externalId: item.document.externalId } },
        data: { ...item.document, kind: undefined, externalId: undefined },
      })));
    }

    const versions: Prisma.DocumentVersionCreateManyInput[] = [];
    for (const item of prepared) {
      const document = documentByExternalId.get(item.document.externalId);
      if (document) versions.push({ documentId: document.id, checksum: item.checksum, version: item.version, payload: item.payload });
    }
    for (const batch of chunks(versions, 1_000)) await prisma.documentVersion.createMany({ data: batch, skipDuplicates: true });

    if (options.emitEvents) {
      const events: Prisma.RegulatoryEventCreateManyInput[] = [];
      for (const item of latestByExternalId.values()) {
        const document = documentByExternalId.get(item.document.externalId);
        if (!document) continue;
        const previous = existingByExternalId.get(item.document.externalId);
        const type = previous ? (item.version > previous.currentVersion ? 'DISCLOSURE_REVISED' : null) : 'DISCLOSURE_NEW';
        if (!type) continue;
        events.push({
          type,
          dedupeKey: `${type}:IPE:${item.document.externalId}:${item.version}`,
          issuerId: String(item.document.issuerId),
          documentId: document.id,
          title: type === 'DISCLOSURE_NEW' ? 'Nova divulgação oficial' : 'Divulgação oficial revisada',
          subject: item.document.subject ?? null,
          category: item.document.category ?? null,
          sourceUrl: String(item.document.sourceUrl),
          publishedAt: item.document.publishedAt as Date,
          revision: item.version,
          metadata: { externalId: item.document.externalId, dataset: file.dataset },
        });
      }
      for (const batch of chunks(events, 1_000)) await prisma.regulatoryEvent.createMany({ data: batch, skipDuplicates: true });
    }
    return { read: rows.length, normalized: prepared.length, rejected };
  }

  private async processStatements(rows: AsyncIterable<CvmRow>, filename: string, file: SourceFile, fetchedAt: Date, options: ProcessingOptions): Promise<ProcessingResult> {
    let data: Prisma.FinancialStatementCreateManyInput[] = [];
    let read = 0; let rejected = 0;
    for await (const row of rows) {
      read++;
      try {
        const issuer = await this.resolveIssuer(required(row, 'CD_CVM').replace(/^0+/, '') || '0', row.CNPJ_CIA, required(row, 'DENOM_CIA'));
        const match = filename.match(/_(BPA|BPP|DFC_MD|DFC_MI|DMPL|DRA|DRE|DVA)_(con|ind)_/i)!;
        data.push({
          issuerId: issuer.id,
          kind: file.dataset as DocumentKind,
          referenceDate: date(row.DT_FIM_EXERC || required(row, 'DT_REFER')),
          statementType: `${match[1]!.toUpperCase()}${row.COLUNA_DF ? `:${row.COLUNA_DF}` : ''}`,
          accountCode: required(row, 'CD_CONTA'),
          accountName: required(row, 'DS_CONTA'),
          amount: required(row, 'VL_CONTA'),
          currency: row.MOEDA || 'REAL',
          scale: scale(row.ESCALA_MOEDA),
          consolidated: match[2]!.toLowerCase() === 'con',
          version: Number(row.VERSAO || 1),
          checksum: rowChecksum(row),
          sourceUrl: file.url,
          fetchedAt,
        });
      } catch { rejected++; }
      if (data.length === 1_000) { await this.persistStatements(data, file, options); data = []; }
    }
    if (data.length) await this.persistStatements(data, file, options);
    return { read, normalized: read - rejected, rejected };
  }

  private async persistStatements(data: Prisma.FinancialStatementCreateManyInput[], file: SourceFile, options: ProcessingOptions): Promise<void> {
    const periodKeys = new Map<string, { issuerId: string; referenceDate: Date; sourceUrl: string; maxVersion: number }>();
    for (const item of data) {
      const referenceDate = item.referenceDate as Date;
      const key = `${item.issuerId}:${item.kind}:${referenceDate.toISOString()}`;
      const current = periodKeys.get(key);
      const version = Number(item.version ?? 1);
      periodKeys.set(key, { issuerId: String(item.issuerId), referenceDate, sourceUrl: String(item.sourceUrl), maxVersion: Math.max(current?.maxVersion ?? 0, version) });
    }
    const issuerIds = [...new Set([...periodKeys.values()].map((item) => item.issuerId))];
    const referenceDates = [...new Map([...periodKeys.values()].map((item) => [item.referenceDate.toISOString(), item.referenceDate])).values()];
    const existing = options.emitEvents ? await prisma.financialStatement.findMany({
      where: { issuerId: { in: issuerIds }, kind: file.dataset as DocumentKind, referenceDate: { in: referenceDates } },
      select: { issuerId: true, kind: true, referenceDate: true, version: true },
    }) : [];
    const existingVersions = new Map<string, number>();
    for (const item of existing) {
      const key = `${item.issuerId}:${item.kind}:${item.referenceDate.toISOString()}`;
      existingVersions.set(key, Math.max(existingVersions.get(key) ?? 0, item.version));
    }
    await prisma.financialStatement.createMany({ data, skipDuplicates: true });
    if (!options.emitEvents) return;
    const issuerNames = new Map((await prisma.issuer.findMany({ where: { id: { in: issuerIds } }, select: { id: true, legalName: true } })).map((issuer) => [issuer.id, issuer.legalName]));
    const events: Prisma.RegulatoryEventCreateManyInput[] = [];
    for (const [key, period] of periodKeys) {
      const previousVersion = existingVersions.get(key);
      const type = previousVersion === undefined ? 'FINANCIAL_PERIOD_NEW' : (period.maxVersion > previousVersion ? 'FINANCIAL_PERIOD_REVISED' : null);
      if (!type) continue;
      events.push({
        type,
        dedupeKey: `${type}:${file.dataset}:${period.issuerId}:${period.referenceDate.toISOString()}:${period.maxVersion}`,
        issuerId: period.issuerId,
        title: type === 'FINANCIAL_PERIOD_NEW' ? `Novo período financeiro ${file.dataset}` : `Período financeiro revisado ${file.dataset}`,
        subject: issuerNames.get(period.issuerId) ?? null,
        category: file.dataset,
        sourceUrl: period.sourceUrl,
        publishedAt: period.referenceDate,
        revision: period.maxVersion,
        metadata: { dataset: file.dataset, referenceDate: period.referenceDate.toISOString() },
      });
    }
    if (events.length) await prisma.regulatoryEvent.createMany({ data: events, skipDuplicates: true });
  }
  private async resolveIssuer(cvmCode: string, cnpj: string | undefined, legalName: string) {
    const cached = this.issuerIds.get(cvmCode);
    if (cached) return { id: cached };
    const issuer = await prisma.issuer.upsert({ where: { cvmCode }, create: { cvmCode, cnpj: digits(cnpj), legalName }, update: { cnpj: digits(cnpj), legalName } });
    this.issuerIds.set(cvmCode, issuer.id);
    return issuer;
  }

  private async primeIssuerCache(rows: Map<string, CvmRow>, cnpjField: string, nameField: string): Promise<void> {
    const unresolved = [...rows.keys()].filter((cvmCode) => !this.issuerIds.has(cvmCode));
    for (const codes of chunks(unresolved, 5_000)) {
      const issuers = await prisma.issuer.findMany({ where: { cvmCode: { in: codes } }, select: { id: true, cvmCode: true } });
      for (const issuer of issuers) this.issuerIds.set(issuer.cvmCode, issuer.id);
    }
    for (const [cvmCode, row] of rows) {
      if (!this.issuerIds.has(cvmCode)) await this.resolveIssuer(cvmCode, row[cnpjField], required(row, nameField));
    }
  }
}
