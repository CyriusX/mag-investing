# Validação COTAHIST real — 10/09/2026

Validação local isolada, sem mocks e sem acesso à produção.

Fluxo: POST /internal/integrations/b3/cotahist/backfill → BullMQ → B3CotahistSource → download oficial COTAHIST_A2026.ZIP → B3CotahistProcessor → PostgreSQL → cliente MCP via HTTP.

Resultados:
- POST: HTTP 202.
- Ingestão: COMPLETED, 1 arquivo processado, 0 registros rejeitados.
- 2.733.374 preços e 248.338 instrumentos persistidos.
- resolve_financial_entity, get_asset_history, get_asset_performance e compare_assets retornaram dados persistidos reais.
- PETR4 em 09/09/2026: fechamento 48,42 BRL.
- PETR4 no intervalo efetivo 11/08 a 09/09/2026: fechamento inicial 41,66; final 48,42; variação não ajustada 16,22659626%; 21 observações.
- Comparação também retornou VALE3 com 21 observações.

Limitações: valida o backend local, não o deploy nem o frontend de produção. Não comprova correção de todos os instrumentos/campos ou tratamento de revisões da fonte. A resolução de PETR4 também retorna variantes de ticker e sinaliza ambiguidade.

O primeiro teste ficou sem espaço no tmpfs de 1,9 GB do compose E2E. A repetição usou volume em disco e completou. O compose abaixo é exclusivo para testes e sobrescreve apenas o armazenamento do PostgreSQL.

Reprodução (não executar simultaneamente à suíte E2E):

```sh
pnpm install --frozen-lockfile
docker compose -p mag-investing-e2e -f docker-compose.e2e.yml -f docker-compose.b3-live.yml up -d --wait
node --import tsx scripts/test-b3-live.mjs
docker compose -p mag-investing-e2e -f docker-compose.e2e.yml -f docker-compose.b3-live.yml down --volumes
```

O script usa URLs e credenciais exclusivas dos serviços locais de teste, importa o ano corrente e mantém o arquivo bruto em um diretório temporário informado na saída. O intervalo de histórico consultado é setembro do ano corrente, conforme este piloto.
