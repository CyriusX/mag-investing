import { describe, it, expect, vi } from 'vitest';
import { B3InvestorClient, type Transport } from './b3-client.js';
const document = '00123456789';
const config = { B3_INVESTOR_ENVIRONMENT: 'certification' as const, B3_INVESTOR_CLIENT_ID: 'test', B3_INVESTOR_CLIENT_SECRET: 'test', B3_INVESTOR_P12_PATH: 'unused', B3_INVESTOR_P12_PASSWORD: 'unused' };
function setup(authorized = true, foreign = false, next?: string) {
  const transport = vi.fn<Transport>(async url => {
    if (url.hostname === 'login.microsoftonline.com') return { status: 200, body: { access_token: 'test', token_type: 'Bearer', expires_in: 3600 } };
    if (url.pathname.includes('authorizations')) return { status: 200, body: { data: { authorizedInvestors: authorized ? [{ documentNumber: document, authorizationDatetime: '2026-09-10T12:00:00Z' }] : [] } } };
    return { status: 200, body: { data: { equitiesPositions: [{ documentNumber: foreign ? '99999999999' : document, referenceDate: '2026-09-09', tickerSymbol: 'PETR4', equitiesQuantity: 10, closingPrice: 48, updateValue: 480, participantName: 'Fixture broker', isin: 'BRTEST' }] }, Links: { self: url.href, next } } };
  });
  return { client: new B3InvestorClient(config, transport), transport };
}
describe('B3 position boundary', () => {
  it('checks authorization and strips investor document', async () => {
    const { client } = setup();
    const result = await client.equitiesPosition(document, '2026-09-09', '2026-09-09');
    expect(result.positions[0]?.tickerSymbol).toBe('PETR4');
    expect(JSON.stringify(result)).not.toContain(document);
  });
  it('never requests position without consent', async () => {
    const { client, transport } = setup(false);
    await expect(client.equitiesPosition(document, '2026-09-09', '2026-09-09')).rejects.toThrow('authorization required');
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('rejects foreign investor rows', async () => {
    await expect(setup(true, true).client.equitiesPosition(document, '2026-09-09', '2026-09-09')).rejects.toThrow('scope mismatch');
  });
  it('does not follow untrusted pagination URLs', async () => {
    const { client, transport } = setup(true, false, 'https://example.com/steal?page=2');
    await expect(client.equitiesPosition(document, '2026-09-09', '2026-09-09')).rejects.toThrow('pagination');
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it('rejects invalid dates without requests', async () => {
    const { client, transport } = setup();
    await expect(client.equitiesPosition(document, '2026-02-30', '2026-09-09')).rejects.toThrow('period');
    expect(transport).not.toHaveBeenCalled();
  });
});
