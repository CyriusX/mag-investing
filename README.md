# MAG Financial — CVM First

Backend modular para ingestão oficial da CVM. A API e o worker compartilham a base de código, mas executam em processos separados.

## Escopo inicial

- `CAD`: catálogo completo de companhias abertas.
- `IPE`: comunicados e documentos periódicos/eventuais oficiais.
- `DFP`: demonstrações financeiras anuais.
- `ITR`: informações financeiras trimestrais.

Os dados são obtidos diretamente de `dados.cvm.gov.br`. Artefatos brutos são preservados por checksum antes da normalização. PostgreSQL guarda o modelo canônico; Redis/BullMQ executa filas, retries e locking. Os parsers suportam CSV Windows-1252 separado por ponto e vírgula e os ZIPs oficiais com demonstrações individuais e consolidadas.

## Política de histórico

- CAD: snapshot atual.
- IPE: dois anos por padrão (`CVM_IPE_SYNC_YEARS`).
- DFP e ITR: cinco anos por padrão (`CVM_FINANCIAL_SYNC_YEARS`).

O IPE usa escrita em lote: novos documentos são inseridos em blocos, versões existentes são comparadas antes de atualizar e reprocessamentos não executam um upsert por linha.

## Arquitetura

O projeto segue DDD e SOLID. `catalog`, `regulatory` e `platform` são bounded contexts. A CVM é um adapter do contexto regulatório e não define o modelo público da API.

## Desenvolvimento

1. Copie `.env.example` para `.env` e troque `ADMIN_API_KEY`.
2. Execute `docker compose up -d`.
3. Execute `npm install`.
4. Execute `npm run prisma:generate` e `npm run prisma:migrate -- --name initial`.
5. Em terminais separados, execute `npm run dev:api` e `npm run dev:worker`.

Dispare uma sincronização:

```bash
curl -X POST http://localhost:3000/internal/integrations/cvm/sync \
  -H "content-type: application/json" \
  -H "x-api-key: change-me-now" \
  -d '{"datasets":["CAD","IPE","DFP","ITR"]}'
```

Para reprocessar artefatos cujo checksum já foi concluído, envie também `"force": true`. O reprocessamento continua idempotente no modelo canônico.

Backfill controlado:

```bash
curl -X POST http://localhost:3000/internal/integrations/cvm/backfill \
  -H "content-type: application/json" \
  -H "x-api-key: change-me-now" \
  -d '{"throughYear":2026,"force":false}'
```

O endpoint cria um job BullMQ independente para cada alvo `dataset/ano` (`CAD/current`, dois IPE e dez DFP/ITR). Cada arquivo possui retry, estado e identificação próprios. Consulte um job com `GET /internal/integrations/cvm/jobs/:id`.

O endpoint retorna `202`, `jobId` e `correlationId`. Downloads grandes nunca são executados no request HTTP.

## Testes

`pnpm test` executa os testes unitários. `pnpm test:e2e` sobe PostgreSQL e Redis isolados, aplica as migrations de produção, gera fixtures CAD/IPE, processa a fila BullMQ duas vezes e confirma idempotência. Os containers E2E usam o projeto Docker `mag-investing-e2e` e são removidos ao final; o ambiente de desenvolvimento não é afetado.

Consultas públicas:

- `GET /v1/regulatory/issuers?q=petrobras`
- `GET /v1/regulatory/issuers/:id/documents`
- `GET /v1/regulatory/documents/latest`
- `GET /v1/regulatory/documents/:id`
- `GET /v1/regulatory/issuers/:id/financial-statements?kind=ITR&statementType=DRE&from=2025-01-01`

Nos fatos financeiros, `amount` preserva o valor publicado e `scale` informa a escala da CVM (`1` ou `1000`). O consumidor deve interpretar o valor monetário como `amount × scale`.

## Observação sobre “notícias”

IPE representa divulgações oficiais de companhias (por exemplo, fatos relevantes, comunicados e atas). Notícias editoriais exigirão um provedor de notícias separado, somente após o Gate CVM.

## MCP para a inteligência artificial

O servidor MCP usa Streamable HTTP stateless em `POST /mcp` e exige `Authorization: Bearer <MCP_SERVICE_TOKEN>`. Essa credencial é separada da chave administrativa de ingestão.

Tools disponíveis:

- `resolve_issuer`: recebe nome, razão social, CNPJ ou código CVM e retorna candidatos tipados com indicação `exact`/`partial`.
- `get_regulatory_report`: recebe o UUID de um emissor e retorna DTO consolidado com cobertura, frescor, divulgações IPE, série DFP/ITR, fontes e warnings.

O relatório entrega `value` já calculado como `reportedAmount × scale`. A IA deve preservar warnings e citar `sourceUrl` para afirmações factuais materiais. O E2E instancia um cliente MCP real e chama as duas tools.

### Atualizações e notificações

O processo `mag-worker` registra as agendas e também consome as sincronizações incrementais do ano corrente e as verificações semanais do ano anterior. Validadores HTTP evitam downloads quando a CVM retorna `304`; checksum preserva a idempotência como fallback.

- `GET /v1/regulatory/notifications`: eventos oficiais paginados por cursor.
- `GET /internal/integrations/cvm/files`: estado de verificação, download e processamento por arquivo.
- `get_notifications`: tool MCP para novas divulgações, revisões e períodos financeiros. Aceita filtros por emissor/tipo, `since`, cursor e limite; a IA deve citar `sourceUrl` e não apresentar esses eventos como notícias editoriais ou cotações.
## Mercado B3 — COTAHIST

O contexto `market` ingere arquivos anuais oficiais COTAHIST em jobs BullMQ separados. Os preços são históricos, não são tempo real e não são ajustados por inflação, dividendos ou outros eventos corporativos.

Solicite um backfill controlado:

```bash
curl -X POST http://localhost:3000/internal/integrations/b3/cotahist/backfill \
  -H "content-type: application/json" \
  -H "x-api-key: change-me-now" \
  -d '{"fromYear":2024,"toYear":2025,"force":false}'
```

Consulte o job em `GET /internal/integrations/b3/jobs/:id` e o estado dos arquivos em `GET /internal/integrations/b3/files`.

Tools MCP de mercado: `resolve_financial_entity`, `get_asset`, `get_asset_history`, `get_asset_performance` e `compare_assets`. Todas consultam somente o PostgreSQL previamente sincronizado e devolvem fonte, cobertura e warnings.

O arquivo anual do ano corrente não é agendado automaticamente porque sua disponibilidade não deve ser presumida. A sincronização incremental será adicionada após a validação do artefato oficial correspondente.