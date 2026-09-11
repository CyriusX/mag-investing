import { describe, expect, it, vi } from 'vitest';
const findMany = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock('../../platform/database/prisma.js', () => ({ prisma: { issuer: { findMany } } }));
import { resolveIssuer } from './regulatory-report.js';
describe('issuer search', () => {
  it.each([['ABEV3', 'AMBEV'], ['PETR4', 'PETROBRAS'], ['VALE3', 'VALE']])('resolves %s without matching arbitrary CNPJ digits', async (query, name) => {
    await resolveIssuer(query);
    const filters = findMany.mock.lastCall![0].where.OR;
    expect(filters).toHaveLength(2); expect(filters[0].legalName.contains).toBe(name);
  });
  it('keeps numeric issuer identifier search', async () => {
    await resolveIssuer('12.345.678/0001-90');
    expect(findMany.mock.lastCall![0].where.OR[2]).toEqual({ cnpj: { contains: '12345678000190' } });
  });
});
