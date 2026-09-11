import { request } from 'node:https';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const environments = {
  certification: { tenant: '4bee639f-5388-44c7-bbac-cb92a93911e6', scope: '0c991613-4c90-454d-8685-d466a47669cb/.default', host: 'apib3i-cert.b3.com.br' },
  production: { tenant: 'aa5ac705-873b-4afc-a29d-f0adb89ccf5c', scope: 'abae5dfa-65e6-47c1-82ec-a54a8a3213b9/.default', host: 'investidor.b3.com.br' },
} as const;

export const investorConfigSchema = z.object({
  B3_INVESTOR_ENVIRONMENT: z.enum(['certification', 'production']),
  B3_INVESTOR_CLIENT_ID: z.string().min(1),
  B3_INVESTOR_CLIENT_SECRET: z.string().min(1),
  B3_INVESTOR_P12_PATH: z.string().min(1),
  B3_INVESTOR_P12_PASSWORD: z.string().min(1),
});
type Config = z.infer<typeof investorConfigSchema>;
type Response = { status: number; body: unknown };
export type Transport = (url: URL, body?: string, token?: string) => Promise<Response>;

// Never include response bodies, URLs with investor documents, or TLS errors in logs.
function transportFor(config: Config): Transport {
  const pfx = readFileSync(config.B3_INVESTOR_P12_PATH);
  return (url, body, token) => new Promise((resolve, reject) => {
    const req = request(url, {
      method: body === undefined ? 'GET' : 'POST',
      pfx, passphrase: config.B3_INVESTOR_P12_PASSWORD,
      rejectUnauthorized: true,
      headers: { ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, res => {
      const chunks: Buffer[] = []; let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_048_576) req.destroy(new Error('response limit'));
        else chunks.push(chunk);
      });
      res.on('error', () => reject(new Error('B3 response interrupted')));
      res.on('end', () => {
        let parsed: unknown;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { parsed = null; }
        resolve({ status: res.statusCode ?? 0, body: parsed });
      });
    });
    const deadline = setTimeout(() => req.destroy(new Error('timeout')), 30_000);
    req.on('close', () => clearTimeout(deadline));
    req.on('error', () => reject(new Error('B3 transport failed; check certificate and connectivity')));
    req.end(body);
  });
}

export class B3InvestorClient {
  private cached?: { value: string; expiresAt: number };
  private pending?: Promise<string>;
  private readonly transport: Transport;
  constructor(private readonly config: Config, transport?: Transport, private readonly now = Date.now) {
    this.transport = transport ?? transportFor(config);
  }
  private token(): Promise<string> {
    if (this.cached && this.cached.expiresAt > this.now()) return Promise.resolve(this.cached.value);
    if (this.pending) return this.pending;
    this.pending = this.acquire().finally(() => { this.pending = undefined; });
    return this.pending;
  }
  private async acquire(): Promise<string> {
    const started = this.now();
    const environment = environments[this.config.B3_INVESTOR_ENVIRONMENT];
    const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: this.config.B3_INVESTOR_CLIENT_ID, client_secret: this.config.B3_INVESTOR_CLIENT_SECRET, scope: environment.scope }).toString();
    const result = await this.transport(new URL(`https://login.microsoftonline.com/${environment.tenant}/oauth2/v2.0/token`), body);
    if (result.status !== 200) throw new Error(`B3 authentication failed (HTTP ${result.status})`);
    const parsed = z.object({ access_token: z.string().min(1), token_type: z.string().regex(/^Bearer$/i), expires_in: z.coerce.number().positive() }).safeParse(result.body);
    if (!parsed.success) throw new Error('B3 returned an invalid token response');
    this.cached = { value: parsed.data.access_token, expiresAt: started + parsed.data.expires_in * 1000 - Math.min(60_000, parsed.data.expires_in * 100) };
    return this.cached.value;
  }
  async healthcheck(): Promise<{ ok: true; environment: Config['B3_INVESTOR_ENVIRONMENT'] }> {
    const url = new URL(`https://${environments[this.config.B3_INVESTOR_ENVIRONMENT].host}:2443/api/acesso/healthcheck`);
    await this.get(url, 'healthcheck');
    return { ok: true, environment: this.config.B3_INVESTOR_ENVIRONMENT };
  }
  private async get(url: URL, operation: string): Promise<unknown> {
    let used = await this.token();
    let response = await this.transport(url, undefined, used);
    if (response.status === 401) {
      if (this.cached?.value === used) this.cached = undefined;
      used = await this.token();
      response = await this.transport(url, undefined, used);
    }
    if (response.status < 200 || response.status >= 300) throw new Error(`B3 ${operation} failed (HTTP ${response.status})`);
    return response.body;
  }
  private apiUrl(path: string): URL {
    return new URL(`https://${environments[this.config.B3_INVESTOR_ENVIRONMENT].host}:2443${path}`);
  }
  // Internal adapter only: caller must independently verify document ownership.
  async authorization(document: string): Promise<{ authorized: boolean; authorizationDatetime?: string }> {
    if (!/^\d{11}(?:\d{3})?$/.test(document)) throw new Error('Invalid investor document');
    const url = this.apiUrl('/api/authorization-investor/v1/authorizations/investors');
    url.search = new URLSearchParams({ documentNumber: document, page: '1' }).toString();
    const parsed = z.object({ data: z.object({ authorizedInvestors: z.array(z.object({ documentNumber: z.string(), authorizationDatetime: z.iso.datetime({ offset: true }) })) }) }).safeParse(await this.get(url, 'authorization'));
    if (!parsed.success) throw new Error('Invalid B3 authorization response');
    if (parsed.data.data.authorizedInvestors.some(row => row.documentNumber !== document)) throw new Error('B3 investor identity mismatch');
    const match = parsed.data.data.authorizedInvestors[0];
    return match ? { authorized: true, authorizationDatetime: match.authorizationDatetime } : { authorized: false };
  }
  async equitiesPosition(document: string, from: string, to: string) {
    if (!z.iso.date().safeParse(from).success || !z.iso.date().safeParse(to).success || from > to) throw new Error('Invalid reference period');
    if (!(await this.authorization(document)).authorized) throw new Error('Investor authorization required');
    const url = this.apiUrl(`/api/position/v3/equities/investors/${document}`);
    const rows: Array<{ tickerSymbol: string; referenceDate: string; equitiesQuantity: number; closingPrice: number; updateValue: number; participantName: string; isin: string }> = [];
    for (let page = 1; page <= 100; page++) {
      url.search = new URLSearchParams({ referenceStartDate: from, referenceEndDate: to, page: String(page) }).toString();
      const parsed = z.object({
        data: z.object({ equitiesPositions: z.array(z.object({ documentNumber: z.string(), referenceDate: z.iso.date(), tickerSymbol: z.string().min(1), equitiesQuantity: z.number(), closingPrice: z.number(), updateValue: z.number(), participantName: z.string(), isin: z.string() })) }),
        Links: z.object({ self: z.string(), next: z.string().nullish() }),
      }).safeParse(await this.get(url, 'position'));
      if (!parsed.success) throw new Error('Invalid B3 position response');
      for (const row of parsed.data.data.equitiesPositions) {
        if (row.documentNumber !== document || row.referenceDate < from || row.referenceDate > to) throw new Error('B3 position scope mismatch');
        const { documentNumber: _document, ...position } = row;
        rows.push(position);
      }
      if (!parsed.data.Links.next) return { positions: rows, source: 'B3 Investidor', realtime: false, from, to };
      // Never follow provider URLs: validate page progression, construct our own URL.
      const next = new URL(parsed.data.Links.next, url);
      if (next.origin !== url.origin || next.pathname !== url.pathname || next.searchParams.get('page') !== String(page + 1) || next.searchParams.get('referenceStartDate') !== from || next.searchParams.get('referenceEndDate') !== to) throw new Error('Invalid B3 pagination');
    }
    throw new Error('B3 pagination limit exceeded; narrow reference period');
  }
}
