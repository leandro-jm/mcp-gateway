# ADR-031: Efeito das tools e aprovação humana

- Status: aceito
- Data: 2026-12-07
- Depende de: ADR-003, ADR-016, ADR-021, ADR-022, ADR-025
- Revisa: ADR-022 (token de confirmação)

## Contexto
A spec MCP trata as annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) como **dicas** para o modelo e para o cliente: o cliente deve considerá-las não confiáveis, e a autorização de verdade fica no servidor. A mesma spec recomenda que sempre haja um humano capaz de negar uma invocação (tools, "Security Considerations"). O OWASP Top 10 para LLM chama a falta disso de *Excessive Agency* (LLM06).

O gateway já aplica a política no servidor, com default deny. Mesmo assim, duas lacunas ficaram:

1. **O risco de uma tool vem só do método HTTP.**
   - `annotationsFor` (`openapi-toolgen`) marca só `DELETE` como destrutivo. `POST /pagamentos`, `POST /emails` e `POST /colaboradores/{id}/desligar` saem como escrita comum, e um allow genérico `*` libera essas tools.
   - A regra "tool destrutiva exige allow explícito" (ADR-003, T7) depende de `destructiveHint`, o mesmo campo que é dica para o modelo.
   - O owner não tem como corrigir a classificação: não há override de annotations.
   - No drift, uma tool que passa a ser destrutiva continua `enabled`, porque `annotations_changed` não é breaking.
2. **Só um caso tem aprovação humana.**
   - A confirmação do ADR-022 exige uma view `plan` e um cliente 2026-07-28 com UI.
   - Clientes 2025 e clientes sem UI (CLI, agentes headless) executam qualquer tool permitida.
   - O roteador (ADR-025) nega o "confirm" sem UI, mas vem desligado por padrão e depende de um provedor externo.
   - O token do ADR-022 também não é preso aos argumentos, e o nonce de uso único fica em memória por réplica.

## Decisão

### 1. Efeito da tool (classificação do servidor)
Toda tool passa a ter um **efeito**, que é dado do servidor e não dica:

| Efeito | Significado | Annotations derivadas |
|---|---|---|
| `read` | Só leitura | `readOnlyHint: true` |
| `write` | Altera dados, reversível | `readOnlyHint: false` |
| `external` | Sai do sistema: envia e-mail, SMS, notificação, publica | `readOnlyHint: false`, `openWorldHint: true` |
| `destructive` | Apaga, cancela, encerra; difícil de desfazer | `readOnlyHint: false`, `destructiveHint: true` |
| `financial` | Move dinheiro: paga, transfere, estorna, fecha folha | `readOnlyHint: false`, `destructiveHint: true`, `openWorldHint: true` |

- A severidade segue a ordem da tabela. `external`, `destructive` e `financial` são **de alto risco**.
- As annotations publicadas no `tools/list` passam a ser **derivadas do efeito efetivo**. O `idempotentHint` gerado (`PUT`) é preservado.
- **Geração** (`effectFor`, pacote puro), em ordem de precedência:
  1. extensão `x-mcp-effect` na operação da spec;
  2. `GET`/`HEAD` → `read`;
  3. heurística por verbo no `operationId` e nos segmentos literais do path, em en, pt e es (por exemplo `pay`, `pagamento`, `transfer`, `estorno`, `folha` → `financial`; `send`, `enviar`, `notify`, `email` → `external`; `delete`, `excluir`, `cancel`, `desligar`, `revoke` → `destructive`);
  4. `DELETE` → `destructive`;
  5. senão, `write`.

  Quando há palavras de categorias diferentes, vence a mais severa. A origem fica registrada em `effect_source`: `spec`, `heuristic` ou `method`.
- **Override:**
  - O efeito pode ser sobrescrito em `overrides.effect`. O crawler nunca apaga o override.
  - O owner só pode **subir** a severidade. Baixar (inclusive remover um override que sobe) exige `gateway-admin`, porque o efeito governa a política.
- **Manual tools:** recebem `effect`. As `annotations` legadas do corpo são convertidas em efeito. Como hoje, só `gateway-admin` define o efeito explicitamente; os demais herdam do método.
- **Compostas:** o efeito é o mais severo entre os passos.
- **Drift:** `effect_changed` é **breaking quando a severidade sobe**. A tool volta a `disabled`, e as compostas que dependem dela são invalidadas pela cascata que já existe. Quando a severidade cai, é `changed`.
- **Migração:**
  - A migration `0027_tool_effect` preenche o efeito a partir das annotations atuais.
  - Ela também zera o `spec_hash` das tools `openapi`. Na próxima varredura, o crawler reclassifica essas tools em silêncio, como na `0013`.
  - A reclassificação só pode deixar o acesso mais restrito.

### 2. Consumidores do efeito
- **Política:**
  - A regra "exige allow explícito" passa a valer para todo efeito de alto risco, não só para `destructiveHint`.
  - Um allow cobre uma tool de alto risco quando:
    - nomeia a tool, ou é um padrão com prefixo literal de 3 ou mais caracteres; ou
    - é o seletor `effect:<efeito>` do mesmo efeito; ou
    - é `annotation:destructiveHint` (compatibilidade), que cobre `destructive` e `financial`.
  - O motivo da negação continua `destructive_requires_explicit_allow`.
  - O seletor novo `effect:<efeito>` casa por efeito. `annotation:<hint>` continua casando pelas annotations derivadas.
- **Frase de efeito, busca e catálogo do Composer:** usam o efeito, com frases próprias para `external` e `financial`.
- **Roteador (ADR-025):** o escopo `destructive` do gate passa a cobrir todo efeito de alto risco.
- **Playground e dry-run sem escrita:** só para `read`.

### 3. Regra `require_approval`
- **Efeito de regra novo**, ao lado de `allow` e `deny`: `require_approval`.
  - Ele **nunca concede acesso**.
  - Quando a chamada já foi permitida e uma regra `require_approval` se aplica (sujeito, padrão de tool, janela de horário e `args`), a decisão sai com a obrigação `approval`.
  - Assim, "todo pagamento acima de R$ 1.000 exige aprovação" é uma regra só: tool `effect:financial`, sujeito `*`, condição em `args`.
- **Configuração** em `conditions.approval`:
  ```json
  { "approval": { "approver": "self" }, "args": [{ "path": "valor", "op": "gt", "value": 1000 }] }
  { "approval": { "approver": "role", "role": "rh-gestor", "ttlSec": 7200 } }
  ```
  - `approver: self` (padrão): o próprio humano em nome de quem o agente age.
  - `approver: role`: quatro olhos. Quem aprova tem a role e **não pode ser quem pediu**.
  - `ttlSec`: validade do pedido, de 60 a 86400, padrão 3600.
- **Várias regras:** quando mais de uma se aplica, vale a mais estrita (`role` vence `self`). Empates são desfeitos por prioridade e especificidade.
- **Falha fechada:** condições ilegíveis aplicam a obrigação.
- **Modo `list`:** a regra não esconde a tool.

### 4. Execução
O estágio `approval` fica depois de `authz` e antes do gate do roteador e do upstream. A obrigação é satisfeita, em ordem, por:

1. **Confirmação na view (ADR-022)**, só quando o aprovador é `self`. Agora o token é preso também ao hash canônico dos argumentos, e o nonce de uso único fica no Redis (`SET NX` com TTL), valendo para todas as réplicas.
2. **Pedido aprovado na fila.**
   - Vale um pedido `approved`, não expirado, com o mesmo vínculo: tenant, sujeito, tool, versão da tool e hash dos argumentos.
   - Ele é consumido de forma atômica e vale **uma** execução.
   - O agente só repete a mesma chamada. Não há id a passar, e por isso funciona em qualquer cliente das duas eras.

Sem nenhum dos dois:

- **Aprovador `self` e principal `service`** (sem humano por trás): nega com `approval_unavailable`.
- **Senão:** cria o pedido `pending`, ou reaproveita o que já existe com o mesmo vínculo.
  - O agente recebe um erro de tool localizado com o link `PUBLIC_URL/approvals/<id>`, a validade e a instrução de pedir a aprovação ao usuário e repetir a chamada.
  - Há um teto de pedidos pendentes por sujeito (setting `approvals.maxPendingPerSubject`, padrão 20).
- **Pedido rejeitado ou expirado com o mesmo vínculo:** gera mensagem própria. A próxima chamada abre um pedido novo.

**Estado para o cliente (adendo 2026-12):**
- Todo erro `APPROVAL_REQUIRED` leva o estado também em `_meta["io.github.leandro-jm.mcp-gateway/approval"]`: `{ status, approvalId?, url?, expiresAt?, subscribe? }`. É o mesmo objeto de `details` no texto do erro.
  - `status` vale `pending`, `rejected`, `expired` ou `unavailable`.
  - `subscribe` só aparece quando o cliente pode esperar a decisão pelo evento do ADR-032.
- **Motivo:** um host de chat precisa mostrar o cartão de aprovação (link, validade, "tentar de novo") sem interpretar o texto que o modelo lê, que é localizado e pode mudar. O `_meta` não entra no contexto do modelo, como no ADR-022.
- **Contrato:** a chave e os campos são estáveis. Campos novos só entram como opcionais. Nunca há argumentos, prévia ou nota de decisão.

**Compostas:**
- Se algum passo **pode** exigir aprovação (avaliação em modo `list`), a obrigação sobe para a composta, presa aos argumentos dela, com o aprovador mais estrito.
- Os passos rodam com a aprovação concedida.
- Um passo que exija aprovação sem essa cobertura é negado (falha fechada).

**Playground e dry-run:** a pessoa logada na Admin UI (token `session`) que chama em nome próprio satisfaz o aprovador `self` (`via: interactive`). Simular outro sujeito, ou chamar com token `api`, não conta como aprovação. No playground, aprovador `role` cria pedido normalmente; no dry-run, a chamada é negada, porque ele executa os passos fora do executor.

**Replay de depuração:** não tem canal de aprovação; a chamada que exige aprovação é negada.

**Roteador:** a aprovação humana concedida conta como a confirmação que um resultado `confirm` do gate de risco pede (`human_confirmed`), como a confirmação do ADR-022. Um `deny` do gate continua valendo (revisão de segurança 2026-12).

### 5. Pedidos de aprovação
- **Tabela `approval_requests`**, por tenant. Guarda tool, versão, sujeito, cliente, regra, aprovador, hash dos argumentos, status, quem decidiu e quando, validade e os `callId` de origem e de consumo.
  - Os status são `pending`, `approved`, `rejected`, `expired` e `consumed`.
- **Prévia dos argumentos** para quem aprova:
  - redigida pelas regras de PII do tenant (`redactForLog`);
  - limitada a 8 KB;
  - cifrada com a data key do tenant, AAD `approval:<tenant>:<id>`.
  - Ela é apagada na rejeição, no uso da aprovação ou na expiração. As linhas são removidas após 30 dias.
- **Admin API:**
  - `GET /approvals`, `GET /approvals/:id`, `POST /approvals/:id/approve` e `POST /approvals/:id/reject`.
  - **Decidir exige token `session`**, isto é, login humano na Admin UI. Tokens `api` e `oauth` não decidem, para que um agente não se aprove sozinho.
  - Toda decisão é auditada.
- **Admin UI:** página **Aprovações** com os argumentos, a tool, o efeito, o cliente e a validade, e um contador de pendentes no menu. O link devolvido ao agente é `ADMIN_UI_URL/approvals/<id>` (sem `ADMIN_UI_URL`, vale `PUBLIC_URL`).
  - **Quem só aprova também entra na Admin UI** (revisão de 2026-12-07). Até aqui, `GET /me` exigia `gateway-admin` ou `tool-owner`, e a pessoa por trás de um agente (papel `agent`) não conseguia entrar para decidir um pedido `self`. `GET /me` e `PATCH /me` passam a aceitar qualquer usuário autenticado. Para quem não administra nem é owner, a UI mostra só Aprovações e Tokens. As demais rotas da Admin API continuam com a checagem de papel de cada uma, então isso não amplia acesso.
- **Notificação por webhook (`approval.requested`):** fica como evolução. Os webhooks de hoje são entregues pelo crawler e assinados por evento de drift. Com o contador da Admin UI e o link que o agente entrega ao usuário, o fluxo já funciona sem isso.

### 6. Telemetria
- O `CallEvent` ganha `approval`:
  ```ts
  { required: true; outcome: 'approved' | 'pending' | 'rejected' | 'expired' | 'unavailable'; via?: 'ui' | 'queue' | 'interactive'; requestId?: string }
  ```
  Não carrega argumentos nem texto livre, e fica na coluna `call_events.approval`.
- A auditoria registra os motivos `approval_required`, `approval_rejected`, `approval_expired` e `approval_unavailable`.
- Métrica nova: `mcp_approvals_total{outcome}`.

### 7. Fora do escopo
- **Elicitation (`inputRequired`, ADR-021).** A resposta vem do cliente, que pode estar automatizado. Fica para uma revisão futura.
- **Notificação por webhook.**
- **Aprovação em lote.**

## Consequências
- **Mudança de comportamento:** depois da reclassificação, tools `external` e `financial` deixam de ser cobertas por allow genérico (`*`, `rh_*` com prefixo curto). O tenant precisa de um allow explícito, que o assistente de publicação já sugere a partir do motivo `destructive_requires_explicit_allow`.
- **Drift:** uma tool que sobe de severidade volta a `disabled`, assim como as compostas que dependem dela.
- **Opt-in:** a aprovação humana só existe com regra `require_approval`. Sem regras, o comportamento de execução é o de hoje.
- **Fluxo em clientes sem UI:** o fluxo tem duas chamadas (pedido e repetição). O agente precisa repetir os mesmos argumentos, e argumentos diferentes abrem outro pedido.
- **Risco aceito:** a aprovação é presa ao hash dos argumentos, não ao estado do upstream. Se o recurso mudar entre a aprovação e a execução, a chamada aprovada ainda roda. A validade curta limita esse risco.
