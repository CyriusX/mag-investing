import { marketDateSchema, marketAssetSchema, marketResolveSchema, marketHistorySchema, marketPerformanceSchema, marketComparisonSchema } from '../../contexts/market/public/market-dtos.js';
import type { RequestHandler } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { getRegulatoryReport, resolveIssuer } from '../../contexts/regulatory/public/regulatory-report.js';
import { issuerCandidateSchema, regulatoryReportSchema } from '../../contexts/regulatory/public/regulatory-dtos.js';
import { env } from '../../shared/config/env.js';
import { getNotifications } from '../../contexts/regulatory/public/regulatory-notifications.js';
import { notificationsResultSchema, regulatoryEventTypeSchema } from '../../contexts/regulatory/public/regulatory-notification-dtos.js';
import { compareAssets, getAsset, getAssetHistory, getAssetPerformance, periodRange, resolveFinancialEntity } from '../../contexts/market/public/market-queries.js';

export const requireMcpToken: RequestHandler = (req, res, next) => {
  if (req.header('authorization') !== `Bearer ${env.MCP_SERVICE_TOKEN}`) { res.status(401).json({ error: 'unauthorized' }); return; }
  next();
};

export function createMagMcpServer() {
  const server = new McpServer({ name: 'mag-financial-cvm', version: '0.1.0' });
  server.registerTool('resolve_issuer', {
    title: 'Resolve CVM issuer',
    description: 'Find Brazilian public companies by name, trade name, CNPJ or CVM code. Use this before requesting a report when the issuer UUID is unknown.',
    inputSchema: { query: z.string().min(2), limit: z.number().int().min(1).max(20).default(10) },
    outputSchema: { candidates: z.array(issuerCandidateSchema) },
  }, async ({ query, limit }) => {
    const candidates = await resolveIssuer(query, limit);
    return { content: [{ type: 'text', text: JSON.stringify(candidates) }], structuredContent: { candidates } };
  });
  server.registerTool('get_regulatory_report', {
    title: 'Get deterministic CVM report',
    description: 'Return official IPE disclosures and deterministic DFP/ITR financial facts for one resolved issuer. Always preserve warnings and cite sourceUrl in the user-facing answer.',
    inputSchema: { issuerId: z.string().uuid() },
    outputSchema: { report: regulatoryReportSchema },
  }, async ({ issuerId }) => {
    const report = await getRegulatoryReport(issuerId);
    if (!report) return { isError: true, content: [{ type: 'text', text: `Issuer not found: ${issuerId}` }] };
    const validated = regulatoryReportSchema.parse(report);
    return { content: [{ type: 'text', text: JSON.stringify(validated) }], structuredContent: { report: validated } };
  });
  server.registerTool('get_notifications', {
    title: 'Get new official CVM notifications',
    description: 'Return paginated official CVM events detected after ingestion. Use for new/revised disclosures and new financial periods. These are official disclosures, not editorial news or market prices. Preserve warnings and cite sourceUrl.',
    inputSchema: {
      issuerIds: z.array(z.string().uuid()).max(100).optional(),
      types: z.array(regulatoryEventTypeSchema).max(6).optional(),
      since: z.string().datetime().optional(),
      cursor: z.string().min(1).optional(),
      limit: z.number().int().min(1).max(100).default(50),
    },
    outputSchema: { result: notificationsResultSchema },
  }, async ({ issuerIds, types, since, cursor, limit }) => {
    const result = notificationsResultSchema.parse(await getNotifications({ issuerIds, types, since: since ? new Date(since) : undefined, cursor, limit }));
    return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: { result } };
  });
  const dateSchema = marketDateSchema;
  const asDate = (value: string) => new Date(`${value}T00:00:00.000Z`);
  const response = (result: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(result) }], structuredContent: { result } });
  server.registerTool('resolve_financial_entity', {
    title: 'Resolve a B3 financial entity', description: 'Resolve ticker, ISIN, company name or alias to persisted B3 instruments. Prices are historical and unadjusted.',
    inputSchema: { query: z.string().min(2), limit: z.number().int().min(1).max(20).default(10) }, outputSchema: { result: marketResolveSchema },
  }, async ({ query, limit }) => response(await resolveFinancialEntity(query, limit)));
  server.registerTool('get_asset', {
    title: 'Get B3 instrument metadata', description: 'Return identity, market and historical coverage for a persisted B3 instrument.',
    inputSchema: { asset: z.string().min(1) }, outputSchema: { result: marketAssetSchema },
  }, async ({ asset }) => { const result = await getAsset(asset); return result ? response(result) : { isError: true, content: [{ type: 'text', text: `Asset not found: ${asset}` }] }; });
  server.registerTool('get_asset_history', {
    title: 'Get historical B3 prices', description: 'Return persisted daily COTAHIST prices. Data is not real-time and is not adjusted for corporate actions.',
    inputSchema: { asset: z.string().min(1), from: dateSchema, to: dateSchema, limit: z.number().int().min(1).max(1000).default(500) }, outputSchema: { result: marketHistorySchema },
  }, async ({ asset, from, to, limit }) => { const result = await getAssetHistory(asset, asDate(from), asDate(to), limit); return result ? response(result) : { isError: true, content: [{ type: 'text', text: `Asset not found: ${asset}` }] }; });
  server.registerTool('get_asset_performance', {
    title: 'Get unadjusted asset performance', description: 'Calculate unadjusted closing-price variation over 30d, 90d, 1y or year-to-date.',
    inputSchema: { asset: z.string().min(1), period: z.enum(['30d', '90d', '1y', 'ytd']) }, outputSchema: { result: marketPerformanceSchema },
  }, async ({ asset, period }) => { const range = periodRange(period); const result = await getAssetPerformance(asset, range.from, range.to); return result ? response(result) : { isError: true, content: [{ type: 'text', text: `Asset not found: ${asset}` }] }; });
  server.registerTool('compare_assets', {
    title: 'Compare unadjusted B3 asset performance', description: 'Compare persisted, unadjusted closing-price variation for two to ten B3 instruments.',
    inputSchema: { assets: z.array(z.string().min(1)).min(2).max(10), period: z.enum(['30d', '90d', '1y', 'ytd']) }, outputSchema: { result: marketComparisonSchema },
  }, async ({ assets, period }) => { const range = periodRange(period); return response(await compareAssets(assets, range.from, range.to)); });
  return server;
}

export const handleMcp: RequestHandler = async (req, res, next) => {
  const server = createMagMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    next(error);
  } finally {
    res.once('close', () => void server.close());
  }
};
