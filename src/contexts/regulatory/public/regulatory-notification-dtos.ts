import { z } from 'zod';

export const regulatoryEventTypes = ['ISSUER_NEW', 'ISSUER_STATUS_CHANGED', 'DISCLOSURE_NEW', 'DISCLOSURE_REVISED', 'FINANCIAL_PERIOD_NEW', 'FINANCIAL_PERIOD_REVISED'] as const;
export const regulatoryEventTypeSchema = z.enum(regulatoryEventTypes);

export const regulatoryNotificationSchema = z.object({
  id: z.string().uuid(),
  type: regulatoryEventTypeSchema,
  detectedAt: z.string(),
  publishedAt: z.string(),
  issuer: z.object({ id: z.string().uuid(), legalName: z.string(), tradeName: z.string().nullable(), cvmCode: z.string() }),
  title: z.string(),
  subject: z.string().nullable(),
  category: z.string().nullable(),
  sourceUrl: z.string().url(),
  revision: z.number().int().positive(),
});

export const notificationsResultSchema = z.object({
  notifications: z.array(regulatoryNotificationSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
  warnings: z.array(z.string()),
});
