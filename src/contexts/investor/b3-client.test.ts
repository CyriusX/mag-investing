import { describe, expect, it, vi } from 'vitest';
import { B3InvestorClient, type Transport } from './b3-client.js';
const config = { B3_INVESTOR_ENVIRONMENT: 'certification' as const, B3_INVESTOR_CLIENT_ID: 'test', B3_INVESTOR_CLIENT_SECRET: 'secret', B3_INVESTOR_P12_PATH: 'unused', B3_INVESTOR_P12_PASSWORD: 'test' };
const token = { status: 200, body: { access_token: 'token', token_type: 'Bearer', expires_in: 100 } };
describe('B3 application authentication', () => {
  it('shares concurrent token requests and renews before expiry', async () => {
    let now = 0;
    const transport = vi.fn<Transport>(async (url) => url.hostname === 'login.microsoftonline.com' ? token : { status: 200, body: null });
    const client = new B3InvestorClient(config, transport, () => now);
    await Promise.all([client.healthcheck(), client.healthcheck()]);
    expect(transport.mock.calls.filter(c => c[1])).toHaveLength(1);
    now = 91_000;
    await client.healthcheck();
    expect(transport.mock.calls.filter(c => c[1])).toHaveLength(2);
  });
  it('retries 401 once, without leaking upstream response', async () => {
    const transport = vi.fn<Transport>(async url => url.hostname === 'login.microsoftonline.com' ? token : { status: 401, body: { secret: 'do not reveal' } });
    await expect(new B3InvestorClient(config, transport).healthcheck()).rejects.toThrow('B3 healthcheck failed (HTTP 401)');
    expect(transport).toHaveBeenCalledTimes(4);
  });
  it('does not retry 403', async () => {
    const transport = vi.fn<Transport>(async url => url.hostname === 'login.microsoftonline.com' ? token : { status: 403, body: null });
    await expect(new B3InvestorClient(config, transport).healthcheck()).rejects.toThrow('HTTP 403');
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it('allows recovery after token acquisition fails', async () => {
    const transport = vi.fn<Transport>().mockResolvedValueOnce({ status: 400, body: 'secret' }).mockResolvedValueOnce(token).mockResolvedValueOnce({ status: 200, body: null });
    const client = new B3InvestorClient(config, transport);
    await expect(client.healthcheck()).rejects.toThrow('B3 authentication failed (HTTP 400)');
    await expect(client.healthcheck()).resolves.toEqual({ ok: true, environment: 'certification' });
  });
});
