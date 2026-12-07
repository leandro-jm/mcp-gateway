# Roteiro de demo: do tenant novo ao Playground

Duração: cerca de 15 minutos. Do zero até cinco demos no Playground, usando a API de RH de demonstração (`pnpm dev:upstream`).

Cada passo tem três partes: **Faça** (o que clicar), **Veja** (o que deve aparecer) e **Fale** (a mensagem para a plateia).

## 0. Antes de começar (fora do palco)

Suba tudo e deixe rodando:

```bash
pnpm dev:infra                                   # Postgres, Redis e MinIO
pnpm db:migrate && pnpm db:seed
pnpm dev                                         # gateway, porta 4000
pnpm dev:upstream                                # API de RH fake, porta 4010
pnpm --filter @mcp-gateway/crawler dev           # sem ele o crawl fica parado em "queued"
pnpm --filter @mcp-gateway/admin-ui dev          # Admin UI, porta 5180
```

Depois:

- Abra `http://localhost:5180` e entre como `admin`/`admin`, o admin da plataforma.
- Teste `curl http://localhost:4010/openapi.json`; deve devolver a spec.
- Se o tenant `acme` sobrou de um ensaio, remova-o em **Tenants**.
- Plano B: uma gravação de tela do ensaio, ou screenshots do Playground.

## 1. Criar o tenant (1 min)

**Faça**
1. Abra **Tenants** e clique em **Novo tenant**. Preencha o slug `acme` e o nome `ACME Ltda`, e salve.
2. Na linha do `acme`, clique em **Trocar para**.

**Veja**
- O tenant aparece como ativo, com o selo "atual".
- **Primeiros passos** mostra o checklist todo pendente e **Tools** está vazio.

**Fale**
> "Tenant é um espaço isolado. Fontes, tools, políticas, usuários e tokens nunca cruzam tenants, e cada consulta ao banco recebe o tenant de forma explícita."

Opcional: em **Usuários**, crie uma pessoa com o papel `owner` para mostrar a separação de papéis. Na demo, continue como admin.

## 2. Conectar a API (4 min)

Siga o menu **Primeiros passos**. Os checks ficam verdes sozinhos, o que é bom para mostrar o progresso.

### 2.1 Credencial
**Faça:** abra **Sources** e vá à aba **Credenciais**. Cole o JSON abaixo e clique em **Salvar credencial**.

```json
{ "name": "hr-demo-key", "type": "api_key",
  "config": { "in": "header", "name": "x-api-key", "value": "fake-api-key" } }
```

**Fale**
> "O segredo fica criptografado no gateway e não aparece de novo. O agente nunca vai vê-lo."

### 2.2 Importar e gerar as tools
**Faça**
1. Em **Sources**, clique em **Importar API**, escolha URL e informe `http://localhost:4010/openapi.json`. Clique em **Preview**.
2. Em **Destino**, preencha o nome `hr_demo`, a URL base `http://localhost:4010` e a credencial `hr-demo-key`.
3. Clique em **Importar e rodar crawl**.

**Veja**
- Em **Execuções de crawl**, o status passa por queued → running → succeeded.
- Em **Tools** aparece uma tool por operação, todas `disabled`.

**Fale**
> "Nenhuma linha de código na API. E repare: todas nascem desligadas."

### 2.3 Habilitar
**Faça:** em **Tools**, habilite estas três:
- `hr_demo_colaborador_get`
- `hr_demo_colaboradores_list`
- `hr_demo_escalas_list`

Os nomes seguem o padrão `<fonte>_<recurso>_<ação>`. Confira-os na lista depois do crawl.

**Fale**
> "A descrição é o que o agente lê para decidir quando usar a tool. Por isso alguém revisa antes de habilitar."

### 2.4 Políticas
**Faça:** em **Policies**, clique em **Nova regra** duas vezes e crie:

| # | Sujeito | Efeito | Tools | Condições |
|---|---|---|---|---|
| A | role `agent` | allow | `hr_demo_*` | (vazio) |
| B | role `gestor` | allow | `hr_demo_colaboradores_list` | `{ "args": ["args.unidade_id in claims.unidades"] }` |

A regra B é usada na demo 3. Crie as duas agora para não editar política no meio da demo.

## 3. Demos no Playground (8 min)

Abra **Playground**. O seletor de tools só lista as tools **habilitadas**.

### Demo 1: a primeira chamada e a PII (2 min)
**Faça**
- Tool: `hr_demo_colaborador_get`
- Argumentos: `{"id": "col-00001"}`
- Roles: `agent`
- Clique em **Executar**.

**Veja**
- Os selos mostram `allow`, `HTTP 200`, redações maiores que zero e a duração.
- O painel **Final** mostra CPF, PIS, e-mail e telefone mascarados, e o salário removido. Isso vem da política padrão do tenant, sem nenhuma regra de PII configurada.
- O painel **Bruta** mostra o JSON original da API. Só aparece porque você é admin.
- O **diff** destaca cada campo alterado.

**Fale**
> "Esquerda: o que o agente recebe. Direita: o que a API devolveu. A credencial foi injetada no caminho e não aparece em lugar nenhum. E o dado pessoal sai mascarado antes de chegar ao modelo."

### Demo 2: negar por padrão (1 min)
**Faça:** troque as roles para `estagiario` e execute de novo.

**Veja:** o selo `deny`, sem chamada à API.

**Fale**
> "Nenhuma regra cobre esse papel, então nada passa. O mesmo vale para uma tool habilitada sem política: ela continua inalcançável."

### Demo 3: regra por atributo, ou "cada gestor vê a sua unidade" (2 min)
**Faça**
- Tool: `hr_demo_colaboradores_list`
- Roles: `gestor`
- Claims: `{"unidades": ["uni-1"]}`
- Argumentos e resultado esperado:
  1. `{"unidade_id": "uni-1"}` → `allow`, com só colaboradores da `uni-1`.
  2. `{"unidade_id": "uni-2"}` → `deny`.
  3. `{}`, sem filtro → `deny`. Sem `unidade_id` a condição não é satisfeita.

**Fale**
> "A política compara o argumento da chamada com um atributo do token. Os claims vêm do usuário ou do OAuth. Não é só 'pode chamar a tool': é 'pode chamar com esses parâmetros'."

### Demo 4: resposta enxuta com projeção (2 min)
**Faça**
1. Roles `agent`, tool `hr_demo_colaboradores_list`, argumentos `{}`. Execute e anote o tamanho da resposta.
2. Em **Tools**, abra `hr_demo_colaboradores_list` e, na projeção, inclua:
   ```
   $.items[*].id
   $.items[*].nome
   $.items[*].cargo
   $.total
   ```
   Defina o máximo de itens como 5 e salve.
3. Volte ao Playground e execute de novo.

**Veja**
- O selo de bytes economizados aparece com um valor alto.
- O painel **Final** mostra 5 itens com 3 campos cada.
- O **diff** mostra todo o resto cortado.

**Fale**
> "Contexto é o recurso mais caro do agente. A API não mudou; o gateway entrega só o que a tarefa precisa. E menos dado também significa menos PII exposta."

### Demo 5: a trilha de auditoria (1 min)
**Faça:** abra **Chamadas**, ou o explorador de chamadas.

**Veja**
- As chamadas das demos aparecem com o endpoint `playground`.
- Cada uma traz a decisão (`allow` ou `deny`), a latência e as redações, sem payload.

**Fale**
> "Cada chamada gera um evento. Auditoria, métricas e traces derivam dele, e nenhum conteúdo da resposta fica guardado."

## 4. Fechamento (1 min)

- Recapitule os cinco princípios mostrados ao vivo: negar por padrão (demo 2), credencial invisível (demo 1), PII mascarada (demo 1), contexto enxuto (demo 4) e tudo auditado (demo 5).
- Gancho para a próxima parte: "Isso foi o Playground. O próximo passo é gerar um token em **Tokens** e conectar o Claude Code em `/mcp/omni`. A mesma política e a mesma máscara valem para o agente de verdade."

## Armadilhas conhecidas

| Sintoma | Causa | Saída |
|---|---|---|
| Crawl parado em `queued` | O worker do crawler não está rodando | `pnpm --filter @mcp-gateway/crawler dev` |
| A tool não aparece no Playground | Ela está `disabled` | Habilite em **Tools** |
| `deny` com roles `agent` | A regra A não foi criada ou o padrão de tools está errado | Teste em **Policies**, aba **Simulador** |
| Erro ao pôr `admin` nas roles | O Playground não aceita simular um admin | Use `agent`, `gestor` ou outro papel |
| Painel "Bruta" indisponível | O usuário logado não é admin | Faça a demo logado como admin |
| HTTP 401 vindo da API | A credencial não foi ligada à fonte na importação | Reimporte escolhendo `hr-demo-key` |
