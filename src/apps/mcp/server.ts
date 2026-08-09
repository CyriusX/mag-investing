import type { RequestHandler } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { getRegulatoryReport, resolveIssuer } from '../../contexts/regulatory/public/regulatory-report.js';
import { issuerCandidateSchema, regulatoryReportSchema } from '../../contexts/regulatory/public/regulatory-dtos.js';
import { env } from '../../shared/config/env.js';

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
