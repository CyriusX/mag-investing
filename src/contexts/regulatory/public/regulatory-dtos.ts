import { z } from 'zod';

export const issuerCandidateSchema = z.object({
  id: z.string().uuid(), legalName: z.string(), tradeName: z.string().nullable(), cnpj: z.string().nullable(), cvmCode: z.string(), status: z.string().nullable(), confidence: z.enum(['exact', 'partial']),
});

const metricSchema = z.object({
  value: z.string(), reportedAmount: z.string(), scale: z.number().int(), currency: z.string(), accountCode: z.string(), accountName: z.string(), sourceUrl: z.string().url(),
});

export const regulatoryReportSchema = z.object({
  issuer: issuerCandidateSchema.omit({ confidence: true }),
  coverage: z.object({ financialFrom: z.string().nullable(), financialThrough: z.string().nullable(), disclosuresFrom: z.string().nullable(), disclosuresThrough: z.string().nullable() }),
  freshness: z.array(z.object({ dataset: z.enum(['CAD', 'IPE', 'DFP', 'ITR']), status: z.enum(['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED']), completedAt: z.string().nullable(), rejected: z.number().int() })),
  recentDisclosures: z.array(z.object({ id: z.string().uuid(), category: z.string().nullable(), subject: z.string().nullable(), sourceUrl: z.string().url(), publishedAt: z.string(), fetchedAt: z.string(), currentVersion: z.number().int() })),
  financialSeries: z.array(z.object({
    kind: z.enum(['DFP', 'ITR']), referenceDate: z.string(), version: z.number().int(), consolidated: z.boolean(), metrics: z.object({ revenue: metricSchema.optional(), netIncome: metricSchema.optional(), totalAssets: metricSchema.optional(), equity: metricSchema.optional(), cash: metricSchema.optional() }),
  })),
  warnings: z.array(z.string()),
  interpretationRules: z.object({ factsAreDeterministic: z.boolean(), valueDefinition: z.string(), disclosuresAreOfficialNotEditorialNews: z.boolean(), citationInstruction: z.string() }),
});

export type RegulatoryReportDto = z.infer<typeof regulatoryReportSchema>;
