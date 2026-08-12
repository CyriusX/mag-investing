import type { Prisma, RegulatoryEventType } from '@prisma/client';
import { prisma } from '../../platform/database/prisma.js';

const encodeCursor = (detectedAt: Date, id: string) => Buffer.from(JSON.stringify({ detectedAt: detectedAt.toISOString(), id })).toString('base64url');
const decodeCursor = (cursor: string) => {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { detectedAt?: string; id?: string };
    if (!value.detectedAt || !value.id) throw new Error('invalid cursor');
    const detectedAt = new Date(value.detectedAt);
    if (Number.isNaN(detectedAt.getTime())) throw new Error('invalid cursor');
    return { detectedAt, id: value.id };
  } catch { throw new Error('Invalid notification cursor'); }
};

export type NotificationQuery = {
  issuerIds?: string[];
  types?: RegulatoryEventType[];
  since?: Date;
  cursor?: string;
  limit?: number;
};

export async function getNotifications(query: NotificationQuery) {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 100);
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const where: Prisma.RegulatoryEventWhereInput = {
    ...(query.issuerIds?.length ? { issuerId: { in: query.issuerIds } } : {}),
    ...(query.types?.length ? { type: { in: query.types } } : {}),
    ...(query.since ? { detectedAt: { gte: query.since } } : {}),
    ...(cursor ? { OR: [{ detectedAt: { lt: cursor.detectedAt } }, { detectedAt: cursor.detectedAt, id: { lt: cursor.id } }] } : {}),
  };
  const rows = await prisma.regulatoryEvent.findMany({
    where,
    take: limit + 1,
    orderBy: [{ detectedAt: 'desc' }, { id: 'desc' }],
    include: { issuer: { select: { id: true, legalName: true, tradeName: true, cvmCode: true } } },
  });
  const hasMore = rows.length > limit;
  const selected = rows.slice(0, limit);
  const last = selected.at(-1);
  return {
    notifications: selected.map((event) => ({
      id: event.id,
      type: event.type,
      detectedAt: event.detectedAt.toISOString(),
      publishedAt: event.publishedAt.toISOString(),
      issuer: event.issuer,
      title: event.title,
      subject: event.subject,
      category: event.category,
      sourceUrl: event.sourceUrl,
      revision: event.revision,
    })),
    nextCursor: hasMore && last ? encodeCursor(last.detectedAt, last.id) : null,
    hasMore,
    warnings: [] as string[],
  };
}
