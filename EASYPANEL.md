# Deploy no EasyPanel

Use o mesmo repositório em dois serviços App: `Dockerfile.api` para a API e `Dockerfile.worker` para o worker, além dos serviços gerenciados PostgreSQL e Redis.

## 1. Serviços de dados

Crie um PostgreSQL e um Redis dentro do mesmo projeto do EasyPanel. Não publique as portas desses serviços na internet. Copie as URLs internas fornecidas pelo painel para `DATABASE_URL` e `REDIS_URL`.

## 2. App `mag-api`

- Fonte: repositório Git do projeto.
- Método de build: Dockerfile.
- Caminho: `Dockerfile.api`.
- Proxy port: `3000`.
- Domínio: o domínio público usado pela IA.
- Health check: `/health/ready`.
- `RUN_MIGRATIONS=true` na primeira implantação; depois pode permanecer `true`, pois `prisma migrate deploy` é idempotente.
- Memória sugerida: 384–512 MB.

## 3. App `mag-worker`

- Mesma fonte, usando `Dockerfile.worker`.
- Sem domínio e sem porta pública.
- `RUN_MIGRATIONS=false`.
- Uma réplica.
- Memória sugerida: 1 GB.
- Monte um volume persistente em `/data/raw`.
- Monte um volume com espaço suficiente em `/tmp` ou garanta pelo menos o maior valor entre `CVM_MIN_TEMP_FREE_BYTES` e `B3_MIN_TEMP_FREE_BYTES` no armazenamento efêmero.

## 4. Variáveis compartilhadas

```env
NODE_ENV=production
PORT=3000
DATABASE_URL=postgresql://...
REDIS_URL=redis://...
ADMIN_API_KEY=...
MCP_SERVICE_TOKEN=...
RAW_STORAGE_PATH=/data/raw
CVM_REQUEST_TIMEOUT_MS=30000
CVM_DOWNLOAD_TIMEOUT_MS=600000
CVM_MAX_DOWNLOAD_BYTES=750000000
CVM_MAX_UNCOMPRESSED_BYTES=5000000000
CVM_MAX_ZIP_ENTRIES=200
CVM_MIN_TEMP_FREE_BYTES=1000000000
CVM_IPE_SYNC_YEARS=2
CVM_FINANCIAL_SYNC_YEARS=5
CVM_WORKER_CONCURRENCY=1
B3_COTAHIST_BASE_URL=https://bvmf.bmfbovespa.com.br/InstDados/SerHist
B3_REQUEST_TIMEOUT_MS=30000
B3_DOWNLOAD_TIMEOUT_MS=600000
B3_MAX_DOWNLOAD_BYTES=1500000000
B3_MAX_UNCOMPRESSED_BYTES=8000000000
B3_MIN_TEMP_FREE_BYTES=2000000000
B3_WORKER_CONCURRENCY=1
BULLMQ_COMPLETED_RETENTION=500
BULLMQ_FAILED_RETENTION=1000
MCP_RATE_LIMIT_PER_MINUTE=120
```

Use valores diferentes e fortes para `ADMIN_API_KEY` e `MCP_SERVICE_TOKEN`. O token MCP é entregue apenas ao serviço da inteligência artificial.

## 5. Ordem e validação

1. Publique PostgreSQL e Redis.
2. Crie e valide um snapshot/backup do PostgreSQL antes da migration que consolida identidades B3.
3. Publique `mag-api` com migrações habilitadas. Se a migration falhar, não inicie API/worker: restaure o snapshot e investigue a colisão reportada.
4. Confirme `https://SEU_DOMINIO/health/ready`.
5. Publique `mag-worker` com uma réplica.
6. Valide uma sincronização CVM pequena e confira `/internal/integrations/cvm/runs`.
7. Solicite somente o COTAHIST de 2025 como primeiro backfill B3, usando o exemplo do README com `fromYear` e `toYear` iguais a `2025`.
8. Acompanhe cada `jobId` em `/internal/integrations/b3/jobs/:id` e confirme o arquivo em `/internal/integrations/b3/files` como `PROCESSED`, sem erros consecutivos.
9. Pelo MCP autenticado, valide `resolve_financial_entity` e `get_asset_history` para `PETR4`, depois `compare_assets` para `PETR4` e `VALE3`. Confirme cobertura contínua, fonte B3, `realtime=false` e warnings de preços não ajustados.
10. Monitore memória, espaço em `/tmp` e `/data/raw`, duração do job, filas BullMQ e métricas antes de ampliar o backfill para outros anos.

Reserve ao menos 5 GB livres no primeiro piloto anual. O artefato de 2025 tem aproximadamente 89 MB compactado e 784 MB descompactado, além das cópias temporária e persistente e do crescimento do PostgreSQL.

Restrinja `/internal/*` e `/metrics` por rede, proxy ou autenticação adicional. O EasyPanel configura domínio e certificado HTTPS pela seção Domains & Proxy.

## 6. Agendas do worker

O próprio `mag-worker` registra e consome as agendas BullMQ; não existe um terceiro App. Configure no worker:

```env
CVM_SCHEDULE_TIMEZONE=America/Sao_Paulo
CVM_SCHEDULE_IPE=5 * * * *
CVM_SCHEDULE_CAD=0 3 * * *
CVM_SCHEDULE_FINANCIAL=15 3 * * *
CVM_SCHEDULE_PREVIOUS_YEAR=30 4 * * 0
```

O IPE do ano corrente roda a cada hora. CAD, DFP e ITR do ano corrente rodam diariamente. IPE, DFP e ITR do ano anterior rodam semanalmente para capturar correções tardias. O backfill mais antigo continua manual. Publique o worker somente depois que a API aplicar a migration e estiver saudável.
