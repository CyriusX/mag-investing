# Operação em produção

## Arquitetura

A API e o worker executam em processos separados. PostgreSQL, Redis e os artefatos brutos usam volumes persistentes. Somente a porta HTTP da API é publicada.

O download é transmitido diretamente para um arquivo temporário enquanto o SHA-256 é calculado. O ZIP é lido do disco e seus CSVs são processados incrementalmente em lotes de 1.000 registros; nem o ZIP nem os CSVs completos são materializados na memória. O worker começa com concorrência `1` e limite de memória de 1 GB.

## Inicialização

Defina no ambiente, no mínimo:

- `POSTGRES_PASSWORD`: senha longa e exclusiva.
- `ADMIN_API_KEY`: chave dos endpoints internos, com pelo menos 12 caracteres.
- `MCP_SERVICE_TOKEN`: token exclusivo da IA, com pelo menos 16 caracteres.

Depois execute:

```bash
docker compose -f docker-compose.prod.yml up -d --build
```

O serviço `migrate` executa `prisma migrate deploy` antes da API e do worker.

## Verificação e observabilidade

- `GET /health/live`: processo HTTP ativo.
- `GET /health/ready`: PostgreSQL e Redis acessíveis.
- `GET /metrics`: métricas Prometheus de processo, MCP, última verificação CVM, falhas consecutivas e último evento regulatório detectado.
- `CVM_WORKER_CONCURRENCY`: concorrência do worker; mantenha `1` até medir memória com arquivos reais.
- `CVM_MAX_DOWNLOAD_BYTES`: tamanho máximo aceito para o artefato compactado.
- `CVM_REQUEST_TIMEOUT_MS`: prazo para conexão e recebimento dos cabeçalhos.
- `CVM_DOWNLOAD_TIMEOUT_MS`: prazo total para transmitir o corpo ao arquivo temporário.
- `CVM_MAX_UNCOMPRESSED_BYTES`: limite acumulado de dados extraídos, protegendo contra ZIP bombs.
- `CVM_MAX_ZIP_ENTRIES`: quantidade máxima de arquivos em um ZIP.
- `CVM_MIN_TEMP_FREE_BYTES`: espaço livre mínimo exigido antes de baixar.
- `MCP_RATE_LIMIT_PER_MINUTE`: limite MCP por IP.
- `BULLMQ_COMPLETED_RETENTION` e `BULLMQ_FAILED_RETENTION`: retenção de jobs no Redis.

Restrinja `/internal/*` e `/metrics` a uma rede privada ou proxy autenticado. Termine TLS no balanceador ou proxy reverso.

## Backup e recuperação

Faça backup periódico dos volumes `mag-postgres` e `mag-raw` e teste a restauração. O Redis guarda estado operacional de filas e não substitui o PostgreSQL.

Se houver mais de uma réplica do worker ou execução em hosts diferentes, implemente um adapter S3 compatível para `ObjectStorage`; um volume local compartilhado não deve ser presumido nesses ambientes.

## Sincronização incremental e notificações

O worker registra e consome jobs recorrentes no BullMQ. O worker envia `If-None-Match` e `If-Modified-Since` quando a origem fornece validadores; uma resposta `304` encerra a execução sem download. Quando a origem não suporta validação condicional, o checksum continua sendo o fallback idempotente.

Novas divulgações, revisões e períodos financeiros geram eventos globais apenas após a carga inicial do arquivo. O estado remoto pode ser auditado em `GET /internal/integrations/cvm/files`. Notícias editoriais não fazem parte deste serviço.


## Migração e rollback

Antes de publicar API e worker, faça backup do PostgreSQL e execute `prisma migrate deploy` uma única vez pela API/migrate. A migration adiciona tabelas e enum sem remover dados existentes.

Em caso de falha após a migration, interrompa o worker e reverta as imagens da API e do worker. As tabelas novas podem permanecer sem afetar a versão anterior. Não faça downgrade destrutivo do banco; remova as estruturas somente em uma janela de manutenção após confirmar que nenhum evento ou estado incremental precisa ser preservado.
