# Integração B3 Investidor

## 1. Autenticação da aplicação (implementação iniciada)
Cliente HTTPS com P12, validação TLS, timeout, limite de resposta e mensagens sem segredos. OAuth client_credentials com cache em memória, renovação antecipada, deduplicação de solicitações simultâneas e uma nova tentativa após 401. Não existe refresh token de investidor nesse fluxo.

Validação local: `pnpm build` e `node scripts/test-b3-investor.mjs`. O script explicitamente testa a conexão mesmo com a integração de produto desabilitada. Credenciais são lidas do .env; certificados nunca entram na imagem. Em containers futuros, montar secrets somente leitura e ajustar os caminhos.

## 2. Contratos oficiais e consentimento
Obter Swagger de Autorização Fintech, Posição, Negociação e Movimentação. Confirmar paginação, datas, limites, disponibilidade em certificação e mecanismo oficial para comprovar a identidade do investidor no retorno do opt-in. O HTML público do catálogo não expôs os contratos na pesquisa inicial.

Criar conexão vinculada a tenant e usuário autenticado, com estados pending, authorized e revoked, documento criptografado, datas de verificação e auditoria sem dados de carteira. Não aceitar CPF arbitrário enviado pelo modelo como prova de identidade. Um CPF autorizado para a fintech não comprova que pertence ao usuário que está conversando. Não marcar consentimento apenas por visitar a URL de retorno.

## 3. Carteira e negociações
Após identidade e autorização verificadas: consultas paginadas de posição, compras/vendas e movimentações, validação de resposta e normalização preservando fonte/data de referência. Tratar autorização revogada, limites, indisponibilidade e ausência de dados separadamente. Não prometer histórico completo antes de confirmar cobertura.

## 4. MAG e MCP
Control plane deriva identidade da sessão autenticada; backend autoriza cada consulta por tenant/usuário. Ferramentas de carteira não recebem CPF livre do modelo. Não disponibilizar ferramentas privadas antes de concluir isolamento e consentimento. Expor status de conexão e link de opt-in no painel, depois carteira e negociações.

## 5. Validação para liberar
Testar token expirado, concorrência, 401/403/429, revogação, identidade divergente, acesso entre tenants, paginação e dados D-1. Realizar teste ponta a ponta com investidor autorizado no ambiente correspondente. Notificações personalizadas ficam para a próxima fase.

Documentação: https://developers.b3.com.br/index.php?id=26&option=com_content&view=article e https://developers.b3.com.br/apis/api-area-do-investidor
