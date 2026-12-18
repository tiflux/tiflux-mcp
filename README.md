# Tiflux MCP Server

Conecte **Claude**, **ChatGPT** e outros clientes de IA à sua conta Tiflux para abrir, atualizar e consultar tickets em seu nome — sem instalar nada. Servidor MCP (Model Context Protocol) hospedado em `https://mcp.tiflux.com`.

> **English:** this README is primarily in Portuguese (pt-BR). The full tool catalog ([Available Tools](#available-tools)) is in English, and local usage via `npx` is documented under [Avançado: execução local](#avançado-execução-local-sdk-via-npx).

## Pré-requisitos e modelo de uso

- **Licença API ativa** na sua conta Tiflux — é o único pré-requisito para usar o MCP.

**Como gerar sua chave de API:**

1. Acesse o Tiflux e faça login em [app.tiflux.com](https://app.tiflux.com/)
2. Clique na sua foto no canto superior direito → **Minha conta**
3. Abra a aba **Sessões**
4. Em **Sessões API**, clique em **"Gerar novo token de sessão"**
5. Copie a chave gerada — é ela que você vai usar para conectar

> [!IMPORTANT]
> Todas as ações feitas via MCP — abrir e movimentar tickets, responder, criar apontamentos etc. — são **registradas em nome do usuário dono da chave de API**. Para uso operacional no dia a dia, **cada pessoa da equipe deve ter sua própria licença API e sua própria chave**. Não compartilhe uma mesma chave entre vários usuários.

## Como conectar

O caminho recomendado é o **servidor hospedado** (`https://mcp.tiflux.com`): sempre atualizado, sem instalação e com autenticação segura via OAuth 2.0 ou chave de API.

### Claude (claude.ai — web)

1. Acesse [claude.ai](https://claude.ai) → **Configurações** → **Conectores**
2. Clique em **Adicionar conector personalizado**
3. Cole a URL do servidor:

   ```
   https://mcp.tiflux.com
   ```

   > ⚠️ Sem `/mcp` no final — o conector usa a URL raiz.

4. Clique em **Conectar** — a página de autorização do Tiflux abre automaticamente
5. Cole sua chave de API e clique em **Autorizar**

Pronto: por trás, a plataforma recebe um token OAuth 2.0 e o usa em todas as requisições seguintes — você não precisa manusear a chave novamente.

### ChatGPT (web)

1. Acesse **Configurações** → **Conectores** (ou, ao criar um GPT, **Adicionar** um conector)
2. Adicione um conector personalizado apontando para:

   ```
   https://mcp.tiflux.com
   ```

3. Conclua a autorização colando sua chave de API na página do Tiflux

> A disponibilidade de conectores MCP no ChatGPT depende do plano e do modo da sua conta.

### Claude Desktop

Mesmo fluxo do claude.ai: **Configurações** → **Conectores** → **Adicionar conector personalizado** → colar `https://mcp.tiflux.com` → **Conectar** → autorizar com a chave de API. Veja o passo a passo em [Claude (claude.ai — web)](#claude-claudeai--web).

### Claude Code

Adicione o servidor remoto com um único comando:

```bash
claude mcp add tiflux --transport http https://mcp.tiflux.com/mcp --header "x-tiflux-api-key:SUA_CHAVE" -s project
```

Ou configure manualmente em `.claude/settings.json` ou `~/.claude.json`:

```json
{
  "mcpServers": {
    "tiflux": {
      "type": "url",
      "url": "https://mcp.tiflux.com/mcp",
      "headers": {
        "x-tiflux-api-key": "SUA_CHAVE"
      }
    }
  }
}
```

> ⚠️ Aqui a URL **tem** `/mcp` no final (`https://mcp.tiflux.com/mcp`) — diferente do conector web, que usa a URL raiz.

Alternativa para cenários específicos: execução local via `npx` — veja [Avançado: execução local (SDK via npx)](#avançado-execução-local-sdk-via-npx).

### n8n

Use o node **MCP Client Tool** apontando para o servidor hospedado:

1. Adicione o node **MCP Client Tool** ao seu workflow
2. **Endpoint:** `https://mcp.tiflux.com/mcp` (transporte HTTP Streamable)
3. **Autenticação:** credencial do tipo **Header Auth** com nome `x-tiflux-api-key` e valor igual à sua chave de API

### Manus AI

1. Nas configurações do Manus, adicione um novo conector MCP — abre a tela **Configuração do MCP**
2. Preencha os campos:
   - **Nome do servidor:** `Tiflux`
   - **Tipo de transporte:** `HTTP`
   - **URL do servidor:**

     ```
     https://mcp.tiflux.com
     ```

3. Em **Cabeçalhos personalizados**, clique em **Adicionar cabeçalho personalizado** e preencha:
   - **Nome do cabeçalho:** `x-tiflux-api-key`
   - **Valor do cabeçalho:** sua chave de API
4. Clique em **Salvar** — use **Experimente** para testar a conexão

### Outros clientes MCP

Qualquer cliente MCP funciona com o servidor hospedado:

- **Cliente com transporte HTTP + headers:** URL `https://mcp.tiflux.com/mcp` + header `x-tiflux-api-key: SUA_CHAVE`
- **Cliente com suporte a OAuth 2.0 (conectores):** URL raiz `https://mcp.tiflux.com`

**Endpoints:**

| Endpoint | Método | Auth | Descrição |
|----------|--------|------|-----------|
| `/mcp` | GET | Não | Informações do servidor. Com `Accept: text/event-stream` responde `405` (o servidor não oferece stream SSE; toda a comunicação MCP é via POST). O alias `/` se comporta igual |
| `/mcp` | POST | Sim | Operações MCP |
| `/health` | GET | Não | Health check |
| `/.well-known/oauth-protected-resource` | GET | Não | Protected Resource Metadata (RFC 9728) — `resource` (`https://mcp.tiflux.com/mcp`), `authorization_servers` e `bearer_methods_supported`. A variante `/.well-known/oauth-protected-resource/mcp` devolve o mesmo conteúdo |
| `/.well-known/oauth-authorization-server` | GET | Não | Metadata do servidor de autorização OAuth 2.0 (RFC 8414) |

**Métodos de autenticação:**

| Método | Header | Quando usar |
|--------|--------|-------------|
| Chave de API (direta) | `x-tiflux-api-key: SUA_CHAVE` | Claude Code, n8n, Manus AI, scripts, SDK local |
| Bearer token (OAuth) | `Authorization: Bearer <token>` | Claude.ai, ChatGPT, conectores web |

**Versões do protocolo MCP:** o servidor hospedado negocia `protocolVersion` no handshake `initialize` — aceita e ecoa qualquer versão suportada pelo cliente entre `2024-11-05` e `2025-11-25` (a mais recente). Se o cliente pedir uma versão desconhecida ou não enviar `protocolVersion`, o servidor responde com a mais recente suportada; nenhuma versão de cliente é rejeitada. `MCP-Protocol-Version` é opcional em requisições subsequentes ao `initialize`.

**Comportamento HTTP do servidor hospedado:**

- **`ping`:** o método JSON-RPC `ping` é suportado e responde `result: {}` (em qualquer versão do protocolo), útil para keep-alive/health do lado do cliente.
- **Notificações** (ex: `notifications/initialized`): respondem **`202 Accepted`** sem corpo, conforme o transporte Streamable HTTP. Versões anteriores respondiam `204 No Content` — clientes que tratam qualquer `2xx` como sucesso não são afetados.
- **`401` sem credencial:** além do corpo JSON de erro, a resposta inclui o header `WWW-Authenticate: Bearer resource_metadata="https://mcp.tiflux.com/.well-known/oauth-protected-resource"`, que permite a clientes OAuth descobrirem o servidor de autorização automaticamente.

## Funcionalidades

- **Tickets**: criar, consultar, atualizar, fechar, cancelar, reabrir e listar tickets com filtros avançados — incluindo transferência de mesa, histórico de estágios e SLA; cumprimento de SLA (percentual de SLA de solução e de atendimento cumprido nos tickets fechados) do recorte, por responsável e por mesa, e total de solicitantes únicos, numa consulta (`list_tickets` com `group_by` `sla`, `responsible,sla`, `desk,sla` e `requestor`); contagem por canal de criação (WhatsApp, e-mail, web…) numa consulta (`list_tickets` com `group_by` `origin`); chats vinculados ao ticket e nome de quem o criou (`get_ticket`); relatório de avaliações de atendimento (CSAT) com comparação de período, também agrupado por atendente, cliente ou mesa numa consulta (`get_tickets_feedback_report` com `group_by`); valores extras cobrados do cliente, com faturado × a faturar (`list_ticket_extra_values`), custos internos da operação (`list_ticket_internal_costs`) e deslocamentos e caronas lançados no ticket, com os totais avulsos × contrato (`list_ticket_shift_entries`), somente leitura; agrupar um ticket em outro, com o agrupado cancelado (`merge_ticket`, irreversível)
- **Comunicações internas e respostas**: criar, listar, editar e excluir comunicações internas e respostas de tickets, com anexos (até 10 arquivos de 25MB cada); registrar resposta em nome do cliente (`create_client_answer`, só Administrador)
- **Apontamentos de horas**: criar, corrigir (`update_appointment`, com o antes e o depois do que mudou), excluir (`delete_appointment`, um por chamada, conferido antes pelo ID) e listar apontamentos de trabalho em tickets; listagem global por período com filtros server-side (`list_appointments_global`); relatório agregado de apoio N2 por técnico e mesa com totalizadores (`list_appointments_report`); pré-apontamentos (cronômetros em andamento) via `list_pre_appointments`; iniciar e pausar o cronômetro de apontamento do ticket, como o botão "Play apontamento" (`control_pre_appointment`, vale para o usuário autenticado). O detalhe de valorização mostra o aditivo do contrato (número, versão e modalidade).
- **Chats (WhatsApp)**: listar caixa de entrada/meus/em atendimento/arquivados, ler o conteúdo/mensagens de um chat (`list_chat_messages`, incluindo a transcrição já existente dos áudios e, com `include_image_transcription`, a descrição das imagens já descritas pelo Agente de IA ou pela triagem — sem gerar texto novo nem consumir créditos; exige acesso aos recursos de IA do TiFlux), transferir e vincular chats, enviar mensagens, finalizar e cancelar atendimentos (`cancel_chat` — sem ticket nem item de catálogo); relatório de avaliações de atendimento (CSAT) com comparação de período, também agrupado por atendente, cliente ou canal numa consulta (`get_chats_feedback_report` com `group_by`); chats atendidos por atendente no período (`get_chats_attended_by_attendant`)
- **Clientes**: CRUD completo — dados cadastrais, mesas e grupos técnicos vinculados, usuários do portal e permissões de e-mail; saúde da carteira com faixa por cliente (vermelho, amarelo, verde) e o motivo de cada faixa (`get_clients_health_report`); arquivos anexados ao cadastro do cliente, lista e detalhe com link temporário (`list_client_files`, `get_client_file`; só leitura)
- **Usuários/Agentes** (admin): criar, consultar e atualizar agentes/atendentes — incluindo licenças, grupo técnico por nome e ativar/inativar (requer chave de administrador); atualizar o próprio perfil — nome, ramal e telefone (`update_my_profile`; troca de e-mail bloqueada no MCP)
- **Solicitantes**: buscar, criar, atualizar, excluir (`delete_requestor`) e gerenciar solicitantes, com resolução automática de nome/e-mail ao abrir tickets
- **Mesas e catálogo**: explorar mesas, estágios, prioridades e itens de catálogo sem sair do chat; criar mesas de serviço (`create_desk` — a API não exclui mesas)
- **Campos personalizados**: descobrir entidades, campos e opções para preencher campos customizados corretamente; detalhe de um subcampo com as opções (`get_entity_field`); criar e editar a estrutura (grupos, subcampos e opções) diretamente via IA — sem exclusão na API v2, correções via `update_*` ou pelo portal
- **Base de conhecimento**: listar e criar artigos, com busca por título/tags e filtro por pasta
- **Contratos**: listar contratos da organização com filtros por cliente, tipo e status, distinguindo contratos de grupos de contrato (modalidade Compartilhado, linhas "· grupo"); detalhe de um grupo de contrato com seus contratos-membro via `get_contract_group`; consumo e saldo por ciclo de apuração de um contrato individual (`get_contract_usage`); histórico de aditivos de contrato ou grupo, com valor e início de cada aditivo anterior, inclusive os excluídos (`get_contract_history`); quadro de reajuste — contratos e grupos cujo aditivo vigente encerra até um mês, com os valores-base (`list_contract_readjustments`); lembretes de consumo múltiplos (um alerta por linha) em `get_contract`/`get_contract_group`. `get_contract` e `get_contract_group` também trazem avisos de vencimento/reajuste, deslocamentos ativos, anexos (link temporário) e se o contrato permite apontar. Edição de contratos Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto e Por atendimento — cadastro (Permitir apontar, renovação, nome, observações), faturamento (automático — com Asaas ativo, exige cadastro completo do cliente: endereço, CPF/CNPJ, e-mail financeiro e integração Asaas —, dias antes, em lote) e o aditivo vigente (dia de vencimento, descrição, valores) (`update_contract`, com `contract_id` ou, para grupo, `contract_group_id`), com prévia sem gravar do impacto nas parcelas (`preview_contract_billing`). **Contratos Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto e Por atendimento, e grupos de contrato (Compartilhado, com `contract_group_id`):** criar (`create_contract`, com cobrança antecipada ou postecipada, máximo de equipamentos e valor do equipamento adicional em Livre, franquia de atendimentos e valor do atendimento excedente em Por atendimento, crédito mensal, valor adicional mensal e valor da hora interna/externa/remota em Crédito, e itens — nome, quantidade, valor unitário — em SaaS/Produto), edição completa logo após criar (`update_contract_full`), cancelar e desfazer o cancelamento (`cancel_contract`, `delete_contract_rider`), excluir (`delete_contract`), aditivos — listar, detalhar, baixar o PDF, gerar, editar o último e excluir o mais recente informando qual (`list_contract_riders`, `get_contract_rider`, `get_contract_rider_pdf`, `create_contract_rider`, `update_contract_rider`, `delete_contract_rider`), avisos de vencimento/reajuste e deslocamentos (`create`/`update`/`delete_contract_notification`, `create`/`update`/`delete_contract_shift`), arquivos — listar, consultar e excluir (`list_contract_files`, `get_contract_file`, `delete_contract_file`) e reajuste em lote (`readjust_contracts`, com os itens do aditivo em SaaS/Produto); criar, listar e editar lembretes de consumo de contrato e de grupo de contrato (`list_consumption_reminders`, `create_consumption_reminder`, `update_consumption_reminder`). **Escrita de Compartilhado (grupo de contrato):** criar o grupo com subcontratos (`create_contract` com `subcontracts`), gerar/editar aditivo do grupo (crédito mensal, valor adicional e desconto valem para todos os subcontratos; valor da hora por subcontrato; início no dia 1; excluir aditivo de grupo e desfazer o cancelamento do grupo ficam no portal, porque a API só exclui "o último aditivo" sem ID), editar, edição completa, cancelar, excluir, prévia, reajuste em lote (`readjust_contracts` com `contract_groups`), avisos, deslocamentos e arquivos do grupo — todos com `contract_group_id` nas mesmas tools —, e incluir, remover (cancela na data de hoje) e liberar/bloquear apontamento por subcontrato (`create_contract_subcontract`, `delete_contract_subcontract`, `update_contract_subcontract`).
- **Recursos (Equipamentos)**: listar, criar e atualizar equipamentos/ativos de clientes; inventário de hardware resumido na listagem (CPU, RAM com slots ocupados/total, discos, antivírus, Windows Update, com alertas ⚠️) via `include_technical_info`; exibir detalhes completos de hardware e inventário de um recurso individual (processador, memória com velocidade, slots livres e cada pente — capacidade, velocidade, fabricante, part number —, discos, rede, SO, fabricante, campos personalizados) via `get_equipment`; consultar softwares instalados (inventário via agente); explorar grupos e tipos de recursos para montar fluxos de inventário de TI via IA
- **Pré-Tickets**: listar e criar pré-tickets (solicitações em estágio pré-triagem, ainda não convertidas em tickets), com suporte a anexos (até 10 arquivos de 25MB cada)
- **Integrações**: listar as integrações da conta (WhatsApp Cloud, Gupshup, Z-API, Conta Azul, Asaas, Jira, GitHub, OpenAI, centrais telefônicas) com ID, tipo, status e dados de configuração não sensíveis — chaves, tokens, senhas e credenciais nunca aparecem, e URLs saem sem usuário/senha e sem query string — para descobrir o `integration_id` antes de `send_message` (`list_integrations`)
- **Atividades agendadas**: listar os tickets que o TiFlux abre sozinho numa periodicidade, com a próxima execução, mesa, clientes, prioridade, responsável e item de catálogo (`list_recurrent_activities`; só leitura)
- **Templates de Mensagem**: listar templates HSM aprovados para WhatsApp via Gupshup (`list_gupshup_templates`) e WhatsApp Cloud/Meta (`list_whatsapp_cloud_templates`), para alimentar o fluxo de `send_message` com `template_id`
- **Faturamentos**: consultar o histórico de faturamentos da organização com filtros por período de emissão, vencimento, cliente (por ID ou nome), NFe, ticket, contrato ou grupo e situação, com a coluna dos contratos cobrados em cada fatura (`get_billings_history`); listar as parcelas (ciclos) de contratos e grupos e quais já foram cobradas (`list_billing_cycles`); e ver as parcelas de contrato ainda não faturadas, com o valor calculado (`list_pending_billings`, que não é o total a faturar da organização: avulsos, extras e deslocamentos ficam de fora); as três exigem permissão "Faturar serviços avulsos e contratos" e licença Tickets
- **Catálogo de serviços (CRUD)**: criar, listar, atualizar e remover catálogos, áreas e itens de catálogo nos três níveis da hierarquia (catálogo → área → item); remoção em cascata com contagem pre-flight informativa (não é gate: não há confirmação nem dry-run); resolução automática de nome em todos os níveis (`services_catalog_name`, `area_name`); requer role `service_catalogs_manage`
- **Estrutura da organização (somente leitura)**: consultar grupos de atendentes (mesas, clientes e usuários vinculados, expedientes e departamentos) e grupos de permissões (permissões concedidas, usuários membros com filtro por e-mail, e grupos de atendentes vinculados); requer as permissões "Gerenciar mesas de serviços" e "Gerenciar grupos de permissão"

O catálogo completo, com parâmetros e exemplos de cada ferramenta, está em [Available Tools](#available-tools) (em inglês).

## Configuração avançada

### Verbosidade das respostas

O servidor suporta dois modos de verbosidade para controlar o consumo de tokens:

| Modo | Descrição |
|------|-----------|
| `rich` | Saída completa em Markdown com emojis, rodapés e blocos de paginação detalhados (padrão) |
| `compact` | Saída enxuta, pensada para consumo por modelo: sem rodapé decorativo, sem emoji, sem negrito nem separadores de tabela; paginação em uma linha. Nas ferramentas de análise, os itens saem como linhas delimitadas por `\|` precedidas de uma linha-cabeçalho com os nomes das colunas. `get_ticket` mostra os prazos de SLA rotulados (`Resolução vence`, `Atendimento vence`, `Prazo do estágio`, `SLA pausado`) e omite equipamento, feedback, tempo de resolução e flags de baixo valor — hierarquia vira `Pai: #N \| Filhos: #A, #B` (só números), solicitante vira `Solicitante: <nome> <email>`, checklists apenas quando bloqueiam; descrições longas são truncadas |

> **`compact` remove formatação, nunca dado.** Itens pedidos explicitamente por parâmetro
> (`include_list`, `include_valorization`) são sempre renderizados, nos dois modos.
>
> **`compact` tira decoração, nunca dado analítico (desde a v2.81.0).** Nas listagens usadas em
> análise (tickets, chats, relatórios de avaliação e de apontamentos), datas (criação,
> fechamento/finalização, entrada na fila), duração, veredito de SLA, avaliação, responsável e
> última resposta aparecem **nos dois modos** sempre que a API os devolve. O `compact` encurta
> rótulo, emoji e quebra de linha, mas não remove esses campos. Ferramenta nova segue a mesma regra.

#### Contagem no cabeçalho das listagens (v2.81.0)

O cabeçalho de `list_inbox_chats`, `list_my_chats`, `list_in_attendance_chats`, `list_archived_chats`,
`list_clients`, `list_requestors`, `list_appointments` e `list_internal_communications` diz
`N de TOTAL` quando a API informa o total do filtro (header `X-Total-Items`) e `N nesta página`
quando não informa — ex.: `**Chats Arquivados** (20 de 5644)`. Antes dizia `(N encontrados)`, que era
o tamanho da página e parecia o total. O `list_tickets` não muda (`Tickets (N de T):`).

#### Formato dos valores em `compact`

> **⚠️ Mudança na v2.64.0 — atenção se você faz parse do texto `compact`.** Todas as datas do
> modo `compact` (em todas as ferramentas) trocaram o sufixo `Z` (UTC) por `-03:00` (horário de
> Brasília): `2026-11-13T01:10Z` passou a sair `2026-11-12T22:10-03:00` — mesmo instante, ainda
> ISO 8601, mas o dia e a hora no texto mudam. Os rótulos de SLA também mudaram: em `get_ticket`,
> `SLA expira: <data>` virou `Resolução vence` / `Atendimento vence` (com `no prazo`/`estourado`) /
> `Prazo do estágio` / `SLA pausado`; em `list_tickets`, cada linha ganhou `| resolução vence <data>`,
> `| atendimento vence <data>` (com ` (estourado)` quando o prazo já passou e estourou) e `| pausado`.
> Regex que esperam `Z` ou `SLA expira` precisam ser ajustados. O modo `rich` não mudou de formato.

Nas ferramentas de análise, os valores saem em forma canônica — o objetivo é que o modelo leia e
agregue sem precisar converter string antes de calcular:

| Tipo | `rich` | `compact` |
|------|--------|-----------|
| Data/hora | `16/04/2026, 10:00:00` (horário de Brasília) | `2026-04-16T10:00-03:00` (ISO na hora de Brasília com o offset explícito, precisão de minuto — continua o mesmo instante e parseável, e o dia bate com o de Brasília). Até a v2.63 saía em UTC com `Z` (`2026-04-16T13:00Z`), o que jogava um evento das 22h de Brasília no dia seguinte |
| Duração | `2:15` | `135` (minutos inteiros; a unidade é declarada no cabeçalho) |
| Valor monetário | `R$ 28.963,20` | `28963.20` (decimal, sem símbolo nem separador de milhar) |
| Booleano | `✅ Sim` / `❌ Não` | `true` / `false` |
| Campo ausente | `N/A` | `—` |

Ferramentas com saída tabular dedicada em `compact`: `get_ticket`, `list_tickets` (lista e
`group_by`), `get_tickets_comparison`, `get_ticket_stages_slas`, `list_appointments_global`,
`list_appointments_report`, `get_billings_history`, `list_billing_cycles`, `list_pending_billings`, `get_tickets_feedback_report` e
`get_chats_feedback_report`.

Em `list_tickets`, a linha `compact` de cada ticket traz cliente, mesa, status, estágio,
responsável, prioridade, catálogo e o dia de criação (`criado YYYY-MM-DD`, dia em horário
de Brasília); em ticket aberto, também o vencimento do SLA (`| resolução vence …`,
`| atendimento vence …`, `| pausado`; ` (estourado)` depois da data quando o prazo já passou e o
SLA estourou). Desde a v2.81.0, sempre no fim da linha: em ticket fechado, o veredito do SLA
(desde a v2.90.0 nos termos do produto: `| SLA de solução cumprido|não cumprido · SLA de atendimento cumprido|não cumprido`;
cumprido = dentro do prazo; mesa sem SLA não mostra),
a duração (`| durou Xd Yh` no fechado, `| aberto há Xd` no aberto) e, quando a API informa, quem respondeu por último
(`| última resposta: cliente|atendente`). A descrição fica fora (use `get_ticket`).

> **Contrato de saída:** rótulos de SLA, marcador de corte, cabeçalhos de página e formato de
> data são estáveis — há consumidores que parseiam o texto. Mudar um deles pede bump minor e
> nota de versão.

Em `compact`, a paginação é uma linha só: `[Pág N · K <unidade>/pág · X nesta pág · total: T · → offset: N+1 p/ mais]`
(ex.: `[Pág 1 · 200 tickets/pág · 200 nesta pág · total: 1305 · → offset: 2 p/ mais]`). `total` aparece
quando a API informa o total do filtro e `→ offset` só quando há próxima página. O formato anterior era
`K/<unidade>`; agora é `K <unidade>/pág` (tamanho da página, não itens por unidade).

**SDK (stdio) — variável de ambiente:**

```bash
TIFLUX_MCP_VERBOSITY=compact npx @tiflux/mcp@latest
```

**Server (HTTP/Lambda) — header por requisição:**

```
x-tiflux-verbosity: compact
```

> O padrão é `rich` nos dois modos. Integrações existentes não são afetadas a menos que a variável de ambiente ou o header seja definido — com uma exceção: o `compact` automático nas listagens grandes, descrito abaixo.

#### Orçamento de resposta: `compact` automático, teto de ~40k e rede de ~60k

Clientes MCP (Claude Code, claude.ai) recusam resultados de ferramenta acima de ~25k tokens. Para a resposta nunca chegar lá, o servidor aplica três limites, iguais no SDK e no Server:

| Limite | Quando vale | O que acontece |
|--------|-------------|----------------|
| **`compact` automático** | Página com **mais de 50 itens retornados** e **sem verbosidade explícita** (nem header `x-tiflux-verbosity`, nem env `TIFLUX_MCP_VERBOSITY`). Conta o que a API devolveu, não o `limit` pedido: `limit: 100` que devolve 9 itens segue `rich`, sem aviso | A resposta sai em `compact`, com a linha final `(formato compacto aplicado automaticamente pelo volume; envie x-tiflux-verbosity: rich (ou TIFLUX_MCP_VERBOSITY=rich no SDK) para forçar o formato completo)`. Vale para `list_tickets` (fora `group_by`: `day`/`week`/`month`/`desk` nunca trocam de formato; as agregações por dimensão e por período × responsável trocam para `compact`, com a mesma linha de aviso, só quando o `rich` passaria do teto de ~40k — ver "Response ceiling" em `list_tickets`), `list_appointments`, `list_appointments_global`, `get_billings_history`, `list_billing_cycles`, `list_pending_billings`, `list_ticket_extra_values`, `list_ticket_internal_costs`, `list_ticket_shift_entries` e a lista (`include_list`) de `get_tickets_feedback_report`/`get_chats_feedback_report`. Não vale para `list_chat_messages`, `list_inbox_chats`, `list_my_chats`, `list_in_attendance_chats`, `list_archived_chats` nem `get_ticket_histories`: o formato deles não muda com a verbosidade, então seguem no formato de sempre (sem a linha de aviso), só com o teto de ~40k. |
| **Teto de ~40k caracteres** | As mesmas listagens, em qualquer modo | A lista é cortada no fim de um item e a linha de corte substitui o bloco de paginação, com o `offset`/`limit` exatos para continuar (ver [Dicas](#dicas-para-reduzir-consumo-de-tokens)). |
| **Rede global de ~60k caracteres** | Qualquer ferramenta | O texto é cortado no último parágrafo que cabe, com o aviso `…resposta cortada em ~60k caracteres — reduza limit ou refine o recorte.` (`isError` não muda). |

- **O header ou a env forçam o modo.** `rich` explícito sai `rich` (cortado pelo teto se preciso); `compact` explícito sai `compact`, sem a linha de aviso. Um valor desconhecido (ex.: `verbose`) conta como padrão: sai `rich` e o `compact` automático continua valendo.
- **O `compact` automático só muda a formatação**, nunca a chamada à API: os mesmos filtros, `offset` e `limit` chegam ao endpoint.

### Dicas para reduzir consumo de tokens

Ao construir aplicações que chamam este servidor MCP programaticamente, o custo de tokens importa. Siga estas orientações:

- **Passe IDs quando já os tiver.** Toda ferramenta que aceita um parâmetro `_name` para auto-resolução (ex.: `desk_name`, `stage_name`, `entity_field_name`) fará uma ou mais chamadas extras à API para resolver o nome. Se você guardou o ID de uma chamada anterior, passe-o diretamente (ex.: `desk_id`, `stage_id`, `entity_field_id`) — é sempre mais rápido e barato.
- **Use verbosidade `compact`** via `TIFLUX_MCP_VERBOSITY=compact` (SDK) ou header `x-tiflux-verbosity: compact` (Server). A redução varia por família de ferramenta: ~65% em `list_tickets`, e de 20% a 62% nas ferramentas de análise. Para perguntas analíticas o ganho não é só de tamanho: com datas em ISO, durações em minutos e valores decimais, o modelo agrega direto em vez de converter texto antes de calcular.
- **Pagine deliberadamente.** `list_tickets` com um intervalo de datas amplo em uma mesa movimentada pode retornar centenas de itens. Passe `limit` e `offset` intencionalmente — quando uma página cheia retorna, o modo compact acrescenta uma dica de próxima página (`→ offset: N`) para o modelo saber que pode haver mais a buscar.
- **Linha de corte: continue com o `offset`/`limit` que ela sugere.** As listagens pesadas (`list_tickets`, `list_appointments`, `list_appointments_global`, `get_billings_history`, `list_billing_cycles`, `list_pending_billings`, `list_chat_messages`, `list_inbox_chats`, `list_my_chats`, `list_in_attendance_chats`, `list_archived_chats`, `get_ticket_histories`, `list_ticket_extra_values`, `list_ticket_internal_costs`, `list_ticket_shift_entries` e a lista de `get_tickets_feedback_report`/`get_chats_feedback_report`) limitam a resposta a ~40k caracteres e cortam sempre no fim de um item. Quando cortam, a linha de corte substitui o bloco de paginação:
  - `rich`: `✂️ Mostrando 98 dos 200 tickets desta página (total 1305) — resposta limitada a ~40k caracteres. Para continuar: offset 2, limit 98`
  - `compact`: `[cortado: 98/200 nesta pág (total 1305) — offset 2 limit 98]`

  Os dois números são da página pedida (98 mostrados dos 200 que a API devolveu); `(total N)` é o total geral do filtro e só aparece quando a API informa. Quando a página é cortada, o cabeçalho de toda listagem com contagem passa a contar os itens mostrados: `K de <total>, página cortada` (sem total informado pela API, `K de <tamanho da página>`) — ex.: `Tickets (98 de 1305, página cortada):` e `Apontamentos (154 de 3251, página cortada) · min · BRL` no `compact`, `**📋 Lista de Tickets** (98 de 1305 encontrados, página cortada)` no `rich`. No `list_tickets`, o aviso de volume alto deixa de dizer "NÃO pagine" e passa a apontar a linha de corte para quem precisa dos itens individuais. O mesmo vale a partir da página 2 (`offset` > 1): quem chegou lá está seguindo uma continuação, então o aviso diz para seguir a paginação.

  Chame a mesma ferramenta com esse `offset` e esse `limit` para receber exatamente o item seguinte, sem pular nem repetir (a API pagina por número de página: com `limit: 98`, a página 2 começa no item 99). Se a página cortada não era a primeira e a conta não fecha, a linha pede para refinar o recorte (mesa, período) ou refazer desde `offset 1` com o `limit` sugerido. Para análise, prefira `group_by` ou `get_tickets_comparison` a paginar.
- **Para análise comparativa, use `get_tickets_comparison`.** Em vez de chamar `list_tickets` paginada duas vezes para dois períodos (o que pode ultrapassar 100k tokens e o teto de 6 iterações do orquestrador), use `get_tickets_comparison`: uma chamada MCP, 2 requests à API, resposta de centenas de tokens com totais, Δ e buckets pareados prontos para gráfico.

### Formato de erros

Toda resposta de erro vem com `isError: true` e um texto em parágrafos (separados por linha em branco). Quem consome o MCP por um agente de IA pode ler cada parte por linha:

| Situação | Formato | O que fazer |
|---|---|---|
| **Entrada inválida** (faltou um parâmetro, formato errado, combinação inválida) | `**❌ <título>**`, depois `**Problema:** <o que faltou>` e `**Como resolver:** <qual parâmetro informar e qual ferramenta descobre o valor>` | Corrigir a chamada. Não é falha de conexão. |
| **Erro devolvido pela API do Tiflux** | `**❌ <título>**`, depois `**Código:** <status HTTP>` e `**Mensagem:** <mensagem da API>`. Quando a causa é conhecida, vem também um parágrafo `**Como resolver:**`; quando a API recusa por regra (422 de fechar, cancelar ou atualizar ticket), um bloco `**Detalhes:**` com o motivo por campo | Ler o código e a mensagem; seguir a dica quando houver. |
| **Falha interna** (rede, timeout, resposta inesperada) | `**❌ Erro interno …**`, depois `**Erro:** <detalhe>` e `*Verifique sua conexão e configurações da API.*` | Tentar de novo ou checar a conexão. |

Exemplo de entrada inválida no `create_ticket` sem cliente:

```
**❌ Erro ao criar ticket**

**Problema:** Falta o cliente (empresa) do ticket.

**Como resolver:** Informe client_id ou client_name. Para descobrir o ID, chame search_client com parte do nome.
```

Exemplo de erro da API com dica (mesa que exige prioridade):

```
**❌ Erro ao criar ticket**

**Código:** 422
**Mensagem:** Erro de validação: {"message":"This desk requires a priority"}

**Como resolver:** A mesa exige prioridade: chame list_desk_priorities com o desk_id e informe priority_id.
```

#### Retentativa automática: leitura × escrita (v2.81.0)

- **Leitura (`GET`):** repete sozinha em `429`, `5xx` (até 2 vezes), timeout e erro de rede.
- **Escrita (`POST`/`PUT`/`DELETE`/`PATCH`):** repete **só em `429`** (a API recusou e nada foi feito).
  Timeout e erro de rede em escrita **não** repetem: a 1ª tentativa pode ter sido aplicada (ex.: o
  ticket foi cancelado, mas a resposta não chegou). A mensagem mantém o início de sempre e avisa:
  `**Mensagem:** Timeout na requisição (15s). A operação pode ter sido aplicada; confira o estado antes de repetir.`
  (com erro de rede: `Erro de conexão: … A operação pode ter sido aplicada; …`). Antes, a escrita repetia
  depois do timeout e podia devolver erro (`422 já cancelado`) para uma operação que tinha dado certo.
- Contratos e `merge_ticket` continuam sem nenhuma repetição automática, nem em `429` (ver `update_contract`).
- **Orçamento de 28 s nas chamadas comuns (v2.83.0):** uma nova tentativa só começa se, somando o tempo já
  gasto, a espera antes dela e o timeout inteiro da tentativa (15 s), tudo terminar em até 28 s. Falhas
  rápidas (`429`, `5xx`, erro de rede que volta logo) continuam repetindo; timeout de 15 s não repete (a
  2ª tentativa passaria dos 28 s), e a resposta é `**Mensagem:** Timeout na requisição (15s)` aos ~15 s.
  Uma tentativa isolada nunca é encurtada (upload e escrita sem repetição não mudam). Só os relatórios
  abaixo usam o tempo extra até 65 s.
- **Relatórios (v2.83.0)** (`GET /reports/*`: histórico de faturamentos, parcelas, faturamentos pendentes,
  avaliações de chats e de tickets, saúde da carteira): uma tentativa de até 50 s, sem repetição (nem em
  `429`/`5xx`). Os 50 s são prazo total da requisição (uma resposta que chega aos poucos não passa
  disso). Timeout num relatório é custo do cálculo para aquele recorte: no timeout a mensagem
  (`**Código:** TIMEOUT`, `**Mensagem:** Timeout na requisição (50s)`) pede um recorte menor (período mais
  curto, filtro por cliente/contrato/mesa, `limit` menor) em vez de "tente novamente". Nos 3 relatórios de
  faturamento, a busca de `client_name` que vem antes tem uma tentativa de até 10 s; se ela não responder,
  a mensagem pede o `client_id`. Nas avaliações, se o período principal falhar, a consulta do período de
  comparação é cancelada.

As linhas `**Código:**` e `**Mensagem:**` não mudam de formato. Hoje a dica automática cobre as exigências de mesa na criação e na atualização de ticket (prioridade, item de catálogo e solicitante), desde a v2.71.0 o "Can't update ticket to first stage" do `update_ticket` e, desde a v2.72.0, as recusas conhecidas de `close_ticket`, `cancel_ticket` e `create_ticket` (ver abaixo). Desde a v2.70.0, todas as ferramentas que validam parâmetro obrigatório usam o formato `Problema` / `Como resolver` quando ele falta (ou respondem com uma mensagem própria, listada mais abaixo); nenhuma devolve mais erro de protocolo por parâmetro ausente quando a chamada traz `arguments` (mesmo vazio, `{}`). Com `arguments` omitido, a garantia vale para todas menos 5 ferramentas ainda não ajustadas (`list_clients`, `list_tickets`, `create_ticket`, `search_requestor` e `create_internal_communication`), que nesse caso seguem devolvendo erro de protocolo: envie sempre `arguments`, nem que seja `{}`. Sempre que existe uma ferramenta que descobre o valor, a dica diz qual é: sem `ticket_number` aponta `list_tickets`; sem `client_id`, `search_client` ou `list_clients`; sem `requestor_id`, `list_requestors` ou `search_requestor`; sem o `id` de um endereço ou contato, `list_client_addresses` ou `list_client_contacts`; sem `contract_id` ou `contract_group_id`, `list_contracts` (o grupo é a linha "· grupo"); sem `knowledge_id`, `list_knowledges`; sem `folder_id` ou `knowledge_folder_ids`, `list_knowledge_folders`; sem `reminder_id`, `list_consumption_reminders`; sem `entity_id`, `list_entities`; sem `entity_field_id`, `list_entity_fields`; sem `equipment_id`, `list_equipments`; sem `equipment_type_id`, `list_equipment_types`; sem `technical_group_id`, `list_technical_groups`; sem `role_group_id`, `list_role_groups`; sem a mesa (`desk_id` ou `desk_name`) em `search_stage` e `search_catalog_item`, `list_desks`; sem o `id` de um usuário, `search_user`; de um chat, `list_my_chats`, `list_inbox_chats` ou `list_in_attendance_chats`; de um catálogo, área ou item de serviço, `list_services_catalogs`, `list_services_catalog_areas` ou `list_services_catalog_items`; de um campo personalizado, subcampo ou opção, `list_entities`, `list_entity_fields` ou `list_entity_field_options`; sem `integration_id` em `send_message`, `list_whatsapp_cloud_templates` ou `list_gupshup_templates`; e `entities` vazio em `update_client_entities`/`update_requestor_entities`, `list_entities` e `list_entity_fields`. Onde não há ferramenta de descoberta (nome, e-mail, telefone, horário), a dica diz o formato esperado. Parâmetro presente mas malformado só recebe esse formato onde a ferramenta confere o valor antes de chamar a API (por exemplo, `delete_requestor` e as ferramentas de contrato recusam ID que não seja inteiro positivo, com a mesma dica do ID ausente; `create_appointment` recusa `attendance`, `attendance_kind` e IDs de valorização que não sejam inteiros; desde a v2.71.0, todas as ferramentas de ticket e de comunicação interna (além de `create_appointment` e `list_appointments`) recusam `ticket_number` que não seja só o número, com ou sem `#`; datas, `limit` e `events_limit` fora do formato nas ferramentas de contrato também saem assim; `list_appointments_global` e `list_appointments_report` recusam, sem chamar a API, `start_date`/`end_date` que não existam no calendário (`2026-13-01`, `2026-02-30`, `31/02/2026`) e `end_date` anterior a `start_date` quando as duas vêm em `YYYY-MM-DD`; os outros formatos de data que a API aceita (`01/11/2026`, `2026-11-1`, `2026-11-01T00:00:00`) e qualquer formato que a ferramenta não reconheça seguem para a API como vieram; `list_pre_appointments` recusa `ticket_number` que não seja só o número (desde a v2.72.0 aceita `#123`, como as demais de ticket); `"0"`/`"000"` também são recusados como número de ticket (v2.72.0); `update_my_profile` recusa campo em branco; `list_role_group_users` recusa `email` que não seja texto ou passe de 255 caracteres; as ferramentas de recurso e de usuário e as de escrita de chat (`update_chat`, `archive_chat`, `cancel_chat`, `send_message`) recusam ID que não seja inteiro); nas demais, o valor segue para a API e a resposta vem como erro da API (`Código`/`Mensagem`). Ficam de fora, com mensagem própria, as validações específicas de `list_tickets`, `get_tickets_comparison`, `get_tickets_feedback_report`, `merge_ticket`, `search_requestor` (que pede ao menos um filtro), `list_appointments_global` e `list_appointments_report` (período ausente e filtros), `get_chats_feedback_report` (período), `get_desk`, `list_desk_priorities` e `list_desk_services_catalogs` (mesa ausente: "Erro de validacao"), `create_desk` ("Erro de validação ao criar mesa"), `list_services_catalog_areas` e `list_services_catalog_items` ("Parâmetro obrigatório ausente"), `update_my_profile` e `update_user` ("Nenhum campo para atualizar"), os resultados de busca do `search_catalog_item` (nenhum item, vários itens), as regras de valorização do `create_appointment` ("Regra de negócio violada"), o título obrigatório do `create_knowledge_folder`, o "nenhum campo para atualizar" de `update_contract`, `update_knowledge`, `update_knowledge_folder` e `update_consumption_reminder`, e os percentuais/e-mails dos lembretes de consumo, além de checagens pontuais como limite de itens ou de anexos.

**New in v2.71.0 — erros das ferramentas de ticket:**
- `ticket_number` malformado (`"1/x"`, `"123/reopen?"`) é recusado antes de chamar a API em todas as ferramentas de ticket e de comunicação interna, com `**Problema:** ticket_number deve ser só o número do ticket (ex: "12345" ou "#12345")` e `**Como resolver:**` apontando `list_tickets`. `"#123"` é aceito em todas (antes: `list_ticket_extra_values`, `list_ticket_internal_costs`, `list_ticket_shift_entries` e `create_client_answer` recusavam o `#`; `update_ticket` respondia `ticket_number deve ser um número inteiro válido`; `get_ticket_files` respondia `**❌ Número de ticket inválido: "..."**`).
- Um ID inteiro malformado (`parseIntStrict`) em qualquer ferramenta passa a trazer a mesma dica do ID ausente quando o campo tem dica padrão (`client_id`, `contract_id`, `requestor_id`, `knowledge_id`, `folder_id`, `entity_id`, `entity_field_id`, `equipment_id`, `technical_group_id`, `role_group_id`): só uma linha `**Como resolver:**` a mais; o `**Problema:**` não muda.
- 404 com o recurso certo: `get_ticket` de um número que não existe responde `**🔍 Ticket #N não encontrado**` + `**Como resolver:**` (`list_tickets`), sem as linhas `Código`/`Mensagem` (antes: `**❌ Erro ao buscar ticket #N**` + `Código: 404` + `Mensagem: Recurso não encontrado`). Os sub-recursos do ticket (checklists, apontamentos, respostas, arquivos) distinguem ticket inexistente de item inexistente pelo detalhe que a API devolve (ex.: `field index 999 does not exist`), e o 404 de ticket ganha a linha `**Como resolver:**`. `update_ticket` para mesa inexistente responde `**Mesa <id> não encontrada**` + `list_desks`.
- 422 de `close_ticket`, `cancel_ticket` e `update_ticket`: `Código` e `Mensagem` seguem iguais; a cauda "Verifique se o ticket existe…" dá lugar a `**Detalhes:**` (motivo por campo) + "O TiFlux recusou … pelos motivos acima".

**New in v2.72.0 — `Como resolver:` nas recusas de fechar, cancelar e abrir ticket:** quando a API recusa com uma destas mensagens (o texto vem no `**Detalhes:**`), entra um parágrafo `**Como resolver:**` com a ferramenta que resolve. `Código` e `Mensagem` não mudam.

| Mensagem da API | Dica |
|---|---|
| `There must be at least one appointment to close this ticket` | lance um apontamento com `create_appointment` |
| `There must be at least one ticket answer to close/cancel this ticket` | registre uma resposta de atendente com `create_ticket_answer` (resposta registrada como cliente não conta) |
| `There must be at least one internal communication to close this ticket` (v2.79.0, mesa interna) | registre uma comunicação interna com `create_internal_communication` |
| `Can't close ticket in first stage` | mova o ticket de estágio com `update_ticket` (`stage_name`) |
| `The ticket cannot be closed without a responsible` | defina `responsible_id`/`responsible_name` no `update_ticket` |
| `It is not possible to close this ticket without a catalog item` | defina `services_catalogs_item_id`/`catalog_item_name` (`search_catalog_item` com o `desk_id` do ticket lista os itens) |
| `There are required checklists not filled` | `get_ticket_checklists` + `update_ticket_checklist_item` |
| `Unable to close ticket with stopped SLA` (ou `paused SLA`) | retome com `update_ticket { stopped: false }` |
| `Can't close/cancel ticket with active equipment loans` | devolva o empréstimo de equipamento pela interface do TiFlux |
| `This ticket has pre appointment(s), remove or complete them to close` | `list_pre_appointments` e conclua ou remova |
| `This desk requires at least one 'file' to open a ticket` | anexe um arquivo em `files_base64` no `create_ticket` |
| `Resource group can not be blank` | a mesa exige grupo de recurso ou equipamento: chame `create_ticket` de novo com `equipment_group_id` (`list_equipment_groups`) ou `equipment_id` (`list_equipments`) |
| `pre-ticket N ...` / `You do not have permission to convert pre-tickets` (v2.93.0, conversão de pré-ticket no `create_ticket`) | ver a tabela da seção `create_ticket` (ID em `list_pre_tickets`; já convertido → `get_ticket T`; arquivado; anexos em processamento; permissão "Gerenciar pré-tickets") |

A genérica `Can not be blank` não ganha dica (o campo já aparece em `Detalhes:`). Também na v2.72.0: `update_ticket` com `desk_id` inexistente **sem** `stage_id` responde `**Mesa <id> não encontrada**` com `Código`/`Mensagem` + `list_desks` (antes: `**Erro ao buscar estagios da mesa ID N**`, sem `Como resolver`).

**Sucesso de criação:** as ferramentas `create_*` trazem o identificador do que foi criado já na primeira linha (ex.: `**✅ Ticket #103395 criado com sucesso!**`, `**✅ Comunicação interna #7001 criada com sucesso no ticket #103395!**`). Assim, várias criações em sequência ficam distinguíveis mesmo para quem mostra só a primeira linha.

## Available Tools

### get_ticket
Retrieve a specific ticket by ID with comprehensive information including hierarchy (parent ticket and child tickets/sub-tasks; a merged ticket shows "Agrupado no ticket #N" instead of "Ticket pai", and the main ticket's children may include merged tickets), requestor, checklists summary, status, priority, desk, stage, catalog, responsible, client, audit data, SLA and URLs.

**New in v2.81.0:** the description tells the agent that "protocolo" does not exist in the API: the number a client calls a protocol is usually the ticket number (use it here) or a chat ID (try `get_chat`); if neither matches, search with `list_tickets` `search`.

**Parameters:**
- `ticket_number` (string, required): Number of the ticket to retrieve
- `show_entities` (boolean, optional): Include ALL custom fields linked to the ticket
- `include_filled_entity` (boolean, optional): Include only custom fields with filled values

**Returns:**
Comprehensive ticket information including:
- **Hierarchy**: parent ticket (`#N — title`) and child tickets (count + `#N — title` list) — shown only when a link exists
- **Requestor**: the person the ticket was opened **for** (name, email, phone, extension) — distinct from the responsible (assignee) and from who registered it (`Criado por`)
- **Created by** (`Criado por`, both modes): the user who **registered** the ticket, by name, plus the channel (`via`). Since v2.96.0 the name comes from the ticket itself (`created_by.name`, returned by `GET /tickets/{n}`), with no extra call and no manage-users permission needed; a deleted user or a user without a name shows the ID (`ID n`). Only with an older API that does not return `created_by` does the MCP fall back to `GET /users/{created_by_id}` (which the API only answers for users with the manage-users role; 403/404/network → `ID n`). For "who opened ticket #N?" answer with `Criado por`, not `Solicitante`. `rich`: `**Criado por:** Ana (ID 12) (via Whatsapp)`; `compact`: `Criado por: Ana (via Whatsapp)` right after `Solicitante:`. **New in v2.98.0:** a ticket created without a user (`created_by_id: null` — e-mail, AI Agent, recurrent activity) shows `Criado por: sem usuário (via AI Agent)` in both modes (before, the line and the channel disappeared); for "who opened it?" answer with the channel
- **Linked chats** (`Chats vinculados`, both modes, new in v2.96.0): the chats linked to the ticket, in creation order, each with its ID, channel (`_type` of the chat origin, the same vocabulary as the chat listings' `origins` filter), creation date/time in Brasília time and `arquivado` when archived. Follow up with `get_chat` to read the conversation. `rich`: `**Chats vinculados:** #5501 (whatsapp, 15/12/2026 10:30) · #5502 (site_widget, 15/12/2026 14:02, arquivado)` right after `Criado em`; `compact`: `Chats: 5501 (whatsapp, 2026-12-15T10:30-03:00) · 5502 (site_widget, 2026-12-15T14:02-03:00, arquivado)`. No linked chat → `Chats vinculados: nenhum` / `Chats: nenhum`. Up to 20 chats are listed, the rest as ` · +N chats`. **No line at all** means the key's user has no chats permission (the API omits the field) — not that the ticket has no chat.
- **Checklists summary**: total, pending, required pending, with explicit ⚠️ warning when `blocks_close` is true or required checklists are missing (lists them by name)
- Status (ID, name, open/close/canceled default flags)
- Priority (ID, name, SLA window `start_time → end_time`, order)
- Desk (ID, internal name, display name, active status, appointment type)
- Stage (ID, name, first/last stage flags, max time)
- Service Catalog (item ID, item name, area, catalog)
- Responsible (ID, name, email, type, technical group)
- Client (ID, name, social reason, CPF/CNPJ `social_revenue` when set, active status)
- Audit (created by — name and ID —, origin, created/updated dates — shown in Brasília time in `rich`)
- SLA (status, expirations — shown in Brasília time in `rich` —, **closing date/time** (`Fechado em`, from `sla_info.solved_in_time`, only when the ticket is closed or canceled — cleared again on reopen), **solution SLA verdict** (`SLA de solução: cumprido/não cumprido` since v2.90.0 — previously `Resolvido no prazo: Sim/Não` —, from `sla_info.attend_sla_solution`, only on closed tickets; cumprido = within the deadline). On open tickets the API computes `attend_sla` / `attend_sla_solution` live (`now < expiration`: `true` while within the deadline, flips to `false` once it breaches, even without any ticket activity), so they are shown as the current SLA state: `SLA de atendimento` / `SLA de resolução: no prazo | estourado`. `desactivate_sla_reason` when set)
- Equipment linked to the ticket (when `equipment.id` is not null)
- Feedback/rating (when available) — rating and comment from the client's evaluation
- Additional info: followers, worked hours, total resolution time (`closed_ticket_total_spent_solving`), last answer type (`Última resposta: atendente | cliente`), reopens (`Última reabertura` in Brasília time), URLs
- Custom fields: when present, includes field type, current value, `required` flag (shown as `(obrigatório)` suffix), and options already set for `single_select`/`checkbox` fields (with IDs for `list_entity_field_options`)
- **Legacy catalog fields** (`custom_fields`, old service-catalog format, read-only): block `Campos do catálogo (formato antigo)` with `title: value` (checkbox → checked options; radio → chosen option); omitted when empty/null
- **Description in Markdown** (`rich`): converted from the API HTML (line breaks, links, images as `![](url)`), capped at 8,000 characters with a warning pointing to the internal URL (`compact` keeps the 800-char summary)
- **Expired link warning** (`rich`, v2.86.0): images, links and bare URLs in the description whose signature has already expired (read from `X-Amz-Date` + `X-Amz-Expires`, no network call) get the suffix `*(link vencido em DD/MM/AAAA HH:MM)*` (Brasília time), and the description ends with `*⚠️ Imagens e anexos do chat de origem não podem mais ser baixados por este link. Abra o ticket no TiFlux para ver os arquivos.*`. This happens on tickets created from a chat: the chat attachment links are stored already signed (72h) and the API does not renew them on read. Valid links are unchanged; `compact` is unchanged.

**Verbosity (`compact` mode):**
- Hierarchy: single line `Pai: #N | Filhos: #A, #B` (numbers only, no titles)
- Requestor: `Solicitante: <name> <email>`
- Created by: `Criado por: <name> (via <channel>)` (`ID n` when the user has no name or was deleted; `sem usuário (via <channel>)` when the ticket was created without a user)
- Linked chats: `Chats: <id> (<channel>, <date -03:00>[, arquivado]) · ...` or `Chats: nenhum`; no line without chats permission
- Checklists: shown only when `blocks_close` or `required_pending > 0`
- `Criado:` (created date/time) in Brasília time with explicit offset (e.g. `2026-10-28T15:31-03:00`)
- When the ticket is closed/canceled, an extra line `Fechado: <date -03:00> · SLA de solução: cumprido|não cumprido · resolução: <closed_ticket_total_spent_solving>` (before v2.90.0: `no prazo: sim|não`) — a missing sub-field (e.g. no `attend_sla_solution`) is simply omitted, never breaks the line
- **SLA deadlines, labelled** (each line only when the data is present):
  ```
  Resolução vence: 2026-11-12T08:14-03:00 (estourado)
  Atendimento vence: 2026-10-28T16:31-03:00 (no prazo)
  Prazo do estágio: 2026-11-13T13:13-03:00
  SLA pausado: sim — Devido sua entrada no estágio 2 - Aguardando Cliente
  ```
  The verdict comes from `attend_sla_solution` / `attend_sla` (computed live by the API on open tickets). `SLA pausado` appears only when `sla_info.stopped` is true. This replaces the old `SLA expira: <raw>` line, which showed the **stage** deadline (in raw UTC) as if it were the resolution deadline. The `rich` output is unchanged.
- Equipment, feedback, resolution time, and low-value flags are omitted in compact

**New in v2.72.0:** `rich` output — legacy catalog fields block (`Campos do catálogo (formato antigo)`), description in Markdown (no raw HTML) capped at 8,000 characters with a warning, `Última reabertura` in Brasília time (was raw ISO), `Última resposta: atendente/cliente` (was `technical_answer`/`client_answer`) and the desk `Tipo de apontamento` labelled (`com valorização`, `sem valorização`, `sem apontamentos`).

**New in v2.64.0:** the `compact` output replaces `SLA expira: <raw>` (which was the **stage** deadline, in raw UTC) with labelled deadlines — `Resolução vence`, `Atendimento vence` (with `no prazo`/`estourado`), `Prazo do estágio` and `SLA pausado: sim — <reason>`. All `compact` dates (every tool) now come in Brasília time with explicit offset (`2026-11-12T22:10-03:00`) instead of UTC `Z` (`2026-11-13T01:10Z`) — same instant, still ISO 8601, but the day matches Brasília. The `rich` output is unchanged.

**New in v2.48.1:** `get_ticket` now correctly surfaces the ticket's **closing date/time** (`sla_info.solved_in_time`, previously misread as a boolean) as `Fechado em` (rich) / `Fechado:` (compact), and the real "resolved in time" boolean (`sla_info.attend_sla_solution`) as `Resolvido no prazo: Sim/Não`. `Criado em`/`Atualizado em` and SLA expirations now render with date **and** time in Brasília time in `rich` (previously ISO/raw).

**New in v2.43.0:** Hierarchy (parent/child tickets), requestor, checklists summary, equipment, SLA sub-fields, priority/desk/client sub-fields, and cleanup of phantom fields (tags, closed_at).

### create_ticket
Create a new ticket in Tiflux. **Required:** `title`, `description`, the client (`client_id` or `client_name`) and the desk (`desk_id` or `desk_name`) — when converting a pre-ticket (`pre_ticket_id`, below) only `title` and `description` become optional (they come from the pre-ticket); `client_id` and the desk stay required. When creating several tickets, resolve the client and the desk once (`search_client` / `list_desks`) and reuse the IDs.

**Convert a pre-ticket into a ticket (new in v2.93.0) — always 2 steps, in this order:** 1) call `list_pre_tickets` and, in the pre-ticket's row (`ID` column), take the `client_id` from the `Cliente` column (`Name (#id)`); if the column shows `—`, ask the user for the client and use `search_client`. 2) call `create_ticket` with `pre_ticket_id` + that `client_id` + the desk. Never call `create_ticket` with `pre_ticket_id` and no `client_id`. Do not resend title or description: they come from the pre-ticket. What the API inherits from the pre-ticket when the request does not send it:
- title, description, client, followers (the requestor's e-mail is removed from the inherited followers), attachments (body images included) and the parent ticket;
- the requestor block (`requestor_id`, `requestor_name`, `requestor_email`, `requestor_telephone`, `requestor_ramal`) only when **no** requestor field is sent — sending any of them replaces the whole block; an inherited extension outside the ticket rule (integer, up to 10 digits) is dropped;
- the equipment only when the client did not change and no equipment field is sent.

A `client_id` different from the pre-ticket's changes the client and drops the inherited `requestor_id` and equipment (sending the pre-ticket's own `client_id` is not a change). Whatever the request sends wins over the pre-ticket. The ticket keeps the pre-ticket's creation date (`Criado em` and the SLA count from it). After the ticket is created the pre-ticket is **archived**, and its answers reach the ticket a few seconds later (asynchronous). Requires the "Gerenciar pré-tickets" permission. In SDK mode, `TIFLUX_DEFAULT_CLIENT_ID` is **not** applied when `pre_ticket_id` is sent (it would change the client and drop the inherited requestor and equipment).

```json
{ "pre_ticket_id": 812, "client_id": 724, "desk_name": "Suporte" }
```

The success message gets a line after `**Criado em:**`: `**Convertido do pré-ticket:** #812 (arquivado; anexos copiados; respostas migram em instantes)`. Conversion errors keep `**Código:**`/`**Mensagem:**` and add `**Como resolver:**`:

| API message (`pre_ticket_id`) | Hint |
|---|---|
| `pre-ticket N not found or you don't have permission to access it` (422) | check the ID in `list_pre_tickets` |
| `pre-ticket N already converted into ticket #T` (422) | the pre-ticket already became ticket #T: use `get_ticket T` |
| `pre-ticket N is archived` (422) | archived without a ticket: it cannot be converted |
| `pre-ticket N attachments are still being processed` (422) | e-mail pre-ticket still saving attachments: try again in a few minutes |
| `You do not have permission to convert pre-tickets` (403) | requires the "Gerenciar pré-tickets" permission |

A `pre_ticket_id` that is not a positive integer is refused before calling the API (hint: `list_pre_tickets`). Without `pre_ticket_id`, a missing `title`/`description`/client returns the same validation message as before (`title`/`description` left the schema's `required` list so the conversion can omit them).

**Fields the desk may require (new in v2.89.0):** priority **or** catalog item, plus requestor data (name, email, phone, extension), a resource group/equipment or an attachment. If the API rejects the ticket for a required field, the error lists **all** the missing fields at once (since the API release of 2026-12-16; v2.98.0 description): ask the user for everything at once and call again with all of them. Example parameters: `requestor_ramal` (e.g. `"2041"`), `equipment_group_id` or `equipment_id` (e.g. `15`), `priority_id`, `services_catalogs_item_id`, `requestor_telephone`, `files_base64`. The MCP does not pre-check: the API error comes back as usual (`Código:` / `Mensagem:`).

**Parameters:**
- `pre_ticket_id` (number, optional — **new in v2.93.0**): ID of the pre-ticket to convert (from `list_pre_tickets`). See "Convert a pre-ticket" above.
- `title` (string, required unless `pre_ticket_id`): Ticket title. With `pre_ticket_id` it comes from the pre-ticket (do not resend).
- `description` (string, required unless `pre_ticket_id`): Ticket description. With `pre_ticket_id` it comes from the pre-ticket (do not resend). Accepts Markdown (bold, lists, headings, code) — the MCP automatically converts it to HTML before sending to the API.
- `client_id` (number, **required: `client_id` or `client_name`**, also with `pre_ticket_id`): Client (company) ID. Use `search_client` to find it. With `pre_ticket_id`, call `list_pre_tickets` first and send the `client_id` from the pre-ticket's `Cliente` column.
- `client_name` (string, **required: `client_id` or `client_name`**): Client (company) name for automatic search. Use only when the user says "client" or "company" explicitly; for a person, use `requestor_name`.
- `desk_id` (number, **required: `desk_id` or `desk_name`**): Desk ID. Use `list_desks` to find it.
- `desk_name` (string, **required: `desk_id` or `desk_name`**): Desk/team name for automatic search. Accepts partial names — e.g. `"cansados"` resolves to `"Dev - Cansados"` (see Smart Name Resolution). **Prefer this when the user references a name without qualifying the entity.**
- `priority_id` (number, may be required by the desk): Priority ID. The desk may require a priority **or** a catalog item; the desk's priorities are in `list_desk_priorities`.
- `services_catalogs_item_id` (number, may be required by the desk): Service catalog item ID. The desk may require a priority **or** a catalog item; the desk's items are in `search_catalog_item`.
- `catalog_item_name` (string, optional): Catalog item name for automatic search (alternative to services_catalogs_item_id, requires desk_id or desk_name)
- `status_id` (number, optional): Status ID
- `requestor_id` (number, optional): Requestor ID (person who opens the ticket, must belong to the selected client). This is the **canonical link** — prefer it when you know the ID. Highest precedence: if provided, it is used directly with no resolution.
- `requestor_name` (string, optional): Requestor name. Used **only** when neither `requestor_id` nor `requestor_email` is provided. The MCP attempts to resolve it to an existing `requestor_id` (avoids creating a "ghost" requestor) via `GET /requestors`, falling back to the client-scoped `GET /clients/{id}/requestors` on 403. Multiple matches → returns a list to disambiguate; no match → sends the name as-is (the API resolves/creates the requestor).
- `requestor_email` (string, optional): Requestor email. The MCP automatically attempts to resolve it to an existing `requestor_id` by searching the client's requestors (the canonical link). **One match → uses the `requestor_id` and drops the raw email; zero matches → keeps the raw email as a fallback; multiple matches → returns a list to disambiguate.** Has precedence over `requestor_name`.
- `requestor_telephone` (string, optional; the desk may require it): Requestor phone
- `requestor_ramal` (string, optional; the desk may require it — **new in v2.89.0**): Requestor phone extension, e.g. `"2041"`. If the API asks for it, ask the user and call again.
- `equipment_group_id` (number, optional; the desk may require a resource — **new in v2.89.0**): Resource group (equipment group) ID, e.g. `15`. A resource group **or** an equipment satisfies the desk's requirement. Groups in `list_equipment_groups`.
- `equipment_id` (number, optional; the desk may require a resource — **new in v2.89.0**): Equipment (resource) ID linked to the ticket, e.g. `321`. Equipment **or** resource group satisfies the requirement. Equipment in `list_equipments`.
  `equipment_id` / `equipment_group_id` that is not a positive integer is refused before calling the API (`ValidationError`), instead of the ticket being created without the resource.

> **Requestor precedence (v2.18.0):** the canonical link is `requestor_id`. The MCP resolves email and name to `requestor_id` automatically when a matching registration exists, in the order **`requestor_id` > `requestor_email` > `requestor_name`**. When email or name resolves to an ID, the individual fields (name/email/telephone) are dropped from the payload so the registered requestor is linked instead of a loose/ghost entry. A raw email is only sent when no registration matches.
- `responsible_id` (number, optional): Responsible user ID
- `responsible_name` (string, optional): Responsible user name for automatic search (alternative to responsible_id)
- `followers` (string, optional): Comma-separated follower emails
- `parent_ticket_number` (number, optional): Parent ticket number — the created ticket will be linked as a child of this ticket
- `files_base64` (array, optional): Array of base64 encoded files `[{content: "base64...", filename: "file.png"}]` (max 10 files, 25MB each). `.svg` files are rejected before the API call (the API refuses them and the ticket would not be created).

**New in v2.4.0:** Support for base64 file upload via `files_base64`. The ticket is sent as `multipart/form-data`. **Note for Server mode (Lambda):** `files_base64` payloads are subject to the 6MB API Gateway limit.

> **Breaking change (v2.8.0):** O parametro `files` (caminhos locais) foi removido. Use a nova tool `upload_ticket_files` para enviar arquivos via base64, ou passe os arquivos diretamente via `files_base64`.

**New in v2.65.0 — clear requirements and actionable errors:**
- The client and the desk are documented as required (ID or name). A call without one of them returns a validation message with `Problema` and `Como resolver` (pointing to `search_client` or `list_desks`) instead of an internal error. See [Formato de erros](#formato-de-erros).
- When the desk rejects the ticket for a missing priority, catalog item or requestor (422), the API message is kept and a `Como resolver` line names the tool that finds the value.
- When `client_name`, `desk_name` or `catalog_item_name` matches nothing or more than one record, the message ends with a `Como resolver` line.
- The success message starts with the ticket number: `**✅ Ticket #<number> criado com sucesso!**` (before: `**✅ Ticket criado com sucesso!**`).

> **SDK mode only (`npx @tiflux/mcp`):** the environment variables `TIFLUX_DEFAULT_CLIENT_ID`, `TIFLUX_DEFAULT_DESK_ID`, `TIFLUX_DEFAULT_PRIORITY_ID` and `TIFLUX_DEFAULT_CATALOG_ITEM_ID` still work as a fallback when the matching parameter is omitted. Since v2.72.0, `TIFLUX_DEFAULT_PRIORITY_ID` and `TIFLUX_DEFAULT_CATALOG_ITEM_ID` are only applied when the final desk is `TIFLUX_DEFAULT_DESK_ID` (priorities and catalog items belong to a desk; on another desk the API would reject them). They do not exist in Server mode (`mcp.tiflux.com`), where the client and the desk must always be sent.

**Fixed in v2.50.1:** `Criado em` in the success response now shows the creation date/time in Brasília time (previously the raw ISO string from the API, e.g. `2026-10-01T14:50:45Z`).

### update_ticket
Update an existing ticket in Tiflux. **Changing the ticket's client is not possible through the API — use the TiFlux interface** (the API v2 rejects `client_id` on update with a 400, which used to fail the whole call). Supports transferring a ticket to another desk — when `desk_id`/`desk_name` is provided without an explicit `stage_id`/`stage_name`, the MCP automatically resolves the first stage of the destination desk (the stage with `first_stage: true`, or the one with the lowest index as a fallback), preventing invalid-stage errors.

**Batch (v2.81.0, v2.95.0):** Works on one ticket per call. A batch takes 3 steps: 1) list with `list_tickets` (`limit` up to 200) and follow the pages until the whole filter is covered, without waiting for the user to ask for "próximos"; 2) before executing, show a summary: the action, the filters used, the total ("são N tickets") and a few examples (number and title); 3) call once per ticket; a failure on one does not stop the others. Confirmation: if the platform already confirms writes with an execute button, call and show the summary alongside, without asking by text; otherwise, ask to confirm the summary before calling.

**Parameters:**
- `ticket_number` (string, required): Number of the ticket to update (e.g. "123", "456")
- `title` (string, optional): New ticket title
- `description` (string, optional): New ticket description. Accepts Markdown (bold, lists, headings, code) — the MCP automatically converts it to HTML before sending to the API.
- `client_id` (number, optional): The ticket's client ID. It does **not** change the client (not possible via the API; use the TiFlux interface) and is never sent in the update. It only helps find the requestor by name (`requestor_name`) in the right client. Sent alone, it returns a local error explaining this; sent with other fields, it is ignored and the summary says so. Numeric IDs (`desk_id`, `stage_id`, `priority_id`, `status_id`, `services_catalogs_item_id`, `responsible_id`, `requestor_id`, `ticket_reference_number`) must be integers (or digit strings): a non-numeric value returns a local validation error and nothing is updated.
- `desk_id` (number, optional): Desk ID. If it differs from the ticket's **current** desk, transfers the ticket; if it is the same desk, it is ignored (not a transfer). Stages and priorities are scoped per desk — if no stage is provided, the MCP auto-resolves the first stage of the destination desk. A desk that does not exist answers `**Mesa <id> não encontrada**` (with `Código`/`Mensagem`) + `list_desks`, with or without `stage_id` (since v2.72.0 also without it). With `stage_name` and no desk change, the stage is looked up in the ticket's current desk; if that desk is not found the error says `**Mesa <id> (mesa atual do ticket) não encontrada**` and points to `stage_id`/`get_ticket` instead of `list_desks`.
- `desk_name` (string, optional): Desk name for automatic search (alternative to desk_id). Accepts partial names — e.g. `"cansados"` resolves to `"Dev - Cansados"` (see Smart Name Resolution). **Prefer this when the user references a name without qualifying the entity.**
- `stage_id` (number, optional): Stage/phase ID. Always takes precedence over auto-resolution.
- `stage_name` (string, optional): Stage name for automatic search (alternative to stage_id). **Without a desk, it uses the ticket's current desk.** An exact name (ignoring case/accents) wins over similar names ("Pendente" vs "Pendente cliente"). Always takes precedence over auto-resolution.
- `priority_id` (number, optional): Priority ID. Priorities are scoped per desk — use `list_desk_priorities` to discover valid IDs for the destination desk. When transferring desks, provide this field (or `priority_name`) to preserve the ticket's priority (priorities are not automatically preserved across desk transfers).
- `priority_name` (string, optional): Priority name for automatic search. Without a desk, it uses the ticket's **current** desk. Outside a transfer it requires `priority_change_reason`, same as `priority_id`.
- `priority_change_reason` (string, optional): Reason for the priority change (free text). **Required** when changing priority (`priority_id`) **outside** of a desk transfer — the API rejects `priority_id` without it (`42201`). **Not allowed** during a desk transfer — the API rejects it (`42202`); in that case it is dropped automatically and a warning is shown.
- `status_id` (number, optional): Status ID. There is no status listing endpoint in the API v2 — provide the ID directly (no `status_name`).
- `responsible_id` (number, optional): Responsible user ID (use null to unassign). Unassigning does not work together with a desk transfer (do it in 2 calls).
- `responsible_name` (string, optional): Responsible user name for automatic search (alternative to responsible_id)
- `requestor_id` (number, optional): New requestor (ticket opener) ID. The requestor must belong to the same client linked to the ticket. When provided together with `requestor_name`, `requestor_id` takes precedence.
- `requestor_name` (string, optional): Requestor name for automatic resolution (alternative to `requestor_id`). The MCP tries `GET /requestors` (global) and falls back to `GET /clients/{id}/requestors` on 403. Single match → uses the ID; multiple matches → lists candidates to disambiguate; no match → error suggesting `search_requestor`. If both endpoints return 403, returns a clear message suggesting `requestor_id` directly.
- `followers` (string, optional): Comma-separated follower emails. **⚠️ REPLACES the full followers list** — to add without removing, fetch current followers via `get_ticket` first and send the complete list (existing + new). Empty string `""` removes all followers.
- `services_catalogs_item_id` (number, optional): Catalog item ID. May be required by the desk (see `required_fields` in `get_desk`), including on a transfer; the desk's items are in `search_catalog_item`.
- `catalog_item_name` (string, optional): Catalog item name for automatic search (alternative to services_catalogs_item_id). Without a desk, it uses the ticket's current desk.
- `stopped` (boolean, optional): `true` pauses the ticket's SLA, `false` resumes it. Pausing requires `stop_answer` (local error otherwise); resuming goes without a reason, because the API rejects `stop_answer` with `stopped: false` (if given, it is dropped and the summary says so). The desk must allow pausing, the ticket cannot be in the first stage nor have an overdue resolution SLA, and the pause cannot be combined with other fields (send it in a separate call); these API rules come back as a 422 with the API `detail`. The text values `"true"`/`"false"` are accepted. When the API returns the SLA state, the summary shows it ("SLA: pausado"/"em andamento") and warns if the pause or resume was not applied.
- `stop_answer` (string, optional): Reason for pausing the SLA. Required with `stopped: true`; not sent on resume (`stopped: false`); sent alone, it returns a local error.
- `ticket_reference_number` (number or null, optional): Number of the parent ticket (sets the parent/child link). Accepts the `#123` format. `null` unlinks from the parent.

`ticket_number` also accepts the `#123` format. On a desk transfer, the summary shows the destination desk's real name returned by the API.

**Note:** At least one optional field must be provided along with the `ticket_number`.

**Current desk vs. transfer:** when a name depends on the desk (`stage_name`, `priority_name`, `catalog_item_name`) and no desk is given — or when `desk_id`/`desk_name` is given — the MCP reads the ticket once (`GET /tickets/{n}`) to learn its current desk. Informing the desk the ticket is already in is **not** a transfer (the update does not send `desk_id`). It is a transfer only when the final desk differs from the current one. With IDs only and no desk, no extra call is made. If the ticket cannot be read, the tool says so and asks for the ID.

**What the transfer accepts:** only `desk_id`, `stage_id`, `status_id`, `priority_id`, `services_catalogs_item_id` and `responsible_id`. Together with a transfer, `title`, `description`, `followers`, `requestor_id`/`requestor_name` and `responsible_id: null` return a local error (no API call) suggesting 2 calls: the transfer first, then the rest.

**Result summary:** the success message lists what was sent and the ticket's **final state** returned by the API (desk, stage, status, priority, responsible, requestor), with the real `updated_at`. If a sent field came back present and different, it shows `⚠️ a API não aplicou <campo>`. In a transfer, a warning says that catalog, priority and status go back to the destination desk defaults when not informed. This makes the ticket-by-ticket loop ("move tickets 101, 102 and 103 to stage X") reliable.

**Desk Transfer Prerequisites:**
1. **Desk relationship** — origin and destination desks must be **linked** in Tiflux settings. Without this the API rejects the transfer with a `42202` error.
2. **Catalog item for destination desk** — desks that require a service catalog reject the transfer without `services_catalogs_item_id`/`catalog_item_name` of the destination desk.
3. **Priority is not preserved** — priority is scoped per desk and is **lost** on transfer (becomes `null`). Provide `priority_name`/`priority_id` to preserve it. Status is automatically reallocated by the API.

**Priority change rules** (enforced by the API v2):
- **Same desk (no transfer):** use `priority_id` or `priority_name` (resolved on the current desk). `priority_change_reason` is **required** (`42201` otherwise).
- **During a desk transfer:** provide `priority_id` or `priority_name` to preserve priority; do **not** send `priority_change_reason` (`42202` otherwise — it is dropped automatically with a warning).

**Error messages:** Common `42202` transfer errors (missing desk relationship, required catalog) are returned as actionable messages instead of raw API text.

### update_ticket_entities
Update custom fields (entities) of a ticket in Tiflux. Supports up to 50 fields per request. For checkbox fields with multiple named options, send one item per option with `entity_field_option_id`. Use `list_entity_field_options` to discover option IDs.

**Partial update:** when the API rejects part of the fields (e.g. an invalid email), it saves the valid ones and answers `207` (`error_code` 20701) with one error per rejected item. The response is then **"⚠️ Atualização parcial"**, listing which fields were saved and which were rejected — each with the API message, mapped from the array index back to the `entity_field_id` you sent. If none was saved, the response is an error (`isError`). Previously a 207 was reported as full success.

> **Tip:** Prefer `entity_field_id` (numeric) when available — it avoids extra API calls. Use the `_name` params only when you don't have the ID yet.

**Parameters:**
- `ticket_number` (string, required): Ticket number to update
- `entities` (array, required): List of custom fields to update. For multiple-choice checkbox fields, send one item per option.

**Entity Object Structure:**
- `entity_field_id` (number): Custom field ID (obtained via `get_ticket` or `list_entity_fields`). Prefer this when available.
- `entity_name` (string, optional): Entity group name for automatic `entity_field_id` resolution — alternative when the ID is unknown.
- `entity_field_name` (string, optional): Field name within the entity group for automatic `entity_field_id` resolution — use together with `entity_name`.
- `entity_field_option_name` (string, optional): Option name for automatic `entity_field_option_id` resolution (for `single_select`/`checkbox` fields).
- `value` (string, required): Field value. Accepted types:
  - `text`: string
  - `text_area`: string
  - `currency`: float as string (e.g., "150.55")
  - `phone`: numbers only (e.g., "47999999999")
  - `email`: string
  - `link`: URL starting with http/https/ftp
  - `date`: format YYYY-MM-DD
  - `single_select`: option ID as string
  - `checkbox`: boolean as string `"true"`/`"false"`
  - Use `null` to clear non-required fields
- `entity_field_option_id` (number, optional): Option ID for checkbox multiple-choice fields. Use `list_entity_field_options` to get IDs. For multiple-choice checkboxes, send one item per option with the same `entity_field_id` and different `entity_field_option_id`.
- `country_code` (string, optional): Country code (for phone fields outside Brazil)

**Example — simple text/date fields (with IDs, most efficient):**
```json
{
  "ticket_number": "123",
  "entities": [
    { "entity_field_id": 72, "value": "New value" },
    { "entity_field_id": 73, "value": "2025-01-15" }
  ]
}
```

**Example — resolving by name (when IDs are unknown):**
```json
{
  "ticket_number": "123",
  "entities": [
    {
      "entity_name": "Contrato",
      "entity_field_name": "Tipo de contrato",
      "entity_field_option_name": "Suporte Premium",
      "value": "true"
    }
  ]
}
```

**Example — checkbox with multiple named options:**
```json
{
  "ticket_number": "12345",
  "entities": [
    { "entity_field_id": 81, "entity_field_option_id": 11, "value": "true" },
    { "entity_field_id": 81, "entity_field_option_id": 12, "value": "false" },
    { "entity_field_id": 81, "entity_field_option_id": 13, "value": "true" }
  ]
}
```

### cancel_ticket
Cancel a specific ticket in Tiflux. A ticket with appointments cannot be cancelled (the API answers 422 `Already has appointments!`); an already cancelled ticket also answers 422. A cancelled ticket can be reopened with `reopen_ticket`. Works on one ticket per call. A batch takes 3 steps: list the whole filter with `list_tickets` (all pages, without waiting for "próximos"); before executing, show a summary (action, filters, total "são N tickets", a few examples); call once per ticket; a failure on one does not stop the others; if the platform already confirms writes with an execute button, show the summary alongside the calls without asking by text, otherwise ask before calling (same sentence in `update_ticket`, `close_ticket` and `reopen_ticket`).

**New in v2.81.0:** a timeout no longer repeats the cancel — the message says it may have been applied (see "Retentativa automática").

**New in v2.71.0:** a 422 shows the reason under `**Detalhes:**` (e.g. `• **base:** Already has appointments!`) instead of the tail "Verifique se o ticket existe"; `Código`/`Mensagem` are unchanged. The success message now says the ticket can be reopened with `reopen_ticket` (before: "não pode mais receber atualizações").

**New in v2.72.0:** known refusals (`at least one ticket answer to cancel`, `active equipment loans`) add a `**Como resolver:**` paragraph (see [Formato de erros](#formato-de-erros)); `Already has appointments!` stays only in `Detalhes:`.

**Parameters:**
- `ticket_number` (string, required): Ticket number to be cancelled (e.g., "37", "123")

**Example:**
```json
{
  "ticket_number": "84429"
}
```

### list_tickets
List tickets with filtering options. Catalog and priority are automatically shown in every ticket card — no extra API calls needed (already included in `GET /tickets` response). The listing already includes both the **opening** date/time (`Criado em`, with time in `rich`) and, when the ticket is closed or cancelled, the **closing** date/time (`Fechado em` in `rich`; `| fechado ...` suffix in `compact`) — there's no need to call `get_ticket` per ticket just to get these dates. On **open** tickets it also shows the **SLA deadline** (resolution, pending first attendance, and whether the SLA is paused) — no `get_ticket` per ticket is needed to know when each one is due. Each `rich` card also shows the **requestor** (`Solicitante: <name>`, omitted when the ticket has none). **New in v2.98.0 — who created each ticket (`Criado por`, both modes):** read from `created_by { id, name }` of `GET /tickets` (no extra call, never `GET /users/{id}` per ticket). `rich`: line `✍️ **Criado por:** Ana (via Whatsapp)` right after `Solicitante` (or `Cliente`); a deleted user or a user without a name shows `ID n`; a ticket created without a user (`created_by: null` — e-mail, AI Agent, recurrent activity) shows `sem usuário (via Email)`. `compact`: column `| criado por Ana` right **before** `| via <channel>` (`|` in the name becomes `/`; no column when `created_by` is null). With an older API that does not return `created_by`, the line and the column are omitted. For "who opened these tickets?" answer with `Criado por` (not `Solicitante`), without calling `get_ticket` per ticket. There is no filter or `group_by` by creator in the API. The API does not sort by SLA deadline: the consumer sorts. With `sla_expiring_before` + `limit: 200`, one page usually covers the whole desk.

**New in v2.81.0 (both `rich` and `compact`):** on **closed** tickets, the SLA verdict computed by the API in the list itself (since v2.90.0 in the product's terms: `SLA de solução cumprido`/`SLA de solução não cumprido` from `attend_sla_solution`, `SLA de atendimento cumprido`/`SLA de atendimento não cumprido` from `attend_sla` — before v2.90.0, `solução no prazo`/`fora do prazo` and `1º atendimento no prazo`/`fora do prazo`; desks without SLA show nothing); on every ticket, the **duration** (`durou Xd Yh` from creation to closing; `aberto há Xd` while open) and, when the API returns it, **who answered last** (`última resposta: cliente|atendente`, from `last_answer_type`; omitted when null). `compact` appends them at the **end** of the line (the first columns keep their positions); `rich` adds one line each (`🎯 **SLA:**`, `⏳ **Duração:**`, `💬 **Última resposta:**`), never glued to `Fechado em`/`Criado em`. Workaround for "no answer from the client for N days": `filter_by="open"` + `update_end_datetime=<today − N days>` and keep the `última resposta: atendente` items (items without `última resposta` have no data: report how many were left out) — approximate, since any update changes the update date.

**Parameters:**
- `desk_ids` (string, optional): Comma-separated desk IDs (e.g., "1,2,3") — **max 15**. Duplicates are removed and, above 15, only the first 15 are applied with a warning in the response. The same applies to `client_ids`, `stage_ids`, `responsible_ids` and `requestor_ids`.
- `desk_name` (string, optional): Desk/team name for automatic ID resolution. Accepts partial names — e.g. `"cansados"` resolves to `"Dev - Cansados"` (see Smart Name Resolution). **Prefer this field when the user references a name without qualifying the entity.**
- `client_ids` (string, optional): Comma-separated client (company) IDs (e.g., "1,2,3")
- `client_name` (string, optional): Client (company) name for automatic search. Use **only** when the user explicitly says "client", "company", or gives a known corporate name. For a person, prefer `requestor_email`.
- `stage_ids` (string, optional): Comma-separated stage IDs (e.g., "1,2,3")
- `stage_name` (string, optional): Stage name. **Requires a desk** (`desk_name` or `desk_ids`): stages belong to a desk, so `stage_name` without a desk returns a local error (it used to return every open ticket of the organization, ignoring the stage). With several desks in `desk_ids`, the stage is resolved in **each** desk and the API receives the union of the stage IDs; a desk without that stage is listed in a warning, and if no desk has it the error lists the available stages per desk. An exact name match (case/accent-insensitive) wins over partial matches (`"pendente"` → `"Pendente"`, even with `"Pendente cliente"` in the desk). Stages are fetched with `limit=200`. For stage filtering without a desk, use `stage_ids`.
- `responsible_ids` (string, optional): Comma-separated responsible (assigned attendant) user IDs (use when you already have the ID)
- `responsible_name` (string, optional): Responsible user name for automatic resolution. Works for both admin (via `GET /users`) and non-admin users (via attendant groups fallback). Use when the user says "assigned to" / "responsible" and gives a name.
- `requestor_ids` (string, optional): Comma-separated requestor (person who opened the ticket) IDs (e.g., "1,2,3"). Use for filtering by **person** (not company). Resolve the ID via `search_requestor`.
- `requestor_email` (string, optional): Email of the requestor (person who opened the ticket). Use when the user references a **person** or provides an email directly. Avoids a round-trip to resolve the ID. Accepts several comma-separated emails; case and surrounding spaces don't matter — the MCP sends them in lowercase (TiFlux stores requestor emails in lowercase and the API compares them exactly).
- `services_catalogs_item_ids` (string, optional): Comma-separated service catalog item IDs (e.g., "11,12,13"). Passthrough directly to the API — **max 15 IDs** (the `GET /tickets` limit; beyond that only the first 15 are applied, with a warning). Duplicates are removed. Use when you already know the IDs (via `search_catalog_item`). For name/area/catalog text search, use `catalog_query`.
- `catalog_query` (string, optional): Free-text search term to filter by service catalog. Matches partially against catalog name, area name, and item name server-side — a single term like `"security"` returns items from all areas/catalogs whose name contains that term. **Requires a desk** (`desk_id` or `desk_name`). For precise IDs, use `services_catalogs_item_ids`.
- `priority_ids` (string, optional): Comma-separated priority IDs (e.g., "17,18"). Passthrough directly to the API — **max 15 IDs** (the `GET /tickets` limit; duplicates removed). Use when you already know the IDs (via `list_desk_priorities`). For name-based search, use `priority_name`.
- `priority_name` (string, optional): Priority name for automatic fuzzy resolution (e.g., "high", "baixa"). **Requires a desk** (`desk_id` or `desk_name`). For direct IDs, use `priority_ids`.
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Items per page (default: 20, max: 200). Values above 200 are clamped to 200 (and below 1 to 1) before calling the API, so pagination hints match the page actually returned.
- `is_closed` (boolean, optional): Legacy status flag. Prefer `filter_by` for more granular control. `is_closed: true` = only closed; `is_closed: false` = only open.
- `filter_by` (string, optional): Status filter with precedence over `is_closed`: "open" (open tickets only), "closed" (resolved/closed, excludes cancelled), "canceled" (cancelled only — robust with custom status names), or "all" (all statuses). Rule: "all" = open + closed + cancelled; under `date_type="solved_in_time"` (only closed or cancelled tickets have a closing date), "all" returns closed + cancelled together. **If omitted with `date_type="solved_in_time"`, the MCP assumes `"closed"` and announces this in the response** — use `"all"` to include cancelled too.
- `date_type` (string, optional): Date axis for filtering: "created_at" (creation date, default) or "solved_in_time" (**closing date** — also recorded on cancellation; cleared again on reopen). Accepts timezone offsets beyond Z (e.g., `-03:00`). **`date_type="solved_in_time"` + `filter_by="open"` is contradictory — the MCP returns an error immediately, without calling the API.**
- `group_by` (string, optional): Aggregates the ticket COUNT instead of returning the list. One of 19 exact values: `day`, `week`, `month`, `desk`, `responsible`, `stage`, `client`, `status`, `origin` (**new in v2.96.0** — count per creation channel; see "`group_by` by dimension" below), `day,responsible`, `week,responsible`, `month,responsible` (no space after the comma — the API validates the exact string), `catalog`, `catalog_area`, `catalog_item` (**new in v2.89.0** — counted by the MCP, not sent to the API; **require one desk**; see "`group_by` by service catalog" below), and `sla`, `responsible,sla`, `desk,sla`, `requestor` (**new in v2.90.0** — counted by the MCP, not sent to the API; SLA compliance of closed tickets and unique requestors; see "`group_by` SLA compliance and unique requestors" below). "day"/"week"/"month" group by period (combine with `date_type` + date range); "desk" groups by desk; "responsible"/"stage"/"client"/"status" group by that dimension; "<period>,responsible" crosses period × responsible in **a single call, for any number of people** (do not filter by `responsible_ids` nor call once per person). The API returns `{ group_by, date_type, total, buckets }` — bucket shapes and the rendered output are described in "`group_by` by dimension and by period × responsible" below. Use for comparison/trend (e.g., "opened per day this week"), per-desk breakdowns, rankings ("who closed the most") and team-performance tables. **When `start_datetime`/`end_datetime` are provided and at least 1 bucket is returned, missing periods in the window are zero-filled (e.g., "2026-02" between "2026-01" and "2026-03" appears with count 0).** The window's labels use the calendar of the offset `start_datetime` was written in (`-03:00` → Brasília; `Z`/plain date → UTC), so no out-of-range row appears at the edges.
- `sla_expiring_before` (string, optional): Filters OPEN (and non-stopped) tickets whose RESOLUTION SLA (`solve_expiration`) is due before the given ISO 8601 datetime, including already overdue. Use for "SLA at risk" (e.g., pass end-of-today). Combine with `group_by=desk` for "desks with SLA at risk".
- `start_datetime` (string, optional): Start date/time filter in ISO 8601 format (e.g., "2024-05-15T00:00:00Z"). Filters tickets with date >= start_datetime
- `end_datetime` (string, optional): End date/time filter in ISO 8601 format (e.g., "2024-05-15T23:59:59Z"). Filters tickets with date <= end_datetime
- `search` (string, optional): Searches **whole words** in the ticket title and description, plus client name, desk name, responsible and ticket number. It does **not** search answers, internal communications or chats. Use the complete word, without abbreviating; with `search` and zero results the answer adds `A busca usa palavras inteiras do título e da descrição. Tente a palavra completa, sem abreviar.` Counts as a strong scope **when it has 3+ characters after trimming** (e.g. `filter_by="open"` + `search="API"` is accepted); a shorter term (`"ab"`) is still sent to the API, but only together with a desk or another scope. It **complements the desk, it does not replace it** — prefer `desk_name` + `search`.
- `update_start_datetime` (string, optional): Tickets updated at or after this ISO 8601 date/time. Like `search`, counts as a strong scope on its own (e.g. `filter_by="open"` + `update_start_datetime` is accepted without a desk).
- `update_end_datetime` (string, optional): Tickets updated at or before this ISO 8601 date/time. Also counts as a strong scope on its own.
- `created_by_way_of` (string, optional): Filter tickets by creation origin. Accepted values: `"web"` (Tiflux Web), `"agent"` (Agente), `"chat_widget"` (Chat Widget), `"whatsapp"` (WhatsApp), `"email"` (E-mail), `"external_form"` (Formulario Externo), `"mobile"` (Mobile), `"api"` (API), `"chat"` (Chat), `"recurrent_activity"` (Atividade Recorrente), `"trigger"` (Gatilho), `"ticket_group"` (Grupo de Tickets), `"ai_agent"` (Agente de IA). Invalid values are rejected locally without calling the API.

**Note:** At least one filter is required (desk, client, requestor, responsible, `stage_ids`, date range, update range, `search` with 3+ characters, SLA, catalog, priority, or `created_by_way_of`). `stage_name` alone is not a scope — it requires a desk. `created_by_way_of` is echoed in "Filtros aplicados" as `Origem (canal)`.

**Channel in `compact` (v2.87.0):** every compact line ends with `| via <channel>` (the `created_by_way_of` text returned by the API, e.g. `via Whatsapp`) — always the **last** column, after `fechado`, SLA, the analytic suffixes and (v2.98.0) `| criado por <name>`, so the first columns keep their positions. Example: `... | aberto há 2d | criado por Ana | via Whatsapp`.

**Tickets license (403 `40304`):** the API checks the Tickets license **per user**. `list_tickets` and `get_ticket` (and every tool that handles `40304`: appointments, contracts, desks, client health, ticket sub-resources) answer with the same text, keeping the `Código:` and `Mensagem:` lines:
```
**Código:** 403 (erro 40304)
**Mensagem:** Seu usuário não tem a licença Tickets. A consulta de tickets não está disponível para ESTE usuário; não é falta de dado nem de módulo da organização. Peça ao administrador para habilitar a licença Tickets no seu usuário.
```

**Guard-rails for `date_type="solved_in_time"`:**
- If `filter_by` is **not** provided, the MCP assumes `filter_by="closed"` and announces it in the response (e.g., "Status: Fechados — assumido; use 'all' para incluir cancelados"). Use `filter_by="all"` to include cancelled tickets too.
- If `filter_by="open"` is explicitly passed with `solved_in_time`, the MCP returns an error immediately — this is a contradictory combination (a ticket can't be both "resolved" and "open").

**Common recipes:**

| User question | Recommended call |
|---|---|
| "closed per month in desk X" | `desk_name` + `date_type="solved_in_time"` + `filter_by="closed"` + `group_by="month"` |
| "closed per week × responsible in the last 3 months in desk X" | `desk_name` + `date_type="solved_in_time"` + `filter_by="closed"` + `group_by="week,responsible"` + period — one call, any number of people |
| "open tickets per stage in desk X" | `desk_name` + `filter_by="open"` + `group_by="stage"` |
| "how many tickets came in by WhatsApp and by e-mail in November?" | `group_by="origin"` + November (+ `desk_name` for one desk) — one call, no paging, not one call per channel; then "list the WhatsApp ones" → `created_by_way_of="whatsapp"` |
| "opened today in desk X" | `desk_name` + `date_type="created_at"` + `filter_by="all"` + period |
| "cancelled in the period" | `filter_by="canceled"` + `date_type="solved_in_time"` + `desk_name` — the period alone would be accepted, but for cancelled tickets ask for the desk if the user did not give one |
| "João's tickets" (person who opened them) | `requestor_email` or `requestor_ids` |
| "tickets assigned to João" | `responsible_name="João"` |
| "this semester vs last" | `get_tickets_comparison` |
| "which tickets' SLA is due today in desk X?" | `desk_name` + `sla_expiring_before=<end of today>` + `limit=200` — each line already shows the deadline or `pausado` (1 call) |
| "open tickets in desk X about API" | `desk_name` + `filter_by="open"` + `search="API"` (whole word in title or description; answers are not searched) |
| "tickets updated since Monday in desk X" | `desk_name` + `update_start_datetime` |
| "% of SLA met per agent in November in desk X" | `desk_name` + `group_by="responsible,sla"` + November — one call (`filter_by` and `date_type` are assumed) |
| "Fulano's SLA in November" | `responsible_name="Fulano"` + `group_by="sla"` + November (not `sla_expiring_before`, which is for open tickets) |
| "how many closed late in 2025 in desk X?" | `desk_name` + `group_by="sla"` + 2025 — not met = with SLA − met (no paging) |
| "desks that met SLA the least this quarter" | `group_by="desk,sla"` + quarter |
| "how many different requestors opened tickets in November in desk X?" | `desk_name` + `group_by="requestor"` + `date_type="created_at"` + `filter_by="all"` + November |
| "open tickets without a client answer for 5 days in desk X" | `desk_name` + `filter_by="open"` + `update_end_datetime=<today − 5 days>`; keep `última resposta: atendente` (approximate) |

**Zero-result diagnostics:** When the response is empty (no tickets), the MCP automatically runs up to 2 sonda API calls to tell the AI *why* — whether it's the status filter, the date range, or a genuine zero for this scope.

**Compact line (`compact`, explicit or automatic):** one line per ticket — `#N title | client | desk | status | stage | responsible | priority | catalog | criado YYYY-MM-DD`, e.g. `#10000 Impressora não imprime em rede (0) | Cliente 00 | Suporte N2 | Aberto | Em atendimento | Técnico 00 | Alta | Infraestrutura › Impressoras › Manutenção | criado 2026-09-01`. The creation date is the day in Brasília time (`America/Sao_Paulo`), not the UTC day — a ticket created at 22:00 in Brasília stays on that day. Missing fields show `—`. The description is not included; use `get_ticket #N` for it.

When the ticket is closed or cancelled (`sla_info.solved_in_time` present), the compact line gets a `| fechado <date -03:00>` suffix (e.g. `| fechado 2026-09-22T18:45-03:00`) and the `rich` card gets an extra `✅ **Fechado em:** <date, time — Brasília>` line right after `📅 **Criado em:**` (which now also shows the time, not just the date, in Brasília time).

**New in v2.72.0:** the `rich` card gains `🙋 Solicitante: <name>` (from `requestor.name`) and loses the `📄` description summary (the list endpoint never returns the description, so the line was dead code).

**New in v2.64.0:** SLA deadline per open ticket (with ` (estourado)` when already breached), `search` / `update_start_datetime` / `update_end_datetime` filters (`search` alone needs 3+ characters to skip the desk), weekly buckets with dates, and `compact` dates in Brasília time with offset (`-03:00` instead of `Z`).

**SLA deadline (open tickets only, from `sla_info` already in `GET /tickets`):**
- `compact`: `| resolução vence <date -03:00>` when there is a resolution deadline; `| atendimento vence <date -03:00>` while the first-attendance deadline is still ahead; `| pausado` when the SLA is stopped. When a deadline has **already passed** and the API flags the SLA as breached (`attend_sla_solution` / `attend_sla` = `false`), the date gets ` (estourado)` — same term as `get_ticket` compact. A past attendance deadline is only shown when breached (attended late or still pending — both are a breach); attended in time → omitted. A future deadline carries no verdict (the API doesn't tell whether the first attendance already happened). E.g. `… | resolução vence 2026-11-12T08:14-03:00 (estourado) | atendimento vence 2026-10-28T16:31-03:00 (estourado)`. E.g. `#102525 … | criado 2026-10-28 | resolução vence 2026-11-12T08:14-03:00 | pausado`.
- `rich`: an extra line `⏰ **Resolução vence:** 12/11/2026, 08:14:10 · atendimento <date> · SLA pausado` (parts only when present, each date followed by ` (estourado)` under the same rule as `compact`; `⏰ **SLA pausado**` alone when there is no deadline).
- Closed tickets and desks without SLA: unchanged.

**Example — SLA due today in desk X (one call):**
```json
{
  "desk_name": "Suporte",
  "sla_expiring_before": "2026-11-13T23:59:59-03:00",
  "limit": 200
}
```

**Weekly `group_by`:** buckets show the week dates, e.g. `2026-W33 (10/08–16/08):5` in `compact` and `| 2026-W33 (10/08–16/08) | 5 |` in `rich` (ISO Monday–Sunday).

**`group_by` by dimension and by period × responsible (new in v2.67.0 — requires the API release that accepts these values; an older API answers `422` with its own message):**

| `group_by` | API bucket | Notes |
|---|---|---|
| `day` / `week` / `month` | `{ period, count }` | unchanged |
| `desk` | `{ period: <desk name>, count }` | unchanged |
| `responsible` | `{ period: <name>, responsible_id, count }` | `period`/`responsible_id` = `null` → tickets without a responsible, shown as `(sem responsável)` |
| `client` | `{ period: <name>, client_id, count }` | |
| `stage` | `{ period: <stage name>, stage_id, desk: <desk name>, count }` | stages are per desk: the same name in two desks = two rows |
| `status` | `{ period: <status name>, status_id, desk, count }` | statuses are per desk too |
| `origin` (v2.96.0) | `{ period: <channel label>, count }` | creation channel (`created_by_way_of`: "Tiflux Web", "Whatsapp", "Email", "Chat Widget", "Tiflux API"…); `period: null` → tickets without a channel, shown as `(sem canal de origem)`; no ID |
| `day,responsible` / `week,responsible` / `month,responsible` | `{ period: 'YYYY-MM-DD' \| 'IYYY-Www' \| 'YYYY-MM', responsible: <name>, responsible_id, count }` | only pairs with tickets (no zeros); `date_type` works as in the temporal modes |

- **Dimensions** (`responsible`, `stage`, `client`, `status`) are sorted by **count, descending** (ties by name); `stage`/`status` with more than one desk in the result are sorted by desk and then by count. The group key is the **ID**: namesakes stay on separate rows and are never summed by name. Default stage/status names come as the API returns them (e.g. "Opened", "Closed"). The title has no date-axis suffix (same as `desk`); the date axis is in the applied-filters block.
  - `rich`: `| Responsável | ID | Quantidade |` (`client`: `| Cliente | ID | Quantidade |`); `stage`/`status`: `| Estágio | Mesa | ID | Quantidade |`. Use the ID to drill down with `responsible_ids` / `stage_ids` / `client_ids`.
  - `compact`: `Contagem por responsável (total 48): Bruno Lima #456:40 · Ana Souza #123:5 · (sem responsável):3`; `stage`/`status`: `Em andamento [Suporte] #789:12`.
  - `origin` (v2.96.0): each channel carries the slug of the `created_by_way_of` filter that lists those tickets — `rich`: `| Canal de origem | Filtro | Quantidade |` with `| Whatsapp | created_by_way_of="whatsapp" | 2 |`; `compact`: `Contagem por canal de origem (total 5): Whatsapp (whatsapp):2 · Chat (chat):1 · Email (email):1 · (sem canal de origem):1`. A label the MCP does not know (a new channel in the API) is shown without a slug. Inherits every filter; with `created_by_way_of` too, a single group comes back.
- **Period × responsible**: one row per `responsible_id` (a bucket without ID is keyed by the responsible's name, so different people are never summed; no ID and no name = `(sem responsável)`), sorted by total descending. With `start_datetime`/`end_datetime`, the columns are every period of the window (a period with no ticket is a column of zeros); without them, only the periods returned.
  - `rich`, up to 16 periods (13 weeks of a quarter, 12 months of a year): pivot table `| Responsável | 2026-W36 (31/08–06/09) | … | Total |`, one row per person (`Ana Souza #123`), absent cells as `0`, and a final `| **Total** |` row.
  - `rich` with more than 16 periods (e.g. `day,responsible` over a quarter) and `compact` always: a `Períodos:` line with every label of the window (weeks with their dates) followed by one line per person with only the non-zero periods — `Ana Souza #123 (total 40): 2026-W44:3 · 2026-W45:5` (a period missing from the person's line = 0). When the window has too many periods for the line (~6k characters, e.g. more than ~460 days), the list is abbreviated and ends with `… +N períodos omitidos da lista (até <last period>)`; each person's line still carries every period with tickets. In `rich`, a notice suggests a coarser granularity (`week,responsible` / `month,responsible`) or a smaller window.
- **Response ceiling**: the API returns every group without pagination, so the whole output (header, `Períodos:` line and rows) is kept within ~40k characters, cut on a row boundary, and ends with `… +N grupos não exibidos, somando X tickets (total geral T)` (`responsáveis` instead of `grupos` in period × responsible) — shown + not shown always equals the total. Names coming from the API are flattened to a single line and, in the `compact` and per-line formats, a `·` inside a name is escaped as `\·`, so a name can never forge an entry. A `rich` output that would exceed the ceiling without an explicit verbosity switches to `compact` first (with the automatic-compact notice); an explicit `rich` is only cut.

**`group_by` by service catalog — exact in the period (new in v2.89.0):** `catalog`, `catalog_area` and `catalog_item` count tickets per service catalog, catalog area and catalog item, **exactly**, for any period (last week, last month, last quarter) and with the same filters as the call (`date_type`, `filter_by`, client, responsible…). The API has no catalog `group_by` yet, so, until it does, the MCP **reads the tickets of the slice** and counts them by the catalog stored in each ticket; this `group_by` is never sent to the API:

1. **Requires one desk** (`desk_name` or a single `desk_ids`). Without a desk (or with several desks) the MCP returns a validation error asking for the desk, without calling the API.
2. Reads the slice in pages (`GET /tickets` with the same filters, `limit=200`, `offset` 1..N; concurrency 4, 40 s budget) and groups each ticket by its `services_catalog` (`catalog_name`, `area_name`, `item_name`, `id`) — the same data shown in the listing's `Catálogo: X › Y › Z` line. A ticket in an item that is inactive or was removed from the desk counts in its own item, area and catalog; tickets without catalog are the row `(sem catálogo)`. **The rows add up to the slice total.**
3. Rows are labelled `Catálogo`, `Catálogo › Área` (namesake areas in different catalogs never merge) and `Catálogo › Área › Item`, from the highest count to the lowest; the item row carries the `services_catalogs_item_id` to follow up with `services_catalogs_item_ids` (rich: `| Catálogo › Área › Item | ID | Quantidade |`; compact: `TI › Redes › VPN #21:6`; namesake items stay in separate rows by ID).
4. **Up to 2,000 tickets in the slice per call (10 pages).** The first page brings the total (`X-Total-Items`); above 2,000 **nothing is counted** (no partial count): the answer is an error with the total found (`**Mensagem:** O recorte tem N tickets…`) asking to shorten the period (e.g. one month at a time) or narrow the slice (`filter_by`, `services_catalogs_item_ids`, responsible, client, stage).
5. `catalog_query` keeps only the tickets whose catalog, area or item contains the term (case- and accent-insensitive — the same rule as the desk item search); it filters after reading, so it does not reduce the 2,000 limit. `services_catalogs_item_ids` alone (up to 15) goes to the API as a filter. `catalog_query` + `services_catalogs_item_ids` count the **union** (tickets matching the term or in one of the IDs), the same as the plain listing.
6. If a page fails, the time budget runs out or the API answers `429` (after the HTTP client's own retry; the MCP then stops reading to protect the organization's quota of 120 requests/min) midway, the count is **partial** and says so: `⚠️ Contagem PARCIAL: lidos X de N tickets do recorte (…)`. The same happens when the slice changes during the read (pagination is by offset: a ticket repeated between pages, or fewer tickets read than the total, means one may have been skipped): `(o recorte mudou durante a leitura …)`. A failure on the first page is an error (`Código`/`Mensagem`).
7. **Cost:** up to 10 `GET /tickets` calls (one per page of 200). Make **one call at a time**, not in parallel. Same output format and ~40k ceiling as the other dimensions; zero tickets → the usual `nenhum ticket no período/filtros informados` text. Provisional until the API delivers the catalog `group_by` (#104890).

**`group_by` SLA compliance and unique requestors (new in v2.90.0):** `sla`, `responsible,sla` and `desk,sla` give the **SLA compliance** ("Cumprimento de SLA", the product's report) of the **closed** tickets of the slice — for the whole slice, per responsible or per desk —, and `requestor` counts tickets per requestor with the number of **unique requestors**. The API has no SLA or requestor `group_by` (`group_by=sla` answers `422`), but every item of `GET /tickets` carries `sla_info` (verdict computed by the API) and `requestor`; so the MCP **reads the slice** the same way as the catalog `group_by` (pages of 200, up to **2,000 tickets** per call, 40 s budget, stop on `429`, partial count with `⚠️ Contagem PARCIAL`, error above 2,000 asking to shorten the period) and counts. These values are never sent to the API, **do not require a desk** and inherit every filter of the call (desk, client, responsible, catalog, priority, stage, period).

Rules of the SLA compliance (they mirror the product's "Cumprimento SLA" report):
1. **Closed only.** `filter_by` omitted → `"closed"` is assumed (with a warning). `"open"`, `"canceled"` or `"all"` → local error without calling the API (the listing also gives a verdict for cancelled tickets, which the product's report excludes); for open tickets the error points to `sla_expiring_before`.
2. **Date axis = closing date.** `date_type` omitted → `"solved_in_time"` is assumed (with a warning). An explicit `date_type="created_at"` is respected and the title says `(data de criação)`.
3. **One denominator per SLA.** `attend_sla_solution` / `attend_sla`: `true` = cumprido (met = within the deadline), `false` = não cumprido, both `null` = **sem SLA** (desk without SLA), out of both percentages. Each SLA has its own denominator.
4. **Sem prazo de solução** (solution verdict `null` with an attendance verdict — the solution deadline was disabled or paused on the ticket, or the desk's policy does not cover it): out of the solution %, counted in the attendance %. The product's report counts it as não cumprido; when there is at least one case the output says so in a `⚠️` line.
5. **Responsible = current responsible of the ticket** (the only one the API exposes); the output states it. Key = ID (namesakes in separate rows); tickets without responsible are `(sem responsável)`. Sorted by closed tickets, highest first; the **`Total do recorte` row comes first** (it survives the ~40k cut, `… +N grupos não exibidos`).
6. Percentages with 1 decimal in pt-BR (`85,7%`); denominator 0 → `—`, never `0%`.

`responsible,sla` output (`rich`):
```
**📊 Cumprimento de SLA por responsável** (data de fechamento) — 217 tickets fechados
Responsável = responsável atual do ticket. Cancelados e mesas sem SLA ficam fora do percentual.

| Responsável | ID | Fechados | SLA de solução cumprido | % | SLA de atendimento cumprido | % | Sem SLA | Sem prazo de solução |
|---|---|---|---|---|---|---|---|---|
| **Total do recorte** | — | 217 | 61 de 124 | 49,2% | 84 de 125 | 67,2% | 92 | 1 |
| Guilherme Lima | 1012659 | 68 | 23 de 48 | 47,9% | 32 de 48 | 66,7% | 20 | 0 |
…
⚠️ 1 ticket sem prazo de solução (tem SLA de atendimento, mas o de solução foi desativado, pausado ou não cobre a mesa): fora do % de solução (o relatório "Cumprimento SLA" do TiFlux conta como não cumprido).
```
(`Sem prazo de solução` column only when there is a case.) `compact`: first line `Cumprimento de SLA por responsável (data de fechamento; 217 fechados): solução 61/124 (49,2%) · atendimento 84/125 (67,2%) · sem SLA 92 · sem prazo de solução 1`, then one line per group, `Guilherme Lima (ID 1012659): fechados 68 · solução 23/48 (47,9%) · atendimento 32/48 (66,7%) · sem SLA 20` — no line starts with `#`.

`requestor` works with any `filter_by`, but **without `filter_by` the API returns only OPEN tickets**: the output then echoes `Status: Abertos — só abertos; use filter_by="all" para incluir fechados (padrao)` and a `⚠️ Contou só tickets ABERTOS (sem \`filter_by\`)…` warning. For "who opened tickets", use `date_type="created_at"` + `filter_by="all"`. Key = the requestor's e-mail (case-insensitive), else the ID, else the name — many tickets carry a requestor without registration (`id` null, only name/e-mail), so the same e-mail with and without ID is one row (with the ID), and the same ID with and without e-mail too (when that ID has exactly one e-mail in the slice); namesakes with different e-mails/IDs stay in separate rows; label = name + e-mail + ID; tickets without requestor are `(sem solicitante)`, outside the unique count. `compact`: `Solicitantes únicos: 41 (230 tickets). Ana <ana@acme.com> (ID 12): 18 · …`; `rich`: `**Solicitantes únicos: 41**` in the header and a `| Solicitante | E-mail | ID | Tickets |` table. Zero tickets → the usual `nenhum ticket no período/filtros informados` text.

**Example — % of SLA met per agent in November in a desk (one call):**
```json
{
  "desk_name": "Suporte",
  "group_by": "responsible,sla",
  "start_datetime": "2026-11-01T00:00:00-03:00",
  "end_datetime": "2026-11-30T23:59:59-03:00"
}
```

**Example — tickets per catalog area in a desk, last quarter (one call):**
```json
{
  "desk_name": "Suporte",
  "date_type": "created_at",
  "filter_by": "all",
  "start_datetime": "2026-09-01T00:00:00-03:00",
  "end_datetime": "2026-11-30T23:59:59-03:00",
  "group_by": "catalog_area"
}
```

**Example — closed per week × responsible, last 3 months (one call):**
```json
{
  "desk_name": "Suporte",
  "date_type": "solved_in_time",
  "filter_by": "closed",
  "group_by": "week,responsible",
  "start_datetime": "2026-09-01T00:00:00-03:00",
  "end_datetime": "2026-11-30T23:59:59-03:00"
}
```

**Example — open tickets per stage:**
```json
{
  "desk_name": "Suporte",
  "filter_by": "open",
  "group_by": "stage"
}
```

**Example — tickets per creation channel in November (v2.96.0):**
```json
{
  "group_by": "origin",
  "start_datetime": "2026-11-01T00:00:00-03:00",
  "end_datetime": "2026-11-30T23:59:59-03:00"
}
```

**Volume guard:** When the total (`X-Total-Items`) exceeds 500 tickets in a regular listing (without `group_by`), the response appends an instruction not to paginate for analysis — use `group_by` or `get_tickets_comparison` instead. This threshold is set at 500 in `LIST_TOTAL_WARN_THRESHOLD`.

**Catalog filter note:** `catalog_query` uses server-side partial matching against catalog, area, and item names simultaneously — one term matches items from multiple areas. The MCP paginates all results and resolves to item IDs before calling `GET /tickets`. Because `GET /tickets` accepts **at most 15** `services_catalogs_item_ids` (Swagger error `42201` otherwise), if the query resolves to more than 15 items only the first 15 are applied and a warning is returned (the result may be incomplete). For surgical precision, discover IDs via `search_catalog_item` and pass a narrow set via `services_catalogs_item_ids`.

**Example — filter by catalog query:**
```json
{
  "desk_name": "Support",
  "catalog_query": "security"
}
```

**Example — filter by priority and catalog (IDs):**
```json
{
  "desk_ids": "1",
  "priority_ids": "17",
  "services_catalogs_item_ids": "11,12"
}
```

**Example — filter by requestor email:**
```json
{
  "requestor_email": "joao@empresa.com",
  "is_closed": false
}
```

**Date Filtering Examples:**
```json
// List tickets created in a specific date range (including closed ones)
{
  "desk_name": "Support",
  "date_type": "created_at",
  "start_datetime": "2024-01-01T00:00:00Z",
  "end_datetime": "2024-01-31T23:59:59Z",
  "is_closed": true
}

// List tickets resolved in a specific period
// (filter_by="closed" assumed automatically; use "all" to include cancelled)
{
  "desk_name": "Support",
  "date_type": "solved_in_time",
  "start_datetime": "2024-01-01T00:00:00Z",
  "end_datetime": "2024-01-31T23:59:59Z"
}
```

### get_tickets_comparison
Compare ticket COUNTS between two time periods in a single call. Returns totals, absolute delta (Δ), and percentage change (Δ%) for each bucket (day/week/month/desk).

**When to use vs `list_tickets`:**
- **To COUNT/COMPARE/TREND** → use `get_tickets_comparison`. One MCP call, 2 API requests, answer in hundreds of tokens.
- **To VIEW individual items** → use `list_tickets` without `group_by`.

**Default comparison period (calendar-aligned):** If `compare_start_datetime`/`compare_end_datetime` are not provided, the comparison period is the immediately preceding one with the **same number of days/weeks/months**, aligned to the calendar in the UTC offset you wrote `start_datetime` in (the offset is kept in the dates sent to the API):
- `month`: start and end both shifted back N months (`2026-04-01..2026-09-30` → `2025-10-01..2026-03-31`); the end is shifted as `(end_datetime + 1s) − N months − 1s`, so a full-month window still ends at `start_datetime − 1s` and a partial window keeps the same length and number of months (`2026-09-01..2026-10-01T00:00` → `2026-07-01..2026-08-01T00:00`, not Jul 1–Aug 31). End-of-month is clamped, without rollover (Mar 31 − 1 month = Feb 28; May 31 − 3 months = Feb 28). Never overlaps the main period.
- `week`: the whole window shifted back 7·N days (`W36–W40` → `W31–W35`), keeping the weekday even when the window starts mid-week.
- `day`: the whole window shifted back N days (7 days → the 7 days before).
- `desk`: same duration in ms (`compare_end = start_datetime − 1s`).

**Fixed in v2.50.1:** the automatic window used the same duration in ms for every `group_by`, so a month/week window started inside a partial period (e.g. `2026-04..2026-09` compared against `2025-09-30..2026-03-31`, whose first label is the partial `2025-09`) and every row was paired with the wrong month.

**Default `filter_by` by `date_type`:**
- `created_at` (default): `filter_by="all"` — historical comparisons count all statuses (open, closed, cancelled).
- `solved_in_time`: `filter_by="closed"` — comparisons by closing date assume resolved tickets; use `filter_by="all"` to include cancelled too. Rule: `"all"` = open + closed + cancelled; under `solved_in_time` (only closed or cancelled tickets have a closing date) that means closed + cancelled. This aligns with `list_tickets` so both tools return the same number for the same query.

**Periods without tickets show up as 0 on both sides.** The API simply omits a period that had no ticket (it never returns `count: 0`) — without zero-filling, a gap in the middle of either period shifts every following row by one position, making the delta (Δ) wrong for the rest of the table. This tool fills every missing `day`/`week`/`month` bucket (not `desk`, which is matched by desk name instead) inside each period's own window before pairing the two sides, so a month/week/day with zero tickets always appears explicitly with `0`, in both the current and the comparison column.

**Calendar frame of the period labels:** the expected day/week/month labels of both windows are derived in the same UTC offset you wrote `start_datetime` in — `-03:00` → Brasília calendar (the timezone the API groups by); `Z` or a plain date (`2026-01-01`, read as UTC by the API) → UTC calendar. So `2026-01-01`..`2026-03-31` (or `...Z`) gives exactly Jan/Feb/Mar paired with Oct/Nov/Dec, with no out-of-range row. If the API returns a real bucket outside the derived window (e.g., a ticket on Dec 31 at 22:00 Brasília time when the bounds are in `Z`), it is kept at the end of the table, never dropped.

**Row labels — `current ↔ previous`:** day/week/month rows are paired by position, so each row shows both labels (`2026-05 ↔ 2025-11`) in the column `Período (atual ↔ anterior)`. When one side has fewer periods, the missing side is shown as `—` (`— ↔ 2026-W36` or `2026-05 ↔ —`). With the automatic comparison period both sides always have the same number of rows; this only happens when you pass explicit `compare_start_datetime`/`compare_end_datetime` covering a different number of periods — in that case the per-row Δ of the extra row is not meaningful, and the totals compare windows of different lengths (they are only comparable if your two windows have the same length). In `compact`, rows keep the current label (`2026-05:3/1`) and a row that exists only on the previous side is prefixed with `ant.` (`ant.2026-W36:0/2`). `desk` rows are matched by desk name and keep the plain name.

**Parameters:**
- `start_datetime` (string, required): Start of the main period (ISO 8601, e.g., "2026-01-01T00:00:00Z" or "2026-01-01T00:00:00-03:00")
- `end_datetime` (string, required): End of the main period (ISO 8601, e.g., "2026-06-30T23:59:59Z")
- `compare_start_datetime` (string, optional): Start of comparison period (ISO 8601). Must be provided with `compare_end_datetime` (complete pair). If omitted, the preceding period with the same number of days/weeks/months (calendar-aligned) is used automatically; `desk` uses the same duration.
- `compare_end_datetime` (string, optional): End of comparison period (ISO 8601). Pair with `compare_start_datetime`.
- `group_by` (string, optional): Granularity — "day", "week", "month" (temporal buckets) or "desk" (per-desk breakdown, useful for "which desk grew"). Default: "month".
- `date_type` (string, optional): Time axis applied to both periods — "created_at" (creation date, default) or "solved_in_time" (closing/resolution date). Consistent across both calls automatically. Accepts timezone offsets beyond Z (e.g., `-03:00`).
- `filter_by` (string, optional): Status filter — "open", "closed", "canceled", or "all". Default depends on `date_type`: "all" for `created_at`; "closed" for `solved_in_time`. Use "all" with `solved_in_time` to include cancelled tickets in the count.
- `desk_ids` (string, optional): Comma-separated desk IDs (max 15). Alternative to `desk_name`.
- `desk_name` (string, optional): Desk/team name for automatic ID resolution. Accepts partial names.
- `client_ids` (string, optional): Comma-separated client (company) IDs (max 15).
- `client_name` (string, optional): Client (company) name for automatic resolution.
- `responsible_ids` (string, optional): Comma-separated responsible user IDs (max 15). Passthrough.
- `requestor_email` (string, optional): Requestor email filter (comma-separated for several). Case and surrounding spaces don't matter — the MCP sends the emails in lowercase.
- `priority_ids` (string, optional): Comma-separated priority IDs (max 15). Passthrough.
- `services_catalogs_item_ids` (string, optional): Comma-separated catalog item IDs (max 15). Passthrough.

**Filters echo and ID cap (v2.72.0):** the `Filtros aplicados` block now lists every filter sent to the API — besides desk, client, date type and status, also `Responsável`, `E-mail do solicitante` (as sent, in lowercase), `Prioridade` and `Item de catálogo`. Every `*_ids` filter is deduplicated and, above 15 IDs, only the first 15 are sent **with a warning in the response** (`O filtro de mesa (desk_ids) recebeu 16 IDs…`) — before, the cut was silent.

**Example — compare last 6 months vs the 6 before (automatic calendar-aligned period: Jul–Dec 2025):**
```json
{
  "start_datetime": "2026-01-01T00:00:00Z",
  "end_datetime": "2026-06-30T23:59:59Z",
  "group_by": "month"
}
```

**Example — compare two explicit periods for a specific desk:**
```json
{
  "start_datetime": "2026-01-01T00:00:00Z",
  "end_datetime": "2026-06-30T23:59:59Z",
  "compare_start_datetime": "2025-07-01T00:00:00Z",
  "compare_end_datetime": "2025-12-31T23:59:59Z",
  "group_by": "month",
  "desk_name": "Support"
}
```

**Example — which desk grew the most (group_by=desk):**
```json
{
  "start_datetime": "2026-01-01T00:00:00Z",
  "end_datetime": "2026-06-30T23:59:59Z",
  "group_by": "desk",
  "filter_by": "all"
}
```

**Rich response example:**
```markdown
**📊 Comparação de tickets por mês** — por data de criação

| | Período atual | Período anterior | Δ |
|---|---|---|---|
| **Total** | **15** | **12** | **+3 (+25%)** |

| Período (atual ↔ anterior) | Atual | Anterior | Δ | Δ% |
|---|---|---|---|---|
| 2026-01 ↔ 2025-07 | 10 | 8 | +2 | +25% |
| 2026-02 ↔ 2025-08 | 5 | 4 | +1 | +25% |

*✅ Dados obtidos da API TiFlux em tempo real*
```

**Compact response example:**
```
Comparação por mês — por data de criação: atual 15 vs anterior 12 → Δ +3 (+25%)
Buckets (atual/anterior): 2026-01:10/8 · 2026-02:5/4
```

### get_tickets_feedback_report
Relatório de avaliações de atendimento (CSAT) de tickets com comparação automática de período. Retorna métricas de satisfação (média, avaliados, finalizados, taxa de resposta) com deltas entre dois períodos, e opcionalmente a lista de tickets avaliados com comentários.

**Comparison period in `compact` (v2.97.1):** the summary gains its own line, previous → current, with the variation, e.g. `Variação (comparação → atual): média 4.2 → 4.5, Δ +0.3 (+7.1%) | respondidos 64.3% → 66.7%, Δ +2.4 p.p. (+3.7%)`. For the response rate, the absolute variation is in percentage points (`p.p.`) and the one in parentheses is relative. Before, `compact` only showed the previous number of evaluations. A period with no evaluations (or a value that is not a number) shows `—`, and the variation is only shown when both periods have evaluations. With `group_by`, the line refers to the total and comes before the group table. `rich` is unchanged.

**Group by attendant, client, or desk (`group_by`, v2.97.0):** one call returns one row per group with evaluations, average (2 decimals) and ratings 1-2 (count and %). Values: `responsible`, `client`, `desk`. The MCP reads the evaluation list itself (200 per page, up to **5 pages = 1,000 evaluations**, 2 pages at a time, within a 40 s budget counted from the start of the call; each page has one attempt of `min(50 s, time left)` and is not requested with less than 5 s left) and groups by ID (the name is the label; a missing responsible/client shows as "Sem atendente"/"Sem cliente"). Order: groups with 3+ evaluations by average ascending (worst first, ties by more evaluations), then the groups with fewer than 3, marked `poucas avaliações`. A coverage line is always shown: `Cobertura: todas as 340 avaliações do período.` or, when partial, `Cobertura: 1.000 de 1.340 avaliações lidas (5 páginas); grupos calculados sobre o lido.` with the reason (page cap, time, or a page that timed out) and how to reduce the cut (shorter period or a filter). With `group_by`, `include_list`/`offset`/`limit` are ignored (summary + group table, no item list); the comparison period stays only in the total (groups are for the main period). A value outside the enum is a local `Problema`/`Como resolver` error, without calling the API. A page-1 error (403/422/timeout) keeps the usual error; an API error on a later page (e.g. `429`) is also an error, naming the page (`página N da lista do período principal`), and stops the pages not yet requested; a timeout/network failure on a later page becomes a partial result. An evaluation repeated between pages (the list moved during the read) is counted once. Above ~40k characters (e.g. `group_by="client"` with hundreds of clients) the table is cut at the end of a row, with a line saying how many groups were left out (the best-rated and the ones with few evaluations). The table is the same in `rich` and `compact`.

```
**Por atendente** (período principal; comparação só no total)
Cobertura: todas as 340 avaliações do período.
| Atendente | Avaliações | Média | Notas 1-2 |
|---|---|---|---|
| Ana (#12) | 48 | 3,90 | 6 (12,5%) |
| Bruno (#15) | 3 | 4,33 | 0 (0%) |
| Carla (#20) | 2 | 5,00 | 0 (0%) · poucas avaliações |
```

`responsible_ids` with several IDs still returns **one summed summary** (not one per person): use `group_by` for per-person averages. **Evaluation is not attendance:** for how many tickets each person handled, use `list_tickets` with `group_by="responsible"`.

With `include_list` in `compact`, the list is one line per item: `ticket|cliente|responsavel|mesa|nota|data|comentario`.

**When to use vs other tools:**
- **CSAT / satisfaction ratings for TICKETS** → `get_tickets_feedback_report` (this tool)
- **CSAT / satisfaction ratings for CHATS** → `get_chats_feedback_report`
- **Ticket count / trend comparison** → `get_tickets_comparison`

**Default comparison period:** if `compare_start_date`/`compare_end_date` are not provided, the comparison period is the immediately preceding period of the same duration. Provide only `start_date` and `end_date` and the comparison window is calculated automatically.

**Single-day report:** `start_date == end_date` is accepted (e.g. "how was ticket satisfaction yesterday?"). The default comparison period in that case is the previous day.

**Dates are whole UTC days** — time and timezone are ignored by the API.

**No evaluations in a period:** when a period has zero evaluated tickets, the average rating and response rate show as `—` (not `0.0`) — no evaluation happened, it's not a real zero.

**No filter by rating in the API** — to filter by rating, use `include_list=true` and filter the returned list by `rating` client-side.

**Enrichment workflow:**
1. Run with `include_list=true` to get the list of evaluated tickets (with ticket number and title, `rating`, `revised_in_time`, client, responsible, desk, and `comments`).
2. For full ticket details (history, SLA, replies) → use `get_ticket` or `list_ticket_answers` with the number from the `#` column.
3. The `comments` field (evaluation comment) is already in the list — no further enrichment needed for comments.

**`#` column = ticket number:** the list shows `ticket_number` (the number used by `get_ticket`) plus the ticket title (truncated at 60 chars in `rich`); the `compact` line starts with the ticket number (`ticket|cliente|...`). The evaluation's own `id` is not shown (it used to be displayed as if it were the ticket number).

**Note:** The `comments` field is plural and may be an empty string `""` when the client did not leave a comment.

**Note:** This report requires **administrator/reports permission** — non-admin API keys receive 403.

**Slow report (v2.83.0):** the main and comparison periods are fetched in parallel, each with a single attempt of up to 50 s (no retry). On timeout (`**Código:** TIMEOUT`) the title says which period was too slow and the message asks for a smaller cut: a shorter period, or a filter by `responsible_ids`, `desk_ids` or `client_ids` (the list — `include_list`/`limit` — does not change the cost). If the main period fails, the comparison request is cancelled.

**Parameters:**
- `start_date` (string, required): Start of the main period (YYYY-MM-DD, e.g., "2026-07-01")
- `end_date` (string, required): End of the main period (YYYY-MM-DD, e.g., "2026-07-31")
- `compare_start_date` (string, optional): Start of comparison period (YYYY-MM-DD). Must be provided with `compare_end_date`. If omitted, the immediately preceding period of the same duration is used.
- `compare_end_date` (string, optional): End of comparison period (YYYY-MM-DD). Pair with `compare_start_date`.
- `include_list` (boolean, optional): If true, includes the paginated list of evaluated tickets in the main period. Default: false.
- `offset` (integer, optional): Page number for the list (default: 1). Only relevant with `include_list=true`.
- `limit` (integer, optional): Items per page (default: 20, max: 200). Only relevant with `include_list=true`.
- `responsible_ids` (string, optional): Comma-separated responsible user IDs (max 15). Applied to both calls (main + comparison).
- `desk_ids` (string, optional): Comma-separated desk IDs (max 15; duplicates removed). Applied to both calls. A desk your API key can't access returns a 403 from the API naming the desk — the response says so instead of the generic "admin permission" hint.
- `client_ids` (string, optional): Comma-separated client IDs (max 15; duplicates removed). Applied to both calls.
- `group_by` (string, optional, v2.97.0): `responsible`, `client` or `desk` — one row per group (see above). Ignores `include_list`/`offset`/`limit`.

> Department and technical group filters don't exist in the **tickets** report (the API rejects `department_ids` with 400) — they belong to `get_chats_feedback_report`. If `department_ids` or `technical_group_ids` is sent anyway (e.g. a client with an old cached schema), the MCP returns a local error without calling the API — instead of silently returning the whole organization's report.

**Example — compare this month vs last month:**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31"
}
```

**Example — evaluations of one desk:**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31",
  "desk_ids": "42013",
  "include_list": true
}
```

**Example — worst-rated clients of the month (`group_by`):**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31",
  "group_by": "client"
}
```

**Example — get list of evaluated tickets with comments:**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31",
  "include_list": true,
  "limit": 50
}
```

**Rich response example:**
```markdown
**📊 Relatório de avaliações de atendimento — Tickets**

**Período principal:** 2026-07-01 a 2026-07-31
**Período de comparação:** 2026-05-31 a 2026-06-30

| Métrica | Período atual | Período anterior | Δ |
|---------|--------------|-----------------|---|
| Média de avaliação | **4.5** | 4.0 | +0.5 (+12.5%) |
| Tickets avaliados | **20** | 15 | +5 (+33.3%) |
| Tickets finalizados | **100** | 80 | +20 (+25%) |
| Clientes avaliadores | **15** | 12 | +3 (+25%) |
| Taxa de resposta (%) | **80.0** | 75.0 | +5 (+6.7%) |

*✅ Dados obtidos da API TiFlux em tempo real*
```

### close_ticket
Close a specific ticket in Tiflux. Preconditions enforced by the API (the desk decides which apply): at least one appointment (the most common; add one with `create_appointment`); the ticket cannot be in the first stage; the desk may require a responsible, a catalog item and required fields/checklists filled (check with `get_ticket_checklists`); and at least one answer from an agent (`create_ticket_answer` — an answer registered as the client does not count). On an internal desk without appointments, the API requires at least one internal communication instead (`create_internal_communication`); an answer to the client does not count.

**Batch (v2.81.0, v2.95.0):** Works on one ticket per call. A batch takes 3 steps: 1) list with `list_tickets` (`limit` up to 200) and follow the pages until the whole filter is covered, without waiting for the user to ask for "próximos"; 2) before executing, show a summary: the action, the filters used, the total ("são N tickets") and a few examples (number and title); 3) call once per ticket; a failure on one does not stop the others. Confirmation: if the platform already confirms writes with an execute button, call and show the summary alongside, without asking by text; otherwise, ask to confirm the summary before calling.

**One reason at a time and batch preparation (v2.95.0):** the API refuses with ONE reason at a time (it stops at the first failed precondition): after fixing it, another may come. Order to prepare a ticket: 1) take it out of the first stage (`update_ticket` `stage_name`; the first stage also refuses appointments); 2) add the appointment if the desk requires it (`create_appointment`, with the real time given by the user); 3) set the responsible and catalog item if missing; 4) close. In a batch, tickets of the same desk usually share the same block: when one fails, tell the user the block and propose preparing the remaining ones (saying how many), not only the one that failed; prepare only after confirmation. For a batch, in 3 steps: 1) list with `list_tickets` (`limit` up to 200) and follow the pages (`offset` 2, 3...) until the whole filter is covered, without waiting for the user to ask for "próximos"; 2) before executing, show a summary: the action, the filters used (desk, client, period, stage), the total ("são N tickets") and a few examples (number and title), adjusting the filter if they don't match the request; 3) call once per ticket (same batch sentence in `cancel_ticket`, `reopen_ticket` and `update_ticket`). Confirmation: if the platform already confirms writes with an execute button, call and show the summary alongside, without asking by text; otherwise, ask to confirm the summary before calling. On a 422, after `**Como resolver:**` and the details, the error ends with an italic line: *A API informa um motivo por vez; outro pode aparecer depois deste. Num lote, os demais tickets da mesma mesa provavelmente têm o mesmo bloqueio: proponha ao usuário preparar os demais antes de fechar de novo.* (italic and after `Como resolver`, so it is not read as the refusal reason).

**Desk that requires appointments (v2.97.0):** before closing in batch, check the desk's **Apontamento** column in `list_desks`: if it says `exige p/ fechar`, every ticket without an appointment will be refused. Ask the user for the real times before trying to close. When the 422 says `at least one appointment to close this ticket`, the batch line at the end is replaced by: *Esta mesa exige apontamento para fechar: todo ticket dela sem apontamento vai ser recusado do mesmo jeito. Não tente fechar os outros tickets desta mesa agora. Diga ao usuário quantos faltam e peça o horário real de cada atendimento (create_appointment); feche depois de apontar.* (also italic and after `Como resolver`). Other refusals keep the line above.

**New in v2.79.0:** the internal-desk refusal (`There must be at least one internal communication to close this ticket`) gets `**Como resolver:**` pointing to `create_internal_communication` (the agent no longer tries `create_ticket_answer`, which does not satisfy it).

**New in v2.71.0:** when the API refuses (422), the error keeps `Código`/`Mensagem` and adds `**Detalhes:**` with the reason per field (e.g. `• **stage_id:** Can't close ticket in first stage`) followed by "O TiFlux recusou o fechamento pelos motivos acima" (before: the tail "Verifique se o ticket existe e se você tem permissão para fechá-lo").

**New in v2.72.0:** for the known refusals (no appointment, no agent answer, first stage, no responsible, no catalog item, required checklists, stopped SLA, active equipment loan, pending pre-appointments) a `**Como resolver:**` paragraph names the tool that fixes it (e.g. `create_appointment`). `Código`/`Mensagem` unchanged. See [Formato de erros](#formato-de-erros).

**Parameters:**
- `ticket_number` (string, required): Ticket number to be closed (e.g., "37", "123")

**Example:**
```json
{
  "ticket_number": "84429"
}
```

**Success Response:**
```markdown
**Ticket #84429 fechado com sucesso!**

**Mensagem:** Ticket 84429 closed successfully

*Ticket fechado via API Tiflux*
```

### create_ticket_answer
Create a new answer (client communication) in a specific ticket. Attachments: up to 10 files of 25MB each, no `.svg` (rejected before the API call). The confirmation describes the signature in text: `Assinatura: enviada com assinatura | sem assinatura | usuário sem assinatura cadastrada` (translated from the API message; an unknown message is shown as is).

**Parameters:**
- `ticket_number` (string, required): Ticket number where answer will be created
- `text` (string, required): Answer content that will be sent to the client. Accepts Markdown (bold, lists, headings, code) — the MCP automatically converts it to HTML before sending to the API.
- `with_signature` (boolean, optional): Include user signature in the answer (default: false)
- `files_base64` (array, optional): Array of base64 encoded files `[{content: "base64...", filename: "file.pdf"}]` (max 10 files, 25MB each; `.svg` not accepted)

**New in v2.72.0:** the per-file limit is 25MB (the documented 40MB was wrong: the API has the same 25MB limit as the other attachment tools); `.svg` files fail locally with a clear message; `**Com assinatura:** Sim/Não` became `**Assinatura:**` with the API text translated.

**New in v1.3.0:** Support for base64 file upload via `files_base64` parameter.

> **Breaking change (v2.8.0):** O parametro `files` (caminhos locais) foi removido. Use a nova tool `upload_ticket_files` para enviar arquivos via base64, ou passe os arquivos diretamente via `files_base64`.

**Example:**
```json
{
  "ticket_number": "123",
  "text": "Hello, your issue has been resolved.",
  "with_signature": true,
  "files_base64": [{"content": "JVBERi0x...", "filename": "attachment.pdf"}]
}
```

### create_client_answer
Register an answer **on behalf of the client** in a ticket — the message is recorded as if the client had replied, with the author given in `author_name`. To answer the client as an attendant, use `create_ticket_answer`.

**Permissions:** Administrators only (403 otherwise — the error message says so).

**Audit trail:** the answer is not indistinguishable from a real client reply — the API prefixes the author with `[API]` (e.g. `[API] Maria Souza`) and records the origin as `api`, so the ticket history shows it was registered via the API.

**Parameters:**
- `ticket_number` (string, required): Ticket number
- `text` (string, required): Client's answer. Accepts Markdown — the MCP converts it to HTML before sending (`name` field).
- `author_name` (string, required): Client name shown as the author
- `files_base64` (array, optional): `[{content: "base64...", filename: "file.pdf"}]` (max 10 files, 25MB each; `.svg` not accepted)

**Example:**
```json
{
  "ticket_number": "123",
  "text": "Tested here and it **works** now, thanks!",
  "author_name": "Maria Souza"
}
```

**Returns:** Answer ID, author (e.g. `[API] Maria Souza`), date/time (`answer_time`), origin (`answer_origin`) and the number/names of attached files. Endpoint: `POST /tickets/{ticket_number}/client-answers` (always multipart).

### search_client
Search for clients by name (shortcut — name-only). Use `list_clients` for full filters and pagination.

**Parameters:**
- `client_name` (string, required): Client name to search (partial match supported)

### list_clients
List clients with filters and pagination. Full version of `search_client` — accepts status, name, and CPF/CNPJ filters.

**Header (v2.81.0):** `N de TOTAL` (`X-Total-Items`) or `N nesta página` — was `N encontrados`, the page size.

**Parameters:**
- `active` (boolean, optional): Filter by status: true = active only, false = inactive only. Omit for all.
- `name` (string, optional): Filter by name (partial match)
- `social_revenue` (string, optional): Filter by CPF/CNPJ
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

**Example:**
```json
{
  "active": true,
  "name": "Acme",
  "limit": 10
}
```

### get_client
Get full details of a client by ID.

**Parameters:**
- `client_id` (number, required): Client ID (obtained via `search_client` or `list_clients`)
- `show_entities` (boolean, optional): Include custom fields (entities) in the response (default: false)

**Fixed in v2.50.1:** `Criado em`/`Atualizado em` now show in Brasília time (previously the raw ISO string from the API, e.g. `2026-10-01T14:50:45Z`).

**Note:** the API v2 started returning `created_at`/`updated_at` in `GET /clients/{id}` on 2026-10-06, so `Criado em`/`Atualizado em` now actually appear in the response (Brasília time in both: `rich` as `dd/mm/yyyy, hh:mm:ss`, `compact` as short ISO with offset, e.g. `2026-10-06T14:30-03:00`; until v2.63 `compact` used UTC with `Z`). `list_clients`/`search_client` don't include these dates — the listing endpoint doesn't return them.

**Example:**
```json
{
  "client_id": 42,
  "show_entities": true
}
```

### create_client
Create a new client in Tiflux. Only `name` and `social` are required; all other fields are optional and only sent if provided.

**Parameters:**
- `name` (string, required): Client trade name (nome fantasia)
- `social` (string, required): Client legal name (razão social)
- `social_revenue` (string, optional): CPF or CNPJ
- `desk_ids` (array of numbers, optional): Desk IDs to associate
- `add_all_desks` (boolean, optional): Associate all desks
- `technical_group_ids` (array of numbers, optional): Technical group IDs to associate
- `status` (boolean, optional): Active (true) or inactive (false) — default: true
- `max_agents` (number, optional): Maximum agents allowed
- `email_financial` (string, optional): Financial contact email
- `anotations` (string, optional): Internal notes
- `billing_report_type` (string, optional): `detailed_with_appointment`, `detailed`, `synthetic`, or `""` (empty)

**Example:**
```json
{
  "name": "Acme Corp",
  "social": "Acme Corporação Ltda",
  "social_revenue": "12.345.678/0001-99",
  "desk_ids": [1, 2]
}
```

### update_client
Update an existing client (partial update — only provided fields are sent).

**Parameters:**
- `client_id` (number, required): Client ID to update
- All fields from `create_client` (all optional)

`social_revenue` (CPF/CNPJ) and `email_financial` are also what the **automatic billing** of a contract requires when the organization has the Asaas integration active: if `update_contract`/`create_contract` refuses `automatic_billing: true` for an incomplete client registration, fill them here (and the address with `create_client_address`) and turn automatic billing on again.

**Response:** confirmation with ID, name, updated fields and `Atualizado em` (the API's `updated_at` — Brasília time in both `rich` and `compact`; `compact` uses short ISO with `-03:00` offset), i.e. the client's last actual change. If the submitted values are identical to the current ones, the API doesn't touch `updated_at`, so the date stays the previous one.

**Example:**
```json
{
  "client_id": 42,
  "status": false,
  "email_financial": "novo@empresa.com"
}
```

### update_client_entities
Update custom fields (entities) for a client. Supports up to 50 fields per request. For checkbox fields with multiple options, send one item per option with `entity_field_id + entity_field_option_id + value: "true"/"false"`.

> **Tip:** Prefer `entity_field_id` (numeric) when available — it avoids extra API calls. Use the `_name` params only when you don't have the ID yet.

**Parameters:**
- `client_id` (number, required): Client ID to update
- `entities` (array, required): List of custom fields. Each item:
  - `entity_field_id` (number): Custom field ID. Prefer this when available.
  - `entity_name` (string, optional): Entity group name for automatic `entity_field_id` resolution.
  - `entity_field_name` (string, optional): Field name for automatic `entity_field_id` resolution (use with `entity_name`).
  - `entity_field_option_name` (string, optional): Option name for automatic `entity_field_option_id` resolution.
  - `value` (string, required): Field value (or null to clear)
  - `entity_field_option_id` (number, optional): Option ID for checkbox/single_select
  - `country_code` (string, optional): Country code for phone fields

**Example — with IDs (most efficient):**
```json
{
  "client_id": 42,
  "entities": [
    { "entity_field_id": 72, "value": "TI" },
    { "entity_field_id": 80, "entity_field_option_id": 12, "value": "true" }
  ]
}
```

**Example — resolving by name:**
```json
{
  "client_id": 42,
  "entities": [
    {
      "entity_name": "Dados comerciais",
      "entity_field_name": "Segmento",
      "entity_field_option_name": "Tecnologia",
      "value": "true"
    }
  ]
}
```

### get_client_desks
List desks associated with a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

### get_client_technical_groups
List technical groups associated with a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

### create_client_user
Create a portal user for a client. Allows the user to access the client portal.

**New in v2.79.0:** the response is read from `user` (API format `{ message, user: { id, name, email } }`, with the flat `{ id, name, email }` as fallback), so the real user ID is shown (before it always came out as "N/A"). When the API returns no ID (`user.id` null or absent), the output is neutral: `**✅ Usuário do portal "<name>" processado.**`, without ID, relaying the API `message` when present.

**Parameters:**
- `client_id` (number, required): Client ID to associate the user with
- `name` (string, required): Full name of the user
- `email` (string, required): User email — used for portal login
- `extension` (string, optional): Phone extension
- `authorization_flow` (boolean, optional): Require authorization for portal access
- `telephone` (string, optional): Phone number
- `country_code` (string, optional): Country code for the phone number

**Example:**
```json
{
  "client_id": 42,
  "name": "João Silva",
  "email": "joao@empresa.com",
  "telephone": "11999999999"
}
```

**Success Response (user created):**
```markdown
**✅ Usuário do portal #96 criado com sucesso!**

**ID do usuário:** 96
**Nome:** João Silva
**Email:** joao@empresa.com
**Cliente:** #42

*✅ O usuário pode acessar o portal de clientes com o email informado.*
```

**Success Response (no ID returned, `user.id: null`):**
```markdown
**✅ Usuário do portal "João Silva" processado.**

**Nome:** João Silva
**Email:** joao@empresa.com
**Cliente:** #42
**Mensagem da API:** <message from the API>

*ℹ️ A API não retornou o ID do usuário. Confira nas listagens de usuários do cliente antes de seguir.*
```

### add_client_email_permission
Add an authorized domain or email to open tickets on behalf of a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `address` (string, required): Domain (e.g. `@empresa.com.br`) or specific email authorized to open tickets for this client

**Example:**
```json
{
  "client_id": 42,
  "address": "@empresa.com.br"
}
```

### list_client_addresses
List the addresses registered for a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

### list_client_files
List the files attached to a client's record: ID, name, type, size and a temporary download link (omitted in `compact` mode — use `get_client_file`). Read-only: uploading or deleting client files or the logo is not supported by the MCP.

**Parameters:**
- `client_id` (number, required): Client ID (`search_client`)
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200; above that it fails locally)

### get_client_file
Get one file attached to a client's record: name, type, size and temporary download link.

**Parameters:**
- `client_id` (number, required): Client ID
- `id` (number, required): File ID (`list_client_files`)

### get_client_address
Get details of a specific address of a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `id` (number, required): Address ID

### create_client_address
Create a new address for a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `cep` (string, required): ZIP code (e.g. `"89201-305"`)
- `city` (string, required): City
- `neighborhood` (string, required): Neighborhood/district
- `number` (number, required): Street number (integer)
- `state` (string, required): State — 2-letter code (e.g. `"SC"`)
- `street` (string, required): Street name
- `complement` (string, optional): Address complement (e.g. `"Sala 3"`)

**Example:**
```json
{
  "client_id": 42,
  "cep": "89201-305",
  "city": "Joinville",
  "neighborhood": "Centro",
  "number": 100,
  "state": "SC",
  "street": "Rua das Flores",
  "complement": "Sala 3"
}
```

### update_client_address
Partially update an address of a client. Only the provided fields are sent.

**Parameters:**
- `client_id` (number, required): Client ID
- `id` (number, required): Address ID to update
- `cep` (string, optional): ZIP code
- `city` (string, optional): City
- `neighborhood` (string, optional): Neighborhood
- `number` (number, optional): Street number
- `state` (string, optional): State code
- `street` (string, optional): Street name
- `complement` (string, optional): Complement

### delete_client_address
Remove an address from a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `id` (number, required): Address ID to remove

### list_client_contacts
List the contacts (phone/email) registered for a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

### get_client_contact
Get details of a specific contact of a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `id` (number, required): Contact ID

### create_client_contact
Create a new contact (phone/email) for a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `use` (string, required): Contact usage type (e.g. `"Personal"`, `"Commercial"`)
- `number` (string, required): Phone number (accepts BR and international formats)
- `owner` (string, required): Name of the contact owner
- `email` (string, required): Contact email
- `country` (string, optional): Country code (e.g. `"BR"`, `"US"`)

**Example:**
```json
{
  "client_id": 42,
  "use": "Commercial",
  "number": "47999990000",
  "owner": "João Silva",
  "email": "joao@empresa.com",
  "country": "BR"
}
```

### update_client_contact
Partially update a contact of a client. Only the provided fields are sent.

**Parameters:**
- `client_id` (number, required): Client ID
- `id` (number, required): Contact ID to update
- `use` (string, optional): Contact usage type
- `number` (string, optional): Phone number
- `owner` (string, optional): Contact owner name
- `email` (string, optional): Contact email
- `country` (string, optional): Country code

### delete_client_contact
Remove a contact from a client.

**Parameters:**
- `client_id` (number, required): Client ID
- `id` (number, required): Contact ID to remove

### get_clients_health_report
Portfolio health: one band per client (`red`, `yellow`, `green`) and the signals behind it, computed by the API with fixed thresholds. Use for "which clients are at risk?", "how is my portfolio?", "who got worse?" or "who costs the most work for what they pay?". The model reads the band, it never recalculates it.

**Signals:** ticket CSAT and chat CSAT in the period (1 to 5 average, at least 3 ratings), resolution SLA overdue now (open tickets), current contract cycle usage (only for the clients on the returned page) and revenue per hour (billed in the period ÷ appointment hours, compared to the portfolio median; only with the "view values" permission).
**Band:** `red` if any signal is critical, `yellow` if any is in attention, `green` otherwise. A signal without enough data (`no_data`) does not weigh on the band.

**Parameters:**
- `start_date` (string, optional): Period start (YYYY-MM-DD). Default: 90 days before `end_date`
- `end_date` (string, optional): Period end (YYYY-MM-DD). Default: today. Maximum period: 365 days
- `client_ids` (string, optional): Comma-separated client IDs (max 50, same as the page size, so one call brings every requested client; duplicates removed). For a pasted list of client names, find each ID with `search_client` and pass them all in one call. Clients outside the user's scope are left out (see below)
- `sort` (string, optional): `risk` (default, worst first), `revenue_per_hour` (lowest first), `hours` (most first) or `csat` (lowest first)
- `compare` (boolean, optional; `"true"`/`"false"` accepted): Adds the trend against the previous period with the same length ("Tendência" column: piorou, melhorou, igual). The trend compares only the signals with history (CSAT and revenue per hour) in both periods; never compare the current band with the previous one
- `offset` (integer, optional): Page (default 1)
- `limit` (integer, optional): Clients per page (default 50, max 50, same as the API). Values below 1 or above 50 return a validation error, not a silent clamp

**Output:** compact table (client, band, trend with `compare`, signals in attention/critical with their numbers, hours, revenue per hour), with `compare` how many got worse in the whole portfolio (`totals.worsened`, when the API sends it), a "Critérios" line with the thresholds returned by the API, a note that contract usage is computed only for the page (`consumption_scope: page`) and, without the "view values" permission, a note that values are hidden.
**`structuredContent`:** the result also carries the API JSON in `structuredContent` (alongside the text `content`), for programmatic consumers, with the shape declared in the tool's `outputSchema`. The fields `internal_costs`, `volume` and `signals.revenue_per_hour.billed` are dropped from it, but this is not a confidentiality guarantee: the billed amount can still be derived from `signals.revenue_per_hour.value × hours` (the text also shows Horas and Receita/h). Whether values are visible at all is decided by the API (`values_visible`, "view values" permission). If the API returns a payload outside the declared `outputSchema`, the result carries only the text (no `structuredContent`), so clients that validate it still get the answer. Missing numbers render as "—", never as 0. A 404 (the environment's API did not find the route, e.g. an outdated environment) says the report is unavailable and that retrying will not help.

**Empty revenue per hour (v2.97.0):** hours are the appointments of the client's tickets dated in the period (chats do not count; the appointment stays with the client the ticket had when it was logged). When `signals.revenue_per_hour.value` is null, the cell says why: `— (< 5 h apontadas)` (`min_hours`), `— (sem faturamento no período)` (`no_billing`, hours but nothing billed) or `— (valores ocultos)` (`values_hidden`); an unknown or missing reason stays `—`. When the page has any of these, a header line right after `**Clientes:**`/`**Mais clientes:**` counts them: `**Receita/h sem cálculo nesta página:** 2 com menos de 5 h apontadas · 1 com horas e sem faturamento no período. Horas = apontamentos dos tickets do cliente com data no período (chats não contam). Cliente com horas e sem faturamento é o caso de mais trabalho para o que pagou no período; no sort revenue_per_hour ele aparece no fim.` For "who costs the most work for what they pay", the clients with hours and no billing are also an answer. "0 h" does not mean the client was not served (it may have been only by chat, or a contract without appointments). `structuredContent` is unchanged (the `reason` was already there).

**More than 50 clients (v2.95.0):** a page brings at most 50 clients. When there is a next page, a line right below `**Clientes:**` says how many are shown and asks to offer the next page: `**Mais clientes:** esta página mostra 50 de 230. Diga isso ao usuário e ofereça a próxima página (chame de novo com offset: 2 e os mesmos filtros).` When `totals.red` is larger than the red clients on the page, it adds `Vermelhos: 50 nesta página de 72 na carteira; os demais vêm nas próximas páginas.` (omitted when the page has more reds than `totals.red`, which can happen because contract usage only counts on the page). To list every red client, use `sort: risk` and follow the pages until the first yellow one.

**Clients outside the portfolio (v2.95.0):** the API refuses the whole call (403 `40302`, `Found not permitted clients: [3, 5]`) when any client in `client_ids` is outside the user's scope. The tool then retries **once** with only the allowed clients and shows the report with a warning right below the heading: `⚠️ **Fora do relatório:** clientes 3, 5 (o seu usuário não enxerga esses clientes no TiFlux, ou os IDs não existem). Os demais estão abaixo.` (the API also lists IDs that do not exist). If no requested client is left (or the IDs cannot be read from the error), it returns the 40302 error saying the user does not see those clients (or the ID does not exist) and that this is not a lack of access to clients in general. If the retry also fails, its error ends with a note naming the clients already refused by the first call. `structuredContent` keeps the same shape (it is the second call's answer).

**Heavy report (v2.83.0):** with a large portfolio, the default 90 days and `compare`, the API may take long. Like every report (`GET /reports/*`), the tool makes a single attempt of up to 50 s (no retry; the server function allows 65 s); on timeout it asks for a smaller cut (shorter period, `client_ids` or no `compare`) instead of "try again".

**Permissions:** "Relatórios administrativos" + Licença Tickets. Non-admin users only see the clients they already see in TiFlux.

**Example** ("who got worse in the last 90 days?"):
```json
{
  "compare": true,
  "sort": "risk"
}
```

### search_user
Search for users by name to use as responsible in tickets.

**Parameters:**
- `name` (string, required): User name to search (partial match supported, searches in name and email)
- `type` (string, optional): User type filter (client, attendant, admin)
- `active` (boolean, optional): Filter active (true) or inactive (false) users
- `limit` (number, optional): Results per page (default: 20, max: 200)
- `offset` (number, optional): Page number (default: 1)

**Non-admin support (fallback via attendant groups):**
If the API key belongs to a non-admin user, `GET /users` returns 403. In this case, the tool automatically falls back to enumerating attendant groups (`GET /technical-groups`) and their members (`GET /technical-groups/{id}/users`), then applies fuzzy matching by name. The result is identical to the admin path — no parameter change needed. A note is added to the output when the fallback was used.

**No result (#105103):** the line `**Resultado:** Nenhum usuario encontrado` stays as is and is followed by a hint: an inactive attendant may not show up in this search but stays responsible for their tickets; to find the tickets of someone who left, use `list_tickets` with `filter_by="open"` and `group_by="responsible"` and look for the name; administrators can also try `active:false` (this last suggestion is omitted when the search already used `active:false`).

**Implementation Note:**
For admin users, the Tiflux API does not support name-based filtering in the `/users` endpoint — the tool fetches up to 200 users and filters client-side. For non-admin users, the tool uses the technical-groups chain and deduplicates users that appear in multiple groups.

**Example:**
```json
{
  "name": "John",
  "type": "attendant",
  "active": true
}
```

### search_technical_user
Search for technical attendants (users who can be assigned as responsible) in Tiflux by name, email, desk, or client. Uses the `GET /technical-users` endpoint — **does not require user management permission** (works for both admin and non-admin attendants). Use the returned `id` as `responsible_id` when creating or updating a ticket.

**Note on `responsible_name` auto-resolve:** When `responsible_name` is passed to `create_ticket`, `update_ticket`, or `list_tickets`, the MCP now uses `GET /technical-users` as the **primary** resolution path (fast, 1 round-trip, works for all profiles). The old fallback via `GET /technical-groups` is only triggered if the primary path returns an unexpected error (404/403), preserving compatibility with orgs where the endpoint may not be available.

**Parameters:**
- `name` (string, optional): Attendant name to search (partial match, case-insensitive, server-side)
- `email` (string, optional): Attendant email (partial match, case-insensitive, server-side)
- `desk_id` (number, optional): Filter attendants who serve this desk
- `client_id` (number, optional): Filter attendants who serve this client
- `limit` (number, optional): Results per page (default: 20, max: 200)
- `offset` (number, optional): Page number (default: 1)

**Example:**
```json
{
  "name": "Ana",
  "desk_id": 123
}
```

**Returns:** List of attendants with `id`, `name`, and `email`. Use the `id` in `responsible_id`.

**No result (#105103):** the line `**Nenhum atendente tecnico encontrado**` stays as is and is followed by a hint: an inactive attendant does not show up in this search but stays responsible for their tickets; to find the tickets of someone who left, use `list_tickets` with `filter_by="open"` and `group_by="responsible"` and look for the name.

### create_user
Create a new user/agent in Tiflux (**requires administrator permission** — returns 403 for non-admin keys). Required fields: `name`, `email`, and either `technical_group_id` or `technical_group_name`. License fields are optional and only sent if provided.

> **Admin-only:** This tool uses `POST /users`, which the API restricts to admin keys. Non-admin API keys will receive a clear error message indicating administrator permission is required.

**Parameters:**
- `name` (string, required): User name
- `email` (string, required): User email
- `technical_group_id` (number, optional): ID of the technical group to assign the user to (required if `technical_group_name` not provided)
- `technical_group_name` (string, optional): Name of the technical group — fuzzy match; if ambiguous, lists available groups and asks for clarification
- `tickets_license` (boolean, optional): Tickets license (attend tickets)
- `whatsapp_license` (boolean, optional): WhatsApp license (WhatsApp API chats)
- `remote_access_license` (boolean, optional): Remote access license (requires Tickets)
- `api_license` (boolean, optional): API license (access to the API and MCP)
- `splashtop_license` (boolean, optional): Splashtop license (requires Tickets)

**License rules** (the API validates them; the MCP adds a Portuguese hint to the error):
- On creation, enable at least Tickets or WhatsApp.
- Remote access and Splashtop require Tickets enabled.
- With API enabled, Tickets and WhatsApp cannot both be disabled.
- Changing licenses or the technical group of another agent requires the "Gerenciar usuários" (`users_manage`) permission (403 otherwise).
- Client-type users do not receive licenses.
- A license with no free seat in the organization is refused.

**`technical_group_name` semantics:** If the name resolves to exactly 1 group, it proceeds. If 0 or N groups match (or no name is provided), the tool lists all available groups (`id — name`) and asks you to specify — no silent failure.

**Example:**
```json
{
  "name": "Ana Silva",
  "email": "ana.silva@empresa.com",
  "technical_group_name": "Suporte",
  "tickets_license": true
}
```

**Returns:** Confirmation with the created user's ID, name, email, technical group, a `**Licenças:**` line with the saved licenses (Tickets · WhatsApp · Acesso remoto · Splashtop · API) and `**Situação:** convite enviado por e-mail` — creation is an e-mail invitation, the user only signs in after accepting it. Use the ID as `responsible_id` in tickets. When the API does not return an ID yet, the answer reads "Convite enviado para <email>" without an ID line and says to use `search_user` with the e-mail after the invitation is accepted. If the API accepts the request but the response has no user data, the answer is a warning (no ✅) saying not to repeat the request and to check with `search_user` by e-mail.

### get_user
Retrieve full details of a user/agent by ID (**requires administrator permission**).

> **Admin-only:** This tool uses `GET /users/{id}`, which the API restricts to admin keys.

**Parameters:**
- `id` (number, required): User ID

**Example:**
```json
{
  "id": 42
}
```

**Returns:** User details including: `id`, `name`, `email`, type (`_type`), active status, `technical_group_id`, `telephone`, `extension`, `client_ids`, `last_login_at`, and Google Auth status (`gauth_enabled`). The user's e-mail signature is not shown: it is HTML for e-mails (logos, layout) and the useful data (name, e-mail, phone, extension) is already in the fields above.

### update_user
Update an existing user/agent (partial update — **requires administrator permission**). The `id` field is required; at least one data field must be provided.

> **Admin-only:** This tool uses `PUT /users/{id}`, which the API restricts to admin keys.

**Parameters:**
- `id` (number, required): User ID
- `name` (string, optional): New user name
- `email` (string, optional): New user email
- `technical_group_id` (number, optional): New technical group ID
- `technical_group_name` (string, optional): New technical group name — fuzzy match (see `create_user` semantics above)
- `active` (boolean, optional): Activate (`true`) or deactivate (`false`) the user
- `extension` (string, optional): User extension
- `telephone` (string, optional): User telephone
- `client_ids` (array of numbers, optional): Client IDs linked to this user
- `country_code` (string, optional): Country code
- `tickets_license` (boolean, optional): Tickets license (attend tickets)
- `whatsapp_license` (boolean, optional): WhatsApp license (WhatsApp API chats)
- `remote_access_license` (boolean, optional): Remote access license (requires Tickets)
- `api_license` (boolean, optional): API license (access to the API and MCP)
- `splashtop_license` (boolean, optional): Splashtop license (requires Tickets)

**License rules** (the API validates them; the MCP adds a Portuguese hint to the error):
- On creation, enable at least Tickets or WhatsApp.
- Remote access and Splashtop require Tickets enabled.
- With API enabled, Tickets and WhatsApp cannot both be disabled.
- Changing licenses or the technical group of another agent requires the "Gerenciar usuários" (`users_manage`) permission (403 otherwise).
- Client-type users do not receive licenses.
- A license with no free seat in the organization is refused.

**Example:**
```json
{
  "id": 42,
  "active": false,
  "technical_group_name": "Dev"
}
```

**Returns:** Confirmation with user ID, updated name, list of updated fields and, when the API returns it, the `**Licenças:**` line with the final state of the licenses.

### update_my_profile
Update the profile of the **authenticated user itself** — the owner of the API key or of the OAuth login used by the MCP (same behavior in Server and SDK modes). To edit another user, use `update_user`.

**Parameters** (all optional, at least one required — an empty call returns "Nenhum campo para atualizar" without calling the API; unknown fields are ignored):
- `name` (string): New name
- `extension` (integer): Extension — an integer here (unlike `update_user`, where it is a string). Digit-only strings (`"500"`) are coerced; anything else is rejected before the API call.
- `telephone` (string): Telephone
- `country_code` (string): ISO 3166-1 alpha-2 country of the telephone (e.g. `"BR"`, `"US"`; upper-cased automatically). The API assumes `BR` when omitted.

**E-mail change is blocked by the MCP.** The API accepts `email`, but an agent manipulated by prompt injection could point the account to an attacker's address (the confirmation link would go there → account takeover). `email` is not in the schema; if a client sends it anyway, the whole call is refused before reaching the API ("Troca de e-mail não permitida pelo MCP") and nothing is changed. Change the e-mail through the TiFlux portal.

**Example:**
```json
{ "telephone": "(51) 99999-9999", "country_code": "BR" }
```

**Returns:** Updated profile fields (name, e-mail, extension, telephone) and the list of fields sent. Endpoint: `PUT /users/profile`.

### search_requestor
Search for requestors (ticket openers) in Tiflux by name, email, or telephone. Uses the dedicated `GET /requestors` endpoint with server-side filtering — no client-side limit.

**Automatic fallback chain (triggers on `403` OR on zero results — no questions asked):** the tool tries each source in order and returns the first that finds someone, so it also works for non-admin attendants and for searches where the term exists only as a user (not as a registered requestor):

1. `GET /requestors` — global requestors (admin/global permission). → use the `id` as `requestor_id`.
2. `GET /clients/{client_id}/requestors` — client-scoped requestors (only if `client_id` is provided; clients are already filtered by the attendant's permission). → `requestor_id`.
3. `GET /users` — users matching the name/email. Users are **not** requestors, but their **email** can be used as `requestor_email` when creating the ticket.
4. `GET /users/me` — the current user. Suggests opening the ticket as yourself, using your own **email** as `requestor_email`.

A non-`403` hard error (e.g. 5xx) on the primary endpoint is surfaced instead of being masked by the chain. The calling LLM decides the next step from the suggestion.

**Parameters:**
- `name` (string, optional): Requestor name to search (partial match, server-side)
- `email` (string, optional): Requestor email to search
- `telephone` (string, optional): Requestor phone number (no country code, no symbols)
- `can_open_ticket` (boolean, optional): Filter requestors who can (true) or cannot (false) open tickets by email
- `client_id` (number, optional): Client ID to scope the search. Enables the automatic `GET /clients/{id}/requestors` fallback when the global endpoint returns 403.
- `limit` (number, optional): Results per page (default: 20, max: 200)
- `offset` (number, optional): Page number (default: 1)

**Note:** At least one filter parameter must be provided.

**Returns:** When found via levels 1–2, a list of requestors with id, name, email, telephone, client.name, and can_open_ticket (use the `id` as `requestor_id`). When found only via level 3 (users) or level 4 (yourself), a suggestion to use the matched **email** as `requestor_email`.

**Example:**
```json
{
  "name": "João Silva"
}
```

**Example (by email):**
```json
{
  "email": "joao@empresa.com"
}
```

### list_requestors
List the requestors of a specific client (canonical per-client listing — `GET /clients/{id}/requestors`, aligned with `list_clients`). Use `search_requestor` when you need a cross-client search with the fallback chain; use `list_requestors` for the requestor catalog of a known client.

**Header (v2.81.0):** `N de TOTAL` (`X-Total-Items`) or `N nesta página` — was `N encontrados`, the page size.

**Parameters:**
- `client_id` (number, required): Client whose requestors will be listed
- `name` (string, optional): Filter by name (partial match)
- `email` (string, optional): Filter by email
- `telephone` (string, optional): Filter by phone (digits only, no country code)
- `extension` (string, optional): Filter by extension
- `can_open_ticket` (boolean, optional): Filter requestors who can (true) or cannot (false) open tickets by email
- `include_entity_fields` (boolean, optional): Include each requestor's custom fields in the response (default: false). When true, each field shows type, `required` flag, and — for `single_select`/`checkbox` types — the marked options with title and IDs for `list_entity_field_options`.
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Requestors per page (default: 20, max: 200)

**Returns:** A paginated list of requestors with id, name, email, telephone, extension, can_open_ticket, and (when `include_entity_fields=true`) custom field details including marked option titles and IDs.

**Example:**
```json
{
  "client_id": 123,
  "include_entity_fields": true
}
```

### get_requestor
Get full details of a requestor of a client by ID (`GET /clients/{id}/requestors/{requestor_id}`). Returns registration data and optional custom fields (entities, `applied_in: "solicitant"`).

**Parameters:**
- `client_id` (number, required): Client the requestor belongs to
- `requestor_id` (number, required): Requestor ID (obtained via `list_requestors` or `search_requestor`)
- `show_entities` (boolean, optional): Include custom fields (entities) in the response (default: false). When true, each field shows type, `required` flag (suffix `(obrigatório)`), `entity_field_id`, and — for `single_select`/`checkbox` types — the marked options with IDs and a hint to call `list_entity_field_options` for all available options.

**Fixed in v2.50.1:** `Criado em`/`Atualizado em` now show in Brasília time (previously the raw ISO string from the API, e.g. `2026-10-01T14:50:45Z`).

**Example:**
```json
{
  "client_id": 123,
  "requestor_id": 555,
  "show_entities": true
}
```

### create_requestor
Create a new requestor in a client (`POST /clients/{id}/requestors`). Required fields: `client_id` and `name`. `email` is required only when the organization enforces it (setting **"Exigir e-mail no cadastro de solicitante"**); if it does and the e-mail is missing, the API rejects with 422 and the tool adds a hint pointing to that setting. Other fields are optional and only sent if provided.

> **Note:** `telephone` is optional here. When it comes to ticket creation, field requirements may differ — they depend on the desk's `required_fields` (see `GET /desks/{id}`), not on the requestor registration endpoint.

**Parameters:**
- `client_id` (number, required): Client to link the requestor to
- `name` (string, required): Requestor name
- `email` (string, optional): Requestor email. Required only when the organization enforces e-mail on requestor registration; when provided it must be a valid e-mail (stored in lowercase)
- `telephone` (string, optional): Requestor phone. If provided, must be a valid number — do not send an empty string (causes 422)
- `can_open_ticket` (boolean, optional): Whether the requestor can open tickets by email
- `extension` (string, optional): Requestor extension
- `country` (string, optional): Country of the **phone number**, ISO 3166-1 alpha-2 (e.g. `BR`, `US`; lowercase is uppercased). Used by the API only to validate and normalize the number; not stored (default `BR`). Only valid together with `telephone`: `country` alone, or a value that is not 2 letters, is rejected locally.

**Returns:** The created requestor's id, name, email (only when there is one) and telephone (if provided).

**Example:**
```json
{
  "client_id": 123,
  "name": "João Silva",
  "email": "joao@empresa.com"
}
```

### update_requestor
Update an existing requestor (`PUT /clients/{id}/requestors/{requestor_id}`). Partial update — only the provided fields are sent. Use `get_requestor` to see the current state before updating.

**Parameters:**
- `client_id` (number, required): Client the requestor belongs to
- `requestor_id` (number, required): Requestor ID to update
- `name` (string, optional): Requestor name
- `telephone` (string, optional): Requestor phone (digits only)
- `email` (string, optional): Requestor email
- `can_open_ticket` (boolean, optional): Whether the requestor can open tickets by email
- `extension` (string, optional): Requestor extension
- `country` (string, optional): Country of the **phone number**, ISO 3166-1 alpha-2 (e.g. `BR`, `US`; lowercase is uppercased). The API uses it only to validate and normalize the number — the phone comes back as `+<DDI><number>` — and does not store it (default `BR`). Only valid together with `telephone`: `country` alone is rejected locally (the API would silently ignore it), and a value that is not 2 letters is rejected locally too.

If no updatable field is provided, returns a friendly error. The response shows the normalized phone and the phone country when they were sent.

**Example:**
```json
{
  "client_id": 123,
  "requestor_id": 555,
  "can_open_ticket": true
}
```

US phone number:
```json
{
  "client_id": 123,
  "requestor_id": 555,
  "telephone": "+1 202 555 0101",
  "country": "US"
}
```

### update_requestor_entities
Update a requestor's custom fields (entities) (`PUT /clients/{id}/requestors/{requestor_id}/entities`). Supports up to 50 fields per request. For checkbox fields with multiple options, send one item per option with `entity_field_id` + `entity_field_option_id` + `value: "true"/"false"`.

**Prefer IDs when known** to avoid resolution round-trips. Use `entity_name`/`entity_field_name`/`entity_field_option_name` for automatic resolution when you don't have the IDs — resolution is scoped to requestor entities (`applied_in: "solicitant"`).

**Parameters:**
- `client_id` (number, required): Client the requestor belongs to
- `requestor_id` (number, required): Requestor ID to update
- `entities` (array, required): List of custom fields (see `update_client_entities` for the item shape)

**Example:**
```json
{
  "client_id": 123,
  "requestor_id": 555,
  "entities": [
    { "entity_field_id": 88, "value": "Premium" }
  ]
}
```

### delete_requestor
Delete a requestor of a client. **Irreversible through the API.** The requestor must belong to the given `client_id`.

**Permissions:** Requires "Gerenciar clientes e grupos de recursos" (403 otherwise).

**Parameters:**
- `client_id` (number, required): Client the requestor belongs to
- `requestor_id` (number, required): Requestor ID to delete (use `list_requestors`/`search_requestor` to find it)

**Example:**
```json
{ "client_id": 724, "requestor_id": 555 }
```

**Behavior observed on 2026-10-06:** the API answers `204` and the requestor disappears from listings (`list_requestors`/`search_requestor`), but `get_requestor` by ID still returns it and repeating the DELETE answers `204` again (soft delete, with no restore endpoint).

**Returns:** `✅ Solicitante #555 (Name) removido` — the name comes from a best-effort lookup before the deletion (if it fails, the delete still runs and the message omits the name). 404 → the requestor does not exist or belongs to another client. Endpoint: `DELETE /clients/{client_id}/requestors/{id}`.

### search_stage
Search for stages of a specific desk to use in ticket updates.

**Parameters:**
- `desk_id` (number, optional): Desk ID to search stages
- `desk_name` (string, optional): Desk name for automatic search (alternative to desk_id). Accepts partial names — e.g. `"cansados"` resolves to `"Dev - Cansados"` (see Smart Name Resolution)
- `limit` (number, optional): Results per page (default: 20, max: 200)
- `offset` (number, optional): Page number (default: 1)

**Note:** At least one parameter (desk_id or desk_name) must be provided. The footer reminds that `update_ticket` accepts the stage ID (`stage_id`) or the name (`stage_name`); without `desk_id`/`desk_name`, `update_ticket` resolves `stage_name` in the ticket's **current** desk (pass the desk only when transferring).

**Example:**
```json
{
  "desk_name": "Suporte",
  "limit": 20
}
```

### search_catalog_item
List or search the service catalog items selectable in tickets of a specific desk. With only the desk (`desk_id` or `desk_name`) it lists all the desk's items, paginated. Use `search` to explore items by keyword (server-side, matches catalog name, area name, or item name). Use `catalog_item_name` to locate a specific item by name (client-side, collapses to single detail when exactly 1 match). `area_id`/`catalog_id` narrow the scope. When the desk has no items, the answer says so and points to `list_desk_services_catalogs`.

> **Disambiguation:** this tool is desk-scoped (items selectable in tickets of a specific desk). To list items for a specific catalog **area** across the whole organization (CRUD management), use `list_services_catalog_items`. To list catalogs org-wide, use `list_services_catalogs`.

**Parameters:**
- `desk_id` (number, required unless `desk_name` is given): Desk ID to search catalog items. Use `list_desks` to find the desk
- `desk_name` (string, required unless `desk_id` is given): Desk name for automatic search (alternative to desk_id). Accepts partial names — e.g. `"cansados"` resolves to `"Dev - Cansados"` (see Smart Name Resolution)
- `search` (string, optional): Free-text term for server-side search across catalog name, area name, and item name. Partial match, case-insensitive, accent-insensitive. Returns a listing with full hierarchy (catalog → area → item). Combinable with `area_id`/`catalog_id` to narrow scope.
- `catalog_item_name` (string, optional): Catalog item name to search (client-side partial match on item name only). 1 match → detailed view; multiple → error with list. Use `search` for broader exploration.
- `area_id` (number, optional): Service area ID to filter results
- `catalog_id` (number, optional): Service catalog ID to filter results
- `limit` (number, optional): Results per page (default: 20, max: 200)
- `offset` (number, optional): Page number (default: 1)

**Note:** `desk_id` or `desk_name` is required; `search`, `catalog_item_name`, `area_id` and `catalog_id` are all optional (`search` wins over `catalog_item_name` when both are given).

**New in v2.80.0 — list by desk alone, totals and empty-desk diagnosis:**
- **Desk alone lists everything:** `{ "desk_id": 15374 }` lists all the desk's items (before: validation error "falta o critério de busca").
- **Pagination footer:** listings keep the same header and item lines; when the desk/filter has more items than the page (total from `X-Total-Items`; without it, when the page is full), the `📊 Paginação` block is appended with the total and the next `offset`.
- **Compact output:** with `verbosity` compact (header `x-tiflux-verbosity: compact` or `TIFLUX_MCP_VERBOSITY=compact`), one line per item keeping the IDs: `- Name (ID: n) · Area (ID: a) · Catalog (ID: c)`. Without explicit verbosity, compact turns on automatically only above 50 items in the page (with a notice); up to 50 the output is unchanged. Responses are capped at ~40k characters, cut at an item boundary with a continuation line.
- **Empty results explain why** (first line unchanged, still `isError`):
  - desk alone (or only `catalog_item_name`) with no items → `A mesa N não tem itens de catálogo selecionáveis; veja os catálogos vinculados com list_desk_services_catalogs.`
  - `search` with no match → the MCP checks the desk's total (1 extra lightweight request): `A mesa N não tem itens…` when it is 0, or `A mesa N tem T itens de catálogo; chame search_catalog_item só com a mesa (desk_id: N) para listá-los.`
  - `area_id`/`catalog_id` with no items → `Para ver todos os itens da mesa, chame search_catalog_item só com a mesa.`
- **Page past the end** (`offset` > 1, empty page, but `X-Total-Items` > 0 — also with `search`/filters) is not an error and has no empty-desk diagnosis: `Nenhum item de catalogo nesta página (offset: 5): a página está além do fim.` + `A mesa N tem T itens de catálogo; com limit L, a última página é offset: P. Use offset de 1 a P.`
  - Without `X-Total-Items` and `offset` > 1, an empty page is also not an error and never claims the desk is empty: `Nenhum item de catalogo nesta página (offset: N): a página pode estar além do fim. Use offset: 1 para ver o início da lista.`
  - The empty-desk diagnosis is never given when `X-Total-Items` > 0.
- **Unknown total:** without `X-Total-Items`, a full page (`items == limit`) still shows the pagination footer with the next `offset`.
- Items with a missing area or catalog are listed with `N/A` instead of failing the whole response.

**New in v2.70.0 — actionable validation errors:** a call without the desk now answers with `**❌ Erro ao buscar item de catálogo**` + `**Problema:**` + `**Como resolver:**` (pointing to `list_desks` / `get_desk`), before the API is called (before: a single line `Erro ao buscar item de catalogo: desk_id ou desk_name e obrigatorio...`). Search results (no item found, several items found) and API errors keep the single-line format. See [Formato de erros](#formato-de-erros). (Since v2.80.0 a call with the desk but no search criterion lists the desk's items instead of failing.)

**Example — list all items of a desk:**
```json
{
  "desk_id": 15374,
  "limit": 50
}
```

Response:
```
Itens de catalogo encontrados (2):

- Reset de senha (ID: 11)
  Area: Infraestrutura (ID: 1)
  Catalogo: TI (ID: 2)

- Instalacao (ID: 12)
  Area: Suporte (ID: 3)
  Catalogo: Atendimento (ID: 4)
```

**Example — free-text search (recommended for exploration):**
```json
{
  "desk_name": "Support",
  "search": "infra",
  "limit": 10
}
```

**Example — locate a specific item by name:**
```json
{
  "desk_name": "Support",
  "catalog_item_name": "Installation",
  "limit": 10
}
```

## Internal Communications

### create_internal_communication
Create a new internal communication in a ticket.

**Parameters:**
- `ticket_number` (string, required): Ticket number where communication will be created
- `text` (string, required): Communication content. Accepts Markdown (bold, lists, headings, code) — the MCP automatically converts it to HTML before sending to the API.
- `files_base64` (array, optional): Array of base64 encoded files `[{content: "base64...", filename: "file.pdf"}]` (max 10 files, 25MB each; `.svg` not accepted — rejected before the API call since v2.72.0)

**New in v1.3.0:** Support for base64 file upload via `files_base64` parameter.

> **Breaking change (v2.8.0):** O parametro `files` (caminhos locais) foi removido. Use a nova tool `upload_ticket_files` para enviar arquivos via base64, ou passe os arquivos diretamente via `files_base64`.

**Fixed in v2.50.1:** `Criada em` in the success response now shows the creation date/time in Brasília time (previously the raw ISO string from the API, e.g. `2026-10-01T14:50:45Z`).

**Fixed in v2.86.1:** file sizes in the success response use the shared size format (`70 Bytes`, `2 KB`, `1.46 MB`); files under 1 KB used to show as `0 KB`. The `Conteúdo` preview also decodes HTML entities (`se x &lt; 10` now reads `se x < 10`).

**Example:**
```json
{
  "ticket_number": "123",
  "text": "Internal communication content",
  "files_base64": [{"content": "base64...", "filename": "relatorio.pdf"}]
}
```

### list_internal_communications
List internal communications for a ticket.

**New in v2.86.0:** the 150-character excerpt marks each pasted image as `[imagem]`, and the first communication with files on the page shows `📎 N arquivo(s) (use get_internal_communication para baixar)` (the list endpoint only returns the file count). To see and download images and attachments, use `get_internal_communication` with the ID.

**Fixed in v2.86.1:** HTML entities left in the excerpt (`&nbsp;`, `&gt;`, `&amp;`, `&#39;`…) are decoded (`Configurações &gt; Geral` now reads `Configurações > Geral`; text the user typed between `<` and `>`, like `<seu-email>`, is kept as text). Numeric entities for control characters, zero-width/bidi marks and lone surrogates are left as they came.

**Header (v2.81.0):** `N de TOTAL` (`X-Total-Items`) or `N nesta página` — was `N encontrados`, the page size.

**Parameters:**
- `ticket_number` (string, required): Ticket number to list communications
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Communications per page (default: 20, max: 200)

**Fixed in v2.50.1:** Each communication's date/time now shows in Brasília time (previously used the host process's timezone, showing the wrong day for events between 21h–0h on a Lambda running in UTC).

### get_ticket_files
Get the files attached to a specific ticket: name, content type, size and download URL. Paginated (default **200 per page**) and with the ticket's total file count (`N de TOTAL` in the header, from `X-Total-Items`).

**Parameters:**
- `ticket_number` (string, required): Ticket number to retrieve files from (`"123"` or `"#123"`; anything else — e.g. `"123?offset=2"` — is rejected locally without calling the API)
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Files per page (default: 200, max: 200). Signed URLs are long: very long responses are cut at a file boundary with the exact `offset`/`limit` to continue.

**Returns:**
List of files with:
- File ID, name (`file_name`), content type
- File size (formatted as KB/MB/GB)
- URL for download
- Pagination block (next page when there are more files)

The API does not return the upload date nor who uploaded the file, so those are not shown.

Only the ticket's own files are listed. Files attached to **internal communications** (`list_internal_communications` shows how many files each one has; download with `get_internal_communication`) and to **answers** (`list_ticket_answers` shows which answers have files; download with `get_ticket_answer`) are separate resources and do not appear here; every response (with or without files, `rich` and `compact`) ends with a line pointing to these tools.

**Example:**
```json
{
  "ticket_number": "123"
}
```

### upload_ticket_files
Upload files to an existing ticket in Tiflux. Files must be provided as base64-encoded content.

**Parameters:**
- `ticket_number` (string, required): Ticket number where files will be attached (e.g., "123", "456")
- `files_base64` (array, required): Array of base64 encoded files `[{content: "base64...", filename: "file.pdf"}]` (max 10 files, 25MB each; `.svg` not accepted — rejected before the API call since v2.72.0)

**Example:**
```json
{
  "ticket_number": "123",
  "files_base64": [
    {"content": "base64encodedcontent...", "filename": "relatorio.md"},
    {"content": "base64encodedcontent...", "filename": "screenshot.png"}
  ]
}
```

**Returns:** Confirmation with list of uploaded files.

**Note:** Uploaded text files (`.md`, `.txt`, `.csv`, `.json`) are sent with the appropriate `charset=utf-8` content type, which prevents character encoding issues (mojibake) in the Tiflux portal.

### delete_ticket_file
Remove a file attached to a ticket in Tiflux.

**Parameters:**
- `ticket_number` (string, required): Ticket number from which the file will be removed (e.g., "123", "456")
- `file_id` (string, required): ID of the file to remove (obtained via `get_ticket_files`)

**Example:**
```json
{
  "ticket_number": "123",
  "file_id": "456"
}
```

**Returns:** Confirmation that the file was removed.

### get_ticket_stages_slas
List the full history of a ticket as it moved through the desk's stages, with the SLA outcome for each stage. Useful for SLA audits, escalation reviews, and bottleneck analysis.

**Parameters:**
- `ticket_number` (string, required): Ticket number (e.g., "123", "456")
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Records per page (default: 20, max: 200)

**Returns:**
Stage transitions **most recent first**. For each one, the formatted output includes:
- Stage name and desk
- Time spent in expedient (`HH:MM`)
- `SLA do estágio` label (**new in v2.72.0**, same vocabulary as `get_ticket`/`list_tickets`): `✅ no prazo` / `❌ estourado` once the ticket left the stage (`attended_at` set); on the current (most recent) stage `⏳ em andamento (vence <date>)` or `⚠️ estourado (desde <date>)`; `— sem SLA de estágio` when there is no expiration; `— sem registro de saída` on an older row without `attended_at` (when the SLA is paused the API deletes the current stage row and clears the previous row's exit — never shown as `❌` anymore). In `compact` the `sla` column carries `no_prazo` / `estourado` / `em_andamento` / `sem_sla` / `sem_saida` (was `true`/`false`).
- SLA expiration timestamp
- When the ticket entered the stage and who moved it
- When (if) the ticket was attended in this stage and by whom

**Empty result:** Tickets on desks **without an active SLA** return an empty list with an explanatory message — this is expected behavior, not an error.

**Pagination:** since v2.72.0 the footer shows the total (`X-Total-Items`) and stops suggesting a next page once it is reached.

**Example:**
```json
{
  "ticket_number": "32",
  "offset": 1,
  "limit": 20
}
```

### get_ticket_service_types
List the service types available for billing/valorization of an appointment on a ticket. Returns the active contract riders (with add-on number, validity, and ID) and the loose services (with ID and name) applicable on the given date. Useful for discovering which services or contracts can be referenced when creating a valued appointment.

**Parameters:**
- `ticket_number` (string, required): Ticket number (e.g., "123", "456")
- `date` (string, optional): Reference date in ISO format `YYYY-MM-DD` (default: today). Cannot be a future date.

**Returns:**
Two sections in the formatted output:
- **📄 Contratos / Adendos vigentes** — for each `contract_rider`: contract name **with the contract ID** (`Contrato: <name> (ID <contract.id>)`, new in v2.72.0 — the ID accepted by `get_ticket_shifts.contract_id`), add-on number (`rider_number`), validity period (`start_date` → `cancel_date`), and the add-on ID.
- **🔧 Serviços avulsos** — for each `loose_service`: `id` + `name`.

Each list can be independently empty (shows "none found" for that section); **both empty** returns an explanatory message (no contracts/services applicable for that ticket on the given date).

**Example:**
```json
{
  "ticket_number": "123",
  "date": "2026-08-04"
}
```

### get_ticket_shifts
List the displacements (travel/visit) **available** (registered) for valorization of an appointment on a ticket. For the displacements and rides already **entered** on the ticket, with values and totals, use `list_ticket_shift_entries`. Displacement is a valorization component representing the travel cost to the client. Useful for discovering which displacements can be referenced when creating a valued appointment. Sister tool of `get_ticket_service_types`.

**Parameters:**
- `ticket_number` (string, required): Ticket number (e.g., "98875", "123")
- `contract_id` (number, optional): Contract ID, **not the add-on ID** (positive integer; the `ID N` next to the contract in `get_ticket_service_types`). With it, **only** that contract's displacements are returned — the generic, client and contract-group ones are left out. Omit to return all displacements applicable to the ticket. A non-integer value fails locally with a clear message, without calling the API.

**Returns:**
List of available displacements. Each displacement includes:
- `name` and `id`
- `reference` scope label (All = generic for all clients/contracts; Client = exclusive to the client; Contract = exclusive to the contract; Shared = group of contracts)
- Linked `contract` or `client` when present (not shown for generic "All" items)

Empty result returns a friendly explanatory message; with `contract_id` (since v2.72.0) it explains that the generic/client/group displacements were left out and suggests querying again without `contract_id`.

**Example:**
```json
{
  "ticket_number": "98875",
  "contract_id": 88558
}
```

### get_ticket_checklists
List the checklists (forms) of a ticket, with all fields and their fill state. Useful for understanding which fields are pending and **why a ticket cannot be closed** — a checklist with `pending: true` means there is a required unfilled field blocking closure. Each field shows its `index` (the only way to reference it for writing), type, whether it is required, fill state, and the value or options depending on the field type. **Option ids for `checkbox` and `radio` fields are exposed in the output** so they can be used directly in `update_ticket_checklist_item`.

**Parameters:**
- `ticket_number` (string, required): Ticket number (e.g., "98875", "123")
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Checklists per page (default: 20, max: 200)

**Returns:**
Per checklist:
- Header `### N. <name> (ID: <id>)` — the ID in parentheses is the `checklist_id` expected by `update_ticket_checklist_item` (not the order number `N`). Checklists without an id (not originated from a template) show `(sem ID — não editável pela API)`.
- Name, description, `required` (informational — whether the checklist is required for the client/catalog item), `pending` (whether a required field is missing — this blocks closure), creation and update dates (**fixed in v2.50.1:** now shown in Brasília time — previously used the host process's timezone, showing the wrong day for events between 21h–0h on a Lambda running in UTC).

Per field (`fields[]`):
- `index`: the positional reference for the field (the only identifier — not persistent across changes)
- `title`, `type` (`text`, `textarea`, `value`, `radio`, `checkbox`)
- Whether it is required and whether it is filled
- Visual marker for required-but-unfilled fields (blocks ticket closure)
- Value/options by type:
  - `text` / `textarea` / `value`: shows the filled value or "— vazio —"
  - `radio`: shows the chosen option and lists all available options with their ids (e.g., `[id: 2] Média`) for use in `update_ticket_checklist_item`
  - `checkbox`: lists all options with their ids and marks which are checked (☑ `[id: a] E-mail`) and which are not (☐ `[id: b] VPN`); `id: null` is also displayed (it is addressable via the API)

**Example:**
```json
{
  "ticket_number": "98875",
  "offset": 1,
  "limit": 20
}
```

Empty result (no checklists) returns a friendly explanatory message. A ticket without checklists can be closed normally.

### list_ticket_extra_values
List the **extra values** of a ticket (portal tab "Valorização" → "Valores extras"): what will be **charged to the client** on top of the service (e.g., travel, a part, after-hours work). Read-only — the API v2 has no route to create, edit or remove entries.

**Parameters:**
- `ticket_number` (string, required): Ticket number (e.g., "6167")
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Entries per page (default: 20, max: 200)

**Example:**
```json
{
  "ticket_number": "6167",
  "offset": 1,
  "limit": 20
}
```

**Returns** (per entry): date, item (the org's "Valores extras" catalog item, or "Inserido manualmente" for manual entries), description (truncated at 500 chars in `rich`, 120 in `compact`), quantity, unit value, total value, who created it, files (up to 5 per entry with name, size and link, plus "+N arquivos"; `compact` shows only the count) and **Faturado: Sim/Não** (`billed`).

- **Sum footer:** sum of `total_value` of the visible entries, split into **faturado × a faturar** (e.g., `Total do ticket: R$ 201,50` / `Faturado R$ 46,50 · A faturar R$ 155,00`). The label is "Total do ticket" when page 1 covers every entry (`X-Total-Items` ≤ entries shown); otherwise "Soma desta página". Negative values are summed with their sign (the server does not validate it).
- **Masking:** without the permission **"Visualizar valores dos tickets"**, `unitary_value`/`total_value` come as `--` — except on entries the user created — and are shown as "oculto (sem permissão)" (never `R$ 0,00`). They stay out of the sum, with a note of how many were left out; with some entries hidden the label becomes "Total do ticket (só valores visíveis)" / "Soma desta página (só valores visíveis)", and with every entry hidden no sum is shown ("Soma indisponível: nenhum valor visível"). Blank values are treated the same way. `quantity` and `billed` are never masked.
- **File links** are signed URLs valid for **72 h**.
- An extra value that has already been billed can no longer be edited or removed in the portal. When tickets are grouped (merged), extra values move to the main ticket.
- Not included here: loose appointment values (`list_appointments`) and travel — for the displacements entered on the ticket, with totals, use `list_ticket_shift_entries` (`get_ticket_shifts` only lists the displacements available). For what the operation spent (not charged), use `list_ticket_internal_costs`.
- Errors: 404 (ticket not found or from another org), 422 (invalid `ticket_number`); a `ticket_number` that is not a positive integer is rejected before calling the API, 403 `40301` (needs "Visualizar e abrir tickets" / "Visualizar tickets em que eu não sou o responsável"; client users have no access), 403 `40304` (no Tickets license).
- Response budget: auto `compact` above 50 entries without explicit verbosity; ~40k cut at an entry boundary with continuation line (the sum is recalculated over the entries shown).

### list_ticket_internal_costs
List the **internal costs** of a ticket (portal tab "Valorização" → "Custos internos"): what the operation **spent** to serve the ticket. Internal costs are **not charged to the client**. Read-only.

**Parameters:** same as `list_ticket_extra_values` (`ticket_number` required, `offset`, `limit`).

**Example:**
```json
{
  "ticket_number": "6167"
}
```

**Returns:** same entry layout as `list_ticket_extra_values`, **without** the Faturado column and the billed split (internal costs have no billing concept). Same sum footer ("Total do ticket" / "Soma desta página"), same masking rule (`--` → "oculto (sem permissão)", out of the sum), same 72 h file links, errors and response budget. When tickets are grouped (merged), internal costs **do not move**: they stay on the grouped (cancelled) ticket.

### list_ticket_shift_entries
List the displacements (travel) and rides (**caronas**) **entered** on a ticket (portal tab "Valorização"), one item per appointment, with the totals of the whole ticket. Read-only. For the displacements **available** (registered) to valorize an appointment, use `get_ticket_shifts`.

**Parameters:**
- `ticket_number` (string, required): Ticket number (e.g., "6167"). Digits only; anything else is rejected before calling the API
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Entries per page (default: 20, max: 200)

**Example:**
```json
{
  "ticket_number": "6167"
}
```

**Returns:**
- Header `🚗 Deslocamentos lançados — Ticket #N (x de y)`.
- **Totals of the whole ticket** (not of the page), read from the response headers `X-Total-Loose-Value` and `X-Total-Contract-Value`: `Totais do ticket: Avulsos R$ 150,55 · Contrato/grupo R$ 140,00 (sem garantia)`. They leave out appointments under warranty and rides, and are never recalculated from the page. Both masked (`--`, no "Visualizar valores dos tickets" permission) → `valores ocultos (sem permissão)`; a missing or non-numeric header shows as `indisponível` instead of blaming permission.
- **Rides received** — the tickets that took a ride on this ticket's displacement — shown once in the header: `Caronas neste deslocamento: #38 (1 apontamento), #987613 (2 apontamentos)` (up to 10 tickets, then `+N`; `compact` shows only the count).
- One entry per appointment:
  - **Date** exactly as the API returns it — it follows the locale's date format: `11/03/2025` (= March 11th) in Portuguese, `2025-03-11` in English (the Swagger example).
  - **Kind**: `Avulso` (loose), `Contrato`, `Grupo de contratos`, `Carona` or `Deslocamento removido` (the displacement registration was deleted).
  - Displacement name, contract or contract group, and **value** — the value stored on the entry, not the current registered price.
  - **Faturado** `Sim`/`Não` only on loose displacements (`—` when the API sends null); contract and ride entries have no billing flag.
  - **Em garantia** when the appointment is under warranty (out of the totals).
  - Who entered it and the appointment id.
  - A **ride** shows `Pega carona no ticket #X, sem custo próprio` — it reuses the displacement of another ticket and has no cost of its own (`ticket dono removido` when the owner ticket was deleted).
- Empty page: `Nenhum deslocamento lançado no ticket #N` (with `offset` > 1, a hint to go back to `offset: 1`).
- `compact`: one line per entry, `data|tipo|deslocamento|contrato|valor|fat|garantia|por|apont`.

**Notes:**
- **Masking:** without the permission **"Visualizar valores dos tickets"**, `value` comes as `--` — except on the user's own appointments — and is shown as "oculto (sem permissão)" (never `R$ 0,00`); the totals come as `--` and are shown as "valores ocultos (sem permissão)". Old entries stored without a value show `—`.
- Errors: 404 (ticket not found or from another org), 422 (invalid parameter), 403 `40301` (needs "Visualizar e abrir tickets" / "Visualizar tickets em que eu não sou o responsável"; client users have no access), 403 `40304` (no Tickets license).
- Response budget: auto `compact` above 50 entries without explicit verbosity; ~40k cut at an entry boundary with continuation line (the totals stay those of the whole ticket).

### update_ticket_checklist_item
Fill or clear a single checklist field for a ticket. One field per call (1:1 with the API). Use `get_ticket_checklists` first to obtain `checklist_id`, `index`, and the option ids for `checkbox`/`radio` fields.

**Important constraints:**
- Checklists without an `id` (not originated from a template) cannot be updated.
- Fields of a closed ticket cannot be updated.
- The payload is mutually exclusive: send either `value` OR `options`, never both.

**Parameters:**
- `ticket_number` (string, required): Ticket number (e.g., "98875")
- `checklist_id` (number, required): Checklist ID — the ID in parentheses in the `get_ticket_checklists` header (e.g. `### 1. Checklist 1 (ID: 4539)` → `4539`), not the order number
- `index` (number, required): Field position within the checklist (from `get_ticket_checklists`)
- `value` (string | number | null, optional): Value to fill. Use for `text`, `textarea`, `value` fields (any string/number) and `radio` (the option id). `null` clears simple fields (text, textarea, value, radio); a **checkbox is not cleared with `null`** (the API answers 422 "does not accept the value attribute", shown under `Detalhes:`): uncheck it with `options: [{ id, checked: false }]`. Mutually exclusive with `options`.
- `options` (array, optional): For `checkbox` fields only. Array of `{ id, checked }` — send only the options you want to change; others remain unchanged. Use the ids from `get_ticket_checklists`. Mutually exclusive with `value`.

**Payload by field type:**

| Field type | Payload |
|------------|---------|
| `text` / `textarea` / `value` | `{ "value": "text content" }` |
| `radio` | `{ "value": "<option_id>" }` (id from `get_ticket_checklists`) |
| `checkbox` | `{ "options": [{ "id": "<option_id>", "checked": true }] }` |
| Clear a simple field (text/textarea/value/radio) | `{ "value": null }` |
| Clear a checkbox | `{ "options": [{ "id": "<option_id>", "checked": false }] }` |

**Examples:**
```json
// Fill a text field
{ "ticket_number": "98875", "checklist_id": 2, "index": 0, "value": "Client notified" }

// Select a radio option
{ "ticket_number": "98875", "checklist_id": 2, "index": 3, "value": "2" }

// Mark checkbox options
{ "ticket_number": "98875", "checklist_id": 2, "index": 4, "options": [{ "id": "a", "checked": true }, { "id": "b", "checked": false }] }

// Clear a simple field (checkbox: use options with checked: false)
{ "ticket_number": "98875", "checklist_id": 2, "index": 1, "value": null }
```

**Returns:** The updated checklist with all fields and their new state, plus the `pending` status of the checklist (whether it still blocks ticket closure).

**Errors:**
- `404`: Ticket or checklist not found. **New in v2.71.0:** when the API says which item is missing (checklist or field index, e.g. `field index 999 does not exist`), the error shows it under `**Detalhes:**` with `**Como resolver:**` pointing to `get_ticket_checklists` (before: always "Ticket #N não encontrado"). A missing or non-integer `checklist_id`/`index` also answers with that `Como resolver`.
- `422`: Attribute incompatible with field type (e.g., `value` sent to a `checkbox` field — use `options` instead)
- `403`: No permission or no Tickets license

### list_ticket_answers
List answers (communications with the client) of a specific ticket, paginated. To analyse the conversations of **several** tickets (complaint reasons, tone, who took long), use [`get_tickets_conversations`](#get_tickets_conversations) — up to 20 tickets per call.

**Parameters:**
- `ticket_number` (integer, required): Ticket number to list answers from
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Answers per page (default: 20, max: 200)

**Returns:**
Each answer includes:
- Author name, date/time (**fixed in v2.50.1:** Brasília time — previously used the host process's timezone), origin labelled (**new in v2.72.0:** `TiFlux Web`, `E-mail`, `Portal do cliente`, `API`, `Agente`; an unknown value is shown as is, empty → `—`)
- File count indicator
- Preview of the content (first 200 characters), converted from HTML to Markdown (**new in v2.72.0:** line breaks, links and images as `![](url)`, no `&nbsp;`)
- Pagination info with the total (`X-Total-Items`, **new in v2.72.0**: header `N de TOTAL encontradas`) and hint for next page

**Example:**
```json
{
  "ticket_number": 123,
  "offset": 1,
  "limit": 20
}
```

### get_tickets_conversations
**New in v2.89.0.** Reads the conversation of **several tickets in one call** (1 to 20), already summarized, for batch analysis: complaint reasons, tone, who took long, what the client asked. For a single ticket use `get_ticket` + `list_ticket_answers`; to count tickets use `list_tickets` with `group_by`.

**Parameters:**
- `ticket_numbers` (string or array, required): Ticket numbers, comma-separated or as a list, 1 to 20 (e.g. `"123,456,#789"` or `[123, 456]`). Accepts `#123`; duplicates are removed. More than 20 → validation error without calling the API.
- `include_internal_communications` (boolean, optional, default `false`): Also merges the ticket's internal communications into the timeline (`GET /tickets/{n}/internal_communications`).

**Per ticket** (concurrency 4, 40 s budget): `GET /tickets/{n}` (header and description) and `GET /tickets/{n}/answers?limit=200` (the API returns newest first; the MCP shows them in **chronological order**).

**Returns:** one block per ticket read, starting with `**<i>. Ticket #N**`, one field per line:
```
**1. Ticket #123**
**Título:** Impressora não imprime
**Cliente:** ACME
**Mesa:** Suporte N1
**Estágio:** Em andamento
**Responsável:** Ana
**Status:** Aberto | criado 2026-12-01 09:12 | 6 respostas
**Descrição:** <markdown, cut>
- 2026-12-01 09:30 · Ana (atendente · TiFlux Web): <cut text>
- 2026-12-01 10:02 · João (cliente · E-mail): <cut text>
- … 3 respostas do meio omitidas (veja list_ticket_answers #123)
- 2026-12-03 16:40 · Ana (atendente · TiFlux Web): <cut text>
```
- **Role:** `atendente` when the answer has a `user_id` > 0; `cliente` otherwise (answers received by email, from the client portal or registered on behalf of the client). The origin uses the same labels as `list_ticket_answers`. Closed tickets add `fechado <date>` to the `Status` line.
- **Cuts** (compact / rich): description 300 / 800 characters, each answer 200 / 600, always with `…`. Before the cut, images become `[imagem]` and links keep only their text (`[link]` when empty), so long URLs (e.g. pre-signed S3 links in e-mail signatures) don't use up the excerpt. The full text of an answer is in `get_ticket_answer`. Text is flattened to one line and a leading `#` is escaped (`\#`).
- **Budget:** each ticket gets ~40,000 / number of tickets characters (at least 1,800). When the answers do not fit, the first and the latest answers are kept and a line says how many were omitted. A ticket with more than 200 answers says how many older ones were not read. The whole result stays within ~40,000 characters.
- **Failures don't break the batch:** `Ticket #N: não encontrado` (404), the Tickets-license text (403 `40304`; if every ticket is refused, the usual license error), `Ticket #N: erro <code>` for others.
- **Footer:** `Lidos: X de Y.`; when the time runs out or a ticket fails with a transient error, `Não lidos: #a, #b → chame de novo com ticket_numbers="a,b".`; and the batch hint: for more than 20 tickets, get the numbers with `list_tickets` (compact, `limit` 200) and call in batches of 20, **one at a time, never in parallel** (API rate limit of 120 requests/min), noting each batch's conclusion before the next. On a `429` (after the HTTP client's own retry) the batch **stops querying**: the tickets not yet started go to `Não lidos` and the footer asks to wait about 1 minute before calling again. Free text (answers, communications, description, title) is emitted with every `*` escaped, so a customer's `<b>Responsável:</b>` cannot forge a `**Campo:**` line of the block.

**Example:**
```json
{
  "ticket_numbers": "101,102,103",
  "include_internal_communications": false
}
```

### get_ticket_answer
Get the full detail of a specific answer from a ticket, including attached files.

**Parameters:**
- `ticket_number` (integer, required): Ticket number
- `answer_id` (integer, required): ID of the answer to retrieve

**Returns:**
- Full answer content in Markdown (**new in v2.72.0:** converted from the API HTML — line breaks, entities, links, images as `![](url)`; capped at 40,000 characters with a warning), author, date (**fixed in v2.50.1:** Brasília time — previously used the host process's timezone), origin labelled (`TiFlux Web`, `E-mail`, `Portal do cliente`, `API`, `Agente`)
- Complete list of attached files with name, **ID**, type, size and download URL. **New in v2.71.0:** each file shows `(ID: <id>)` — the `file_id` accepted by `delete_ticket_answer_file`. **Fixed in v2.86.1:** sizes use the shared format (`70 Bytes`, `2 KB`, `1.46 MB`); files under 1 KB used to show as `0 KB`. A 404 tells a missing ticket (`Ticket #N não encontrado`) from a missing/deleted answer (`Resposta não encontrada` + the API detail, e.g. `answer was deleted`, + `list_ticket_answers`).

**Example:**
```json
{
  "ticket_number": 123,
  "answer_id": 501
}
```

### delete_ticket_answer
Remove an answer (client communication) from a ticket in Tiflux.

**Parameters:**
- `ticket_number` (string, required): Ticket number from which the answer will be removed (e.g., "123", "456")
- `answer_id` (string, required): ID of the answer to remove (obtained via `list_ticket_answers` or `get_ticket_answer`)

**Example:**
```json
{
  "ticket_number": "123",
  "answer_id": "501"
}
```

**Returns:** Confirmation that the answer was removed.

**Rules and errors (new in v2.71.0):** only the user who created the answer can delete it, and answers registered as the client cannot be deleted through the API (403 → "Só quem criou a resposta pode apagá-la…"). An answer that was already deleted answers `**ℹ️ A resposta já foi apagada…**`; an unknown answer answers `Resposta não encontrada` + `**Como resolver:**` (`list_ticket_answers`). The `**Resposta ID:**` and `**Código:**` lines are kept.

### delete_ticket_answer_file
Remove a file attached to a specific ticket answer in Tiflux.

**Parameters:**
- `answer_id` (string, required): ID of the answer from which the file will be removed (obtained via `list_ticket_answers` or `get_ticket_answer`)
- `file_id` (string, required): ID of the file attached to the answer — use `get_ticket_answer`: the ID is in parentheses on each attachment (**new in v2.71.0**; before, the IDs were not shown).

**Example:**
```json
{
  "answer_id": "501",
  "file_id": "1"
}
```

**Returns:** Confirmation that the file was removed.

### get_ticket_histories
List the event history (timeline) of a ticket, showing field changes, stage transitions, appointments and other events. Paginated.

**What the API v2 history covers:** only **stages** and **appointments**. Answers, attachments, checklists, internal communications, SLA and field edits without a stage change are **not** in it — use `list_ticket_answers`, `get_ticket_files`, `get_ticket_checklists`, `list_internal_communications` and `get_ticket_stages_slas`. The response says so.

**Parameters:**
- `ticket_number` (integer, required): Ticket number to retrieve history for
- `history_of` (integer, optional — **new in v2.72.0**, was required): `0` = stage history only, `1` = appointment history only. **Omitted (default):** the MCP fetches both sources — only the pages of 200 needed to cover `offset × limit` (up to 5 × 200 per source, with a warning if it cuts) —, merges them by date (most recent first) and paginates locally with exact `offset`/`limit`; the total is the sum of the two API totals. Each event is tagged `· estágio` or `· apontamento`. If one source fails (e.g. no permission for appointments), the other is returned with a warning naming the failed `history_of`.
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Events per page (default: 20, max: 200)
- `type_id_attr` (integer, optional, ≥ 1): **Appointment ID** — filters the history of that appointment; only with `history_of=1` (with `history_of=0` or in the combined mode it is ignored with a warning)
- `operation` (string, optional): Filter by operation type (`"created"`, `"updated"`, `"deleted"`) — only considered when `history_of=1` (ignored with a warning in the combined mode)

**Returns:**
For each event:
- Action description, user, date/time (**fixed in v2.50.1:** Brasília time — previously used the host process's timezone, showing the wrong day for events between 21h–0h on a Lambda running in UTC), event type and operation
- Diff of changed fields with old → new values. **Fixed in v2.50.1:** date-time values with a timezone (e.g. `changed_first_stage_at: "2026-10-01T15:28:17Z"`, or any column saved as `...000Z`) are shown in Brasília time (`01/10/2026, 12:28:17`; `compact`: short ISO in Brasília time with offset, `2026-10-01T12:28-03:00` — UTC `Z` until v2.63) instead of raw ISO — detected by the value, not the field name. Appointment time-of-day values (`init_time`/`end_time`) are `HH:MM` strings already in the organization's timezone and are shown as-is. Plain dates and other values are unchanged.
- **New in v2.72.0:** appointment events (created/deleted, where `changes` is null) show `🕒 Apontamento:` with the API `appointment_details` (date, duration, displacement, contract, user, attendance type); `action_details`, when not empty, appears under `ℹ️ Detalhes:`. The footer shows the total (`X-Total-Items`).

**Example:**
```json
{
  "ticket_number": 123,
  "history_of": 0
}
```

### reopen_ticket
Reopen a closed or canceled ticket. Tickets that have been billed cannot be reopened.

**Batch (v2.81.0, v2.95.0):** Works on one ticket per call. A batch takes 3 steps: 1) list with `list_tickets` (`limit` up to 200) and follow the pages until the whole filter is covered, without waiting for the user to ask for "próximos"; 2) before executing, show a summary: the action, the filters used, the total ("são N tickets") and a few examples (number and title); 3) call once per ticket; a failure on one does not stop the others. Confirmation: if the platform already confirms writes with an execute button, call and show the summary alongside, without asking by text; otherwise, ask to confirm the summary before calling.

**Parameters:**
- `ticket_number` (integer, required): Ticket number to reopen
- `disapproval_reason` (string, optional): Becomes a **public answer** to the client on the ticket. Only used when the ticket is closed pending review (then it is required); on a cancelled or already reviewed ticket the API ignores it.

**Business Rules:**
- Tickets that have been **billed** cannot be reopened (API returns 422)
- `disapproval_reason` is mandatory when reopening a ticket that is pending review/approval
- The reopened ticket goes back to the desk's **first stage**; on a ticket pending review, `disapproval_reason` is recorded as a **public answer** on the ticket (on an already reviewed ticket the API does not use it)

**New in v2.71.0:** the success message says the ticket went back to the desk's first stage and, with `disapproval_reason`, that on a ticket pending review the reason was recorded as a public answer (before: "O ticket foi reaberto e está disponível para atendimento novamente").

**Example:**
```json
{
  "ticket_number": 123,
  "disapproval_reason": "The solution did not resolve the issue"
}
```

### merge_ticket
Merge ("Agrupar ticket" in the portal) one ticket into another. The ticket in `merge_ticket_number` is **cancelled** and its content moves to the main ticket (`ticket_number`), which is kept. **Irreversible: there is no "ungroup".** Requires the "Editar tickets" permission, and the main ticket must be in your desks/clients. Before calling, confirm with the user which ticket stays and which is cancelled, showing title and client of both (via `get_ticket`).

**Parameters:**
- `ticket_number` (integer, required): Main ticket, **kept**; receives the content
- `merge_ticket_number` (integer, required): Ticket to be merged, **cancelled**

**What moves to the main ticket:** answers, internal communications, appointments, extra values, history, equipment loans and attachments.

**What does NOT move (stays in the cancelled ticket):** internal costs, checklists, custom fields, linked chats, URLs, signatures, SLA times, satisfaction survey and the cancelled ticket's child tickets.

**Side effects:** an automatic reply ("Esse ticket foi agrupado com o ticket N") is posted on the main ticket, authored as `[MCP] <name>` in an OAuth session or `[API] <name>` with an API key, and it may email the requester. On an **internal desk** it is saved as an internal communication instead (no author prefix, no email to the requester). When the organization can send communications, a merge email also goes to the merged ticket's responsible (and, outside internal desks, to its requester and followers). The merged ticket's followers and requester email are added to the main ticket's followers. After merging, `get_ticket` on the merged ticket shows "Agrupado no ticket #N" (instead of "Ticket pai"); on the main ticket the merged ones appear among "Tickets filhos" (the API does not tell them apart). Reopening the merged ticket with `reopen_ticket` is allowed but does **not** ungroup it: it comes back open, empty (its answers stay on the main ticket) and still linked to the main ticket.

**Common errors (422, all blockers listed at once, translated to PT-BR):** main ticket closed, main ticket is a child of another (both at once usually mean the main ticket was itself merged into another; the tool says so and asks you to check with `get_ticket` which ticket it was merged into and use that one as the main ticket, instead of suggesting `reopen_ticket`), ticket to merge already closed/revised, different clients, pending pre-appointment (resolve via `list_pre_appointments`), appointment type mismatch between desks, ticket to merge not found or outside your desks. 403: missing "Editar tickets" permission or Tickets license; 404: main ticket not found. Timeout, network error or HTTP 5xx: the request is never retried and the outcome is uncertain, so the tool asks you to check both tickets with `get_ticket` before repeating the call.

**Example:**
```json
{
  "ticket_number": 435,
  "merge_ticket_number": 436
}
```

### get_internal_communication
Get a specific internal communication by ID, with the full text in Markdown, the images pasted in the text as `![name](url)` and the attached files with name and download link. Use it to download images and attachments of a communication: `list_internal_communications` only shows how many files there are. Internal communication files do not appear in `get_ticket_files`.

**New in v2.86.0:**
- Text in Markdown (line breaks, links and images preserved; `javascript:` links dropped), capped at 40,000 characters with a warning.
- Section `**📎 Arquivos Anexados (N):**` with name, `file_id`, size, content type and `🔗 [Download](url)` (only for `http(s)` URLs).
- The API signs image and attachment URLs at read time, valid for **72 hours**. When there is an image or attachment, the response ends with: `*Links válidos por 72 horas a partir desta consulta. Depois disso, chame get_internal_communication de novo para gerar links novos.*`

**Parameters:**
- `ticket_number` (string, required): Ticket number containing the communication
- `communication_id` (string, required): ID of the internal communication to retrieve

### update_internal_communication
Update the text of an existing internal communication in a ticket. Only the author of the communication can edit it.

**Parameters:**
- `ticket_number` (string, required): Ticket number where the communication exists (e.g., "123", "456")
- `communication_id` (string, required): ID of the internal communication to update (obtained via `list_internal_communications` or `get_internal_communication`)
- `text` (string, required): New content of the internal communication. Accepts Markdown (bold, lists, headings, code) — the MCP automatically converts it to HTML before sending to the API.

**Example:**
```json
{
  "ticket_number": "123",
  "communication_id": "101",
  "text": "Updated communication content with **important** details."
}
```

**Returns:** Confirmation with updated communication content.

**Note:** The Tiflux API only allows the author of the communication to edit it. A 403 error will be returned if the authenticated user did not create the communication.

### delete_internal_communication
Remove an internal communication from a ticket in Tiflux.

**Parameters:**
- `ticket_number` (string, required): Ticket number from which the communication will be removed (e.g., "123", "456")
- `communication_id` (string, required): ID of the internal communication to remove (obtained via `list_internal_communications`)

**Example:**
```json
{
  "ticket_number": "123",
  "communication_id": "101"
}
```

**Returns:** Confirmation that the internal communication was removed.

## Appointments (Time Tracking)

### create_appointment
Create a new appointment (work-hour record) on a specific ticket. Supports both non-valued (simple) and valued appointments (attended externally/remotely/internally, with contract or loose service billing, optional travel shift, guarantee flag, and manual value). To fix an appointment already entered, use `update_appointment` (`create_appointment` creates another one).

**Real time and description (v2.95.0):** never invent the time or the description: use the ones the user gave; without a time, ask before calling. Across several tickets, each appointment carries the real time of that work: repeating the same interval on several tickets distorts the recorded hours. This tool does not discover the worked hours nor write the description: the user provides both. The ticket cannot be in the first stage (move it first with `update_ticket`).

**Refusal hints (v2.95.0):** `Can't add appointment in first stage` → `**Como resolver:**` to move the ticket with `update_ticket` (`stage_name`) and add the appointment again; `You already have appointments booked within the time period provided` → the interval overlaps another appointment of yours (on any ticket): ask the user for the real time, do not shift it on your own. The "Contrato não permite apontamento" answer (below) still comes first.

**Parameters (required):**
- `ticket_number` (string, required): Ticket number where the appointment will be created (digits only; `"#123"` is accepted). To find the number, use `list_tickets`.
- `date` (string, required): Appointment date in `YYYY-MM-DD` format. Future dates are not allowed.
- `init_time` (string, required): Start time in `HH:MM` format (e.g. `"09:00"`, `"14:30"`)
- `end_time` (string, required): End time in `HH:MM` format. Must be greater than or equal to `init_time`.
- `description` (string, required): Description of the work performed

**Parameters (valorization — required for desks with valorization enabled):**
- `attendance` (integer, optional): Attendance type: `1` = External (presencial), `2` = Remote, `3` = Internal. Required on desks with valorization.
- `attendance_kind` (integer, optional): Service type: `1` = Loose (avulso), `2` = Contract. Required on desks with valorization.
- `contract_rider_id` (integer, optional): Contract add-on ID **valid (in-period) on the appointment's `date`**. Required when `attendance_kind=2`. Use `contract_name` to resolve by name. **Caution:** `get_ticket_service_types` may list riders outside their validity period even when the `date=` filter is used — always verify `start_date`/`cancel_date` of the chosen rider before using this field.
- `loose_service_id` (integer, optional): Loose service ID. Required when `attendance_kind=1`. Use `loose_service_name` to resolve by name.
- `shift_id` (integer, optional): Travel/displacement ID (visit cost). Only with `attendance=1`. Exclusive with `shift_owner_ticket_number`. Use `shift_name` to resolve by name.
- `shift_owner_ticket_number` (integer, optional): Ticket number of another open ticket from the same client that already has the travel cost charged (carona). Only with `attendance=1`. Exclusive with `shift_id`.
- `guarantee` (boolean, optional): Guarantee appointment — value forced to zero, does not bill. Cannot be used together with `value`.
- `value` (number, optional): Manual value (0–9999999.99). Only with `attendance_kind=1`. If omitted, calculated automatically. Cannot be used with `attendance_kind=2` or `guarantee=true`.
- `external_user_name` (string, optional): Name of the executor in an external tool (max 255 chars, no `<` or `>`). Valid on any desk type.

**Name resolution parameters (Smart Name Resolution):**
- `shift_name` (string, optional): Partial shift/displacement name — resolves to `shift_id`. Preference: `shift_id` wins if both given. The term must match the start of a word in the name (a loose substring in the middle no longer resolves); a tie between candidates only resolves when exactly one is an exact name match, otherwise it's an ambiguity error. Candidates are filtered by the rider's contract (`contract_rider_id`/`contract_name`) when known — shifts from other contracts are discarded, mirroring the API's own validation. This matters because the same client can have multiple contract renewals sharing the exact same shift name (e.g. three "Joinville" shifts under three different contract IDs) — only the contract filter disambiguates them.
- `loose_service_name` (string, optional): Partial loose service name — resolves to `loose_service_id`. Preference: `loose_service_id` wins if both given. Same matching rule as `shift_name` (start-of-word match, exact-name tiebreak).
- `contract_name` (string, optional): Partial contract name — resolves to `contract_rider_id`. Preference: `contract_rider_id` wins if both given. Same matching rule as `shift_name` (start-of-word match, exact-name tiebreak) — commonly ambiguous when a client has renewed the same contract (identical name, different `contract.id`); use `contract_rider_id` directly in that case.

**Cross-field rules (validated locally before API call):**
- `attendance_kind=1` (Loose) requires `loose_service_id`; rejects `contract_rider_id`
- `attendance_kind=2` (Contract) requires `contract_rider_id`; rejects `loose_service_id` and `value`
- `shift_id` and `shift_owner_ticket_number` are mutually exclusive (never both)
- `shift_id` or `shift_owner_ticket_number` requires `attendance=1` (External)
- `value` requires an explicit `attendance_kind=1` (rejected when `attendance_kind` is omitted)
- `guarantee=true` rejects `value`
- `external_user_name` max 255 chars, no `<` or `>`

> **Contract rider out of validity period (item 5):** If the chosen `contract_rider_id` is cancelled or outside its validity period on the appointment's `date`, the API returns a `422`. The tool detects this and returns a descriptive error, reminding you to check `start_date`/`cancel_date` of the rider — and that `get_ticket_service_types` may include expired riders even with the `date=` filter active.

> **Contract that doesn't allow appointments:** if the rider belongs to a contract with "Permitir apontar" off (`allow_appointment: false`), the API returns `422` (`contract_rider_id: belongs to a contract that does not allow appointments`). The tool returns **"Contrato não permite apontamento"** and points to the two ways out: pick another rider (`get_ticket_service_types` only lists riders that accept appointments) or turn the flag back on with `update_contract` (`allow_appointment: true`, requires "Gerenciar contratos").

> **Desks with valorization enabled:** When the ticket's desk requires valorization, calling `create_appointment` without `attendance` and `attendance_kind` results in a `422` from the API. The tool catches this and returns a guided error message:
>
> ```
> ❌ Esta mesa exige informações de valorização
>
> A mesa do ticket #X está configurada com valorização de apontamentos, então
> `attendance` e `attendance_kind` são obrigatórios.
>
> • `attendance`: 1 = Externo (presencial), 2 = Remoto, 3 = Interno
> • `attendance_kind`: 1 = Avulso (exige `loose_service_id`), 2 = Contrato (exige `contract_rider_id`)
> ```
>
> Note: `attendance` and `attendance_kind` remain optional in the schema because desks _without_ valorization reject them at the API level — the tool cannot know the desk's configuration before the API call.

**New in v2.69.0 — actionable validation errors:** a malformed integer in `attendance`, `attendance_kind`, `contract_rider_id`, `loose_service_id`, `shift_id` or `shift_owner_ticket_number` now answers with the title `**❌ Erro ao criar apontamento**` followed by `**Problema:**` and `**Como resolver:**` (before: `**❌ Parâmetro inválido**` with the message below it). A missing `ticket_number`, `date`, `init_time`, `end_time` or `description` uses the same format. `Regra de negócio violada` and the name-resolution errors are unchanged. See [Formato de erros](#formato-de-erros).

**Returns:** Confirmation of the created appointment (ID, date, time range, description, attendant). When resolved by ID or by name, the confirmation also echoes back the contract/loose service/shift that was actually used — e.g. `**Contrato:** Contrato de Licença de Uso (#88558, aditivo 266123)` when resolved by name, or `**Contrato:** aditivo 266123` when passed directly by ID. A field that wasn't used for the appointment shows no line at all.

**Example (valued appointment — loose service):**
```json
{
  "ticket_number": "258",
  "date": "2026-08-17",
  "init_time": "09:00",
  "end_time": "11:00",
  "description": "On-site support — network configuration",
  "attendance": 1,
  "attendance_kind": 1,
  "loose_service_name": "Suporte TI Basico",
  "shift_name": "Deslocamento Joinville"
}
```

### update_appointment
Fix an appointment already entered on a ticket (time range, date, description, attendance type, contract or loose service, displacement, guarantee or value). **Partial edit:** send only what changes; every omitted field stays as it is. To find the `appointment_id`, use `list_appointments` on the ticket. Do not use `create_appointment` to fix an entry — it creates another appointment. The answer shows the **before and after**.

**Description (tool schema):** "Corrigir um apontamento já lançado num ticket (horário, data, descrição, tipo de atendimento, contrato ou serviço avulso, deslocamento, garantia ou valor). Envie só o que muda; o resto fica como está. Para achar o appointment_id, use list_appointments do ticket. Não use create_appointment para corrigir: isso cria outro apontamento. Não envie campo em branco: para manter, omita. Ao trocar attendance_kind, informe o novo contrato ou serviço avulso. A resposta mostra o antes e o depois. ..." (followed by the refusals below).

**Parameters:**
- `ticket_number` (string, required): ticket of the appointment (digits only; `"#123"` is accepted).
- `appointment_id` (integer, required): ID of the appointment to fix (from `list_appointments`).
- Optional, same format as `create_appointment` (date `YYYY-MM-DD`, time `HH:MM`, no future date): `date`, `init_time`, `end_time`, `description`, `external_user_name`, `attendance`, `attendance_kind`, `contract_rider_id`, `loose_service_id`, `shift_id`, `shift_owner_ticket_number`, `guarantee`, `value`.
- `attendance` and `attendance_kind` are **not** required here (unlike `create_appointment` on valued desks): omit them to keep the current ones. Changing `attendance` removes the displacement; changing `attendance_kind` requires the new link (`loose_service_id`/`loose_service_name` for Loose, `contract_rider_id`/`contract_name` for Contract).
- Name resolution, like `create_appointment`: `contract_name`, `loose_service_name`, `shift_name`. They are resolved with the context of the **resulting** appointment: the `date` sent or, if omitted, the current one (the contract rider must be valid on that date); for `shift_name`, the `attendance_kind` and contract sent or, if omitted, the current ones.

**Checked before calling the API (no request is sent):**
- At least one field to change ("nada para alterar").
- `date`, `init_time`, `end_time`, `description`, `contract_name`, `loose_service_name`, `shift_name`, `value` and `guarantee` sent **blank** are refused: to keep a value, omit the field (the API also refuses blank date/time/description with 422).
- `guarantee` accepts `true`/`false` (also as the strings `"true"`/`"false"`); `value` must be a number (e.g. `250.5` or `"250.50"`).
- Conflicts between the fields sent: `shift_id`/`shift_name` with `shift_owner_ticket_number`; `value` with `guarantee: true`; contract (`contract_rider_id`/`contract_name`) with loose service (`loose_service_id`/`loose_service_name`); `end_time` earlier than `init_time` when both are sent; `external_user_name` over 255 characters or with `<`/`>`.
- Rules that depend on the current appointment (changing the type requires the new contract/loose service, displacement only on External, value only on Loose) are **not** repeated by the tool: the API checks them on the resulting appointment (current values + what was sent) and answers per field.

**Before and after:** API v2 has no GET for a single appointment, so the tool reads the ticket's appointment list (`GET /tickets/{n}/appointments`, pages of 200, up to 5 pages) to find the current state. If the list ends without the ID, nothing is sent and the answer points to `list_appointments`. If that read fails, or the ID is not among the first 1000 appointments (5 full pages), the edit still goes through (the API answers 404 if the ID does not exist) and the answer lists the fields sent, saying it could not compare.

**Returns:**
```
**✅ Apontamento #39 atualizado no ticket #123**

**O que mudou:**
• Horário: 09:00 - 10:00 → 09:00 - 10:30
• Valor: R$ 200,00 → R$ 250,50 (manual)

**Como ficou:**
**Data:** 2024-05-10
**Horário:** 09:00 - 10:30
**Descrição:** ...
**Atendente:** Fulano
**Valorização:** Remoto · Avulso · Serviço avulso X (#3) · valor R$ 250,50 (manual)
```
- "O que mudou" compares the appointment before and after, field by field (date, time range, description, external executor, attendance, service type, contract/rider, loose service, displacement, ride, guarantee, value). It also shows what the API changed on its own (e.g. the loose service removed when switching to Contract, the displacement removed when leaving External, the value recalculated). A field sent with the same value does not appear. The old and new descriptions are cut at 200 characters each in this section; the full description appears once, under "Como ficou".
- "Como ficou" also echoes what was resolved by name (`**Contrato:** Acme (#82657, aditivo 241597)`), like `create_appointment`.

**Refusals (403 `40301`, reason in the message; `Código`/`Mensagem` unchanged, the Portuguese sentence goes in `**Como resolver:**`):**

| API reason | What the tool says |
|---|---|
| `The appointment cannot be edited because the ticket is already billed` | billed ticket: the appointment can no longer be changed |
| `The appointment cannot be edited while the ticket SLA is paused` | resume the ticket SLA and try again |
| `You need the permission to edit closed tickets to edit appointments of a closed ticket` | closed ticket: requires the permission "Editar valores de tickets fechados" |
| `You can only edit your own appointments` | without "Editar apontamentos de todos", only your own appointments |
| `You are not authorized to access this page.` (generic, no reason given) | the API does not say why; common causes: someone else's appointment without "Editar apontamentos de todos", missing appointments permission, or no access to the ticket's desk |

Other errors: 403 `40304` → Tickets license message; 404 → appointment of another ticket or nonexistent (use `list_appointments`); 422 → the `create_appointment` detectors (contract without "Permitir apontar", rider out of validity, valorization required) and, keeping the `Mensagem:` line intact, a `**Como resolver:**` hint for an overlapping time range of the same attendant, for a revised ticket whose contract cycle was already billed, and for desks **without valorization** (only date, time, description and `external_user_name` can be changed there). Timeout or network error: the write is not retried and the answer says it may have been applied — check with `list_appointments` before repeating.

**Example (fix the time range):**
```json
{
  "ticket_number": "123",
  "appointment_id": 39,
  "init_time": "09:00",
  "end_time": "10:30"
}
```

### delete_appointment
Delete one appointment from a ticket by ID. Use it only when the user asks to delete/remove an appointment; to fix the time range, date or contract, use `update_appointment`. To find the `appointment_id`, call `list_appointments` on the ticket and confirm with the user which appointment to delete (date and time range). One appointment per call. **Cannot be undone.**

**Description (tool schema):** "Excluir um apontamento de um ticket pelo ID. Use só quando o usuário pedir para apagar/excluir; para corrigir horário, data ou contrato, use update_appointment. Para achar o appointment_id, chame list_appointments do ticket e confirme com o usuário qual apontamento apagar (data e horário). Exclui um por chamada. A API recusa em ticket faturado ou com SLA pausado, e não exclui o último apontamento de ticket fechado. Ticket fechado exige "Editar valores de tickets fechados"; apontamento de outra pessoa exige "Editar apontamentos de todos". Se não conseguir conferir o apontamento no ticket antes, nada é excluído: tente de novo. Não dá para desfazer. A resposta repete o que foi apagado (data, horário, duração, atendente)."

**Parameters:**
- `ticket_number` (string, required): ticket of the appointment (digits only; `"#123"` is accepted).
- `appointment_id` (integer, required): ID of the appointment to delete (from `list_appointments`).

**Checked before deleting:** like `update_appointment`, the tool reads the ticket's appointment list (`GET /tickets/{n}/appointments`, pages of 200, up to 5 pages). If the list ends without the ID, **nothing is deleted** (`Apontamento #X não encontrado no ticket #N. Nada foi excluído.`) and the `DELETE` is not sent. If that read fails (API error, e.g. 401/403/5xx, or a network/internal error), **nothing is deleted** and the `DELETE` is not sent: the answer says the appointment could not be checked on the ticket (`Não foi possível conferir o apontamento #X no ticket #N`, with `Código`/`Mensagem`) and suggests trying again or checking with `list_appointments`; a 404 on that read means the ticket does not exist (or no access). Only when the ID is beyond the first 1000 appointments (5 full pages) the delete still goes through and the API decides (404 if the ID does not exist); the answer then says it was not read before and has no summary.

**Returns (204):**
```
**✅ Apontamento #555 excluído do ticket #123**

**O que foi apagado:**
**Data:** 2026-12-16
**Horário:** 09:00 - 10:30 (duração 1:30)
**Atendente:** Fulano
**Valorização:** Remoto · Contrato · Contrato Contrato Horas (#77) · valor R$ 150,00
**Descrição:** ... (cut at 300 characters)

A duração do ticket foi recalculada. Não há como desfazer.
```

**Refusals (`Código`/`Mensagem` unchanged, the Portuguese sentence goes in `**Como resolver:**`):**

| API answer | What the tool says |
|---|---|
| 403 `The appointment cannot be deleted because the ticket is already billed` | billed ticket: the appointment can no longer be deleted |
| 403 `The appointment cannot be deleted while the ticket SLA is paused` | resume the SLA (`update_ticket stopped:false`) and try again |
| 403 `You need the permission to edit closed tickets to delete appointments of a closed ticket` | closed ticket: requires the permission "Editar valores de tickets fechados" |
| 403 `You can only delete your own appointments` | without "Editar apontamentos de todos", only your own appointments |
| 403 `40304` | Tickets license message |
| 422 `A closed ticket must have at least one appointment` | the last appointment of a closed ticket cannot be deleted: fix it with `update_appointment` or reopen the ticket |
| 404 ticket | the ticket does not exist (or no access) |
| 404 appointment | the appointment does not exist on the ticket (may already be deleted); nothing was deleted |

Timeout or network error: the delete is **not retried** and the answer says the result is uncertain — check with `list_appointments` before repeating.

**Example:**
```json
{
  "ticket_number": "123",
  "appointment_id": 555
}
```

### list_appointments
List appointments (work-hour records) of a specific ticket with optional filters. When available, each appointment card includes valorization details (attendance type, contract or loose service, contract rider, travel shift, value) and geolocation entries. The ID of each appointment (`Apontamento #ID`) is the `appointment_id` used by `update_appointment` to fix it and by `delete_appointment` to delete it.

**Header (v2.81.0):** `N de TOTAL` (`X-Total-Items`) or `N nesta página` — was `N encontrados`, the page size.

**Parameters:**
- `ticket_number` (string, required): Ticket number to list appointments from (digits only; `"#123"` is accepted). To find the number, use `list_tickets`.
- `user_id` (number, optional): Filter by the ID of the user who made the appointment
- `start_date` (string, optional): Return appointments from this date (`YYYY-MM-DD`)
- `end_date` (string, optional): Return appointments up to this date (`YYYY-MM-DD`)
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Appointments per page (default: 20, max: 200)

**Returns:**
Each appointment card shows date, time range, attendant, client (when available), and the full description (never truncated). When `external_user_name` is present it is shown as a separate line outside the valorization block (valid on any desk type). When the desk has valorization enabled, the card also includes:
- Attendance type: External (Externo), Remote (Remoto), or Internal (Interno)
- Service type: Loose (Avulso) with loose service name, or Contract with contract name
- Contract rider (`valorization.contract_rider`) when the API sends it: `📑 Aditivo: nº 1 · versão 0 · Horas (id 241597)` — rider number, version (`release`) and modality (translated; `Shared` shows `Compartilhado` for appointments on a group member). It tells which billing cycle the appointment belongs to. Hidden when `contract_rider` is `null`/absent
- Travel shift name and value (`shift`) when applicable — or "Deslocamento de: #N — Title" when `shift_owner_ticket` is set (carona)
- Guarantee and manual-value flags (shown only when `true`)
- Monetary value formatted as `R$ X,XX`

When `valorization` is `null` (desks configured without valorization), none of the above fields are shown.

In `compact` (explicit or automatic) the valorization is kept as one line: `valorizacao: atend=<attendance> · tipo=<kind>[:<name>] · valor=<decimal>[ · desloc=<name> <decimal>][ · flags=garantia;manual;deslocamento#N][ · aditivo=#N.vR]`.

Geolocation lines (`📍 Localização: lat, lon`) are rendered when the API returns `locations` for the appointment.

**Example:**
```json
{
  "ticket_number": "123",
  "start_date": "2025-01-01",
  "end_date": "2025-01-31",
  "limit": 50
}
```

### list_appointments_global
List all appointments across all tickets for a date range with optional filters by technician, desk, client and contract. Requires permission to access the global appointments endpoint. Use `list_appointments_report` for an aggregated summary by technician (N2 support report).

> **Permission note:** Requires access to the `GET /appointments` endpoint. Users without the "Visualizar relatórios dos técnicos" (view_users_manage) permission may have their `user_ids` filter silently ignored by the API, receiving only their own appointments. When `user_ids` or `user_names` is provided and the API returns data, the tool emits an advisory note about this behavior. Non-admin users may receive `403` if the route itself is blocked at the permission level.

**New in v2.70.0 — impossible dates and inverted periods answered before the API call:** a `start_date`/`end_date` that does not exist in the calendar (`2026-13-01`, `2026-02-30`, `31/02/2026`, `2026-02-30T00:00:00`) now answers with `**Problema:** start_date deve ser uma data real (YYYY-MM-DD)`, and an `end_date` earlier than `start_date` (both as `YYYY-MM-DD`) with `**Problema:** end_date deve ser igual ou posterior a start_date`, each with a `**Como resolver:**` line and without calling the API (before: the value went to the API and came back as a 422 in English under `Código`/`Mensagem`). Nothing the API accepts is rejected: `YYYY-MM-DD` is the recommended format, but `2026-11-1`, `01/11/2026` (read as day/month) and ISO datetimes such as `2026-11-01T00:00:00` are still sent as given, and so is any format the tool does not recognize (the API then answers, possibly with its own 422). A missing date keeps `**❌ Parâmetro obrigatório ausente**`. See [Formato de erros](#formato-de-erros).

**New in v2.70.1 — small `limit` values fetched in pages of 20:** for `limit` below 20 the tool now asks the API for pages of 20 and returns only the slice you requested: same order, same total and same `offset`/`limit` pagination as before, with one API call (two when the slice crosses an API page boundary). `limit` of 20 or more is sent to the API unchanged.

**Parameters:**
- `start_date` (string, required): Start date of the period, `YYYY-MM-DD` recommended. Must be a real calendar date (`2026-13-01` and `2026-02-30` are rejected before the API is called); other formats the API accepts (`01/11/2026`, ISO datetime) are passed through
- `end_date` (string, required): End date of the period. Same rule as `start_date`; with both in `YYYY-MM-DD`, it must not be earlier than `start_date`
- `user_ids` (string, optional): Comma-separated technician IDs (max 15). Use `user_names` for name-based resolution.
- `user_names` (string, optional): Comma-separated technician names for automatic resolution (alternative to `user_ids`). Ambiguity returns a disambiguation list.
- `desk_ids` (string, optional): Comma-separated desk IDs (max 15). Use `desk_names` for name-based resolution.
- `desk_names` (string, optional): Comma-separated desk names for automatic resolution (alternative to `desk_ids`).
- `client_ids` (string, optional): Comma-separated client IDs (max 15). Use `client_names` for name-based resolution. **Note (A2):** when this filter is active, appointments without a contract are excluded from results. **Note (A1 — Shared contracts):** in Shared contract mode, the `contract.id` returned may differ from the id you filtered on — the API expands the group to its member, which is expected behavior; do NOT filter client-side by `contract.id` equality.
- `client_names` (string, optional): Comma-separated client names for automatic resolution (alternative to `client_ids`). Max 15 resolved clients — more than that is rejected with an explicit error (never silently truncated, same rule as `client_ids`). `client_ids` takes precedence when both are provided.
- `contract_ids` (string, optional): Comma-separated contract IDs (max 15). Also accepts a contract **group** ID (see `get_contract_group`) — the API only treats the ID as a group when **no contract** shares that same number; on collision, the API filters by the contract, so to filter by a group use `contract_group_ids`. **Note (A2):** appointments without a contract are excluded when this filter is active. **Note (A1):** in Shared contracts, `contract.id` on returned items may differ from the filtered id (API expands group→member) — this is NOT an error; do NOT re-filter results client-side by `contract.id`.
- `contract_group_ids` (string, optional): Comma-separated contract **group** IDs (max 15, see `get_contract_group`). The API expands each group (only Shared groups have members) into its member contracts; a group that does not exist or belongs to another organization yields nothing. Combined with `contract_ids`, the result is the **union** of both filters. Validated locally: positive integers only, no duplicates, max 15 (rejected, not truncated). Same notes A2 (appointments without a contract are excluded) and A1 (`contract.id` is the member's, not the group's) apply.
- `include_valorization` (boolean, optional): Include valorization data (attendance type, value). Default: `false`.
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

**Returns:**
Paginated list of appointments. Each item shows: appointment ID, date, time range, technician name, client, contract name (or "sem contrato" when none), desk, ticket number and title, full description (never truncated, in both `rich` and `compact` — the API has no single-appointment endpoint, so a cut description could not be recovered). When present, `external_user_name` is shown as a separate line. Valorization summary appears when `include_valorization=true`: attendance type, monetary value, `🛡️ Garantia` (when `guarantee=true`), `✋ Valor manual` (when `manual_value=true`), the contract rider (`📋 <contract> (aditivo nº 1 v0)` in `rich`; `#1.v0` suffix on the `contrato` cell in `compact`, no new column) and `shift_owner_ticket` when set. The `✋ Valor manual` flag indicates the value was entered manually by the user (bypassing the contract rate), as opposed to being calculated from the contract tariff — critical signal for billing analysis. When `contract_ids` or `contract_group_ids` is active, a footer warns that appointments without a contract are not shown.

**Example:**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31",
  "client_names": "Acme Corp",
  "contract_ids": "55082",
  "limit": 50
}
```

### list_appointments_report
Generate an aggregated N2 support report: count and total hours per technician for a date range, with optional desk sub-breakdown and grand totals. Supports filtering by client and contract. Ideal for recurring N2 support metrics (how many times and how many hours each N2 technician assisted others in a period).

**New in v2.81.0 — partial report instead of a timeout:** the tool pages through the whole period (200 items per page). Once ~20 s have elapsed it stops asking for more pages and returns what it read, with a warning on top: `⚠️ **Relatório parcial:** … Lidos X de N apontamentos. Datas lidas: A a B. Os totais abaixo são só dos apontamentos lidos, não do período inteiro. Para o relatório completo, reduza o intervalo ou filtre técnicos (user_ids/user_names).` (`compact`: `[parcial: X de N apt lidos (datas A..B) — totais só do lido; …]`). A timeout on page 2+ also returns the partial; a timeout on page 1 answers with an actionable error (`**Mensagem:** Timeout na requisição (15s)` + reduce the range or filter technicians). Below the budget the output is unchanged.

> **Permission note:** Same as `list_appointments_global`. Non-admin users without route-level permission receive a `403` error.

**New in v2.70.0 — impossible dates and inverted periods answered before the API call:** a `start_date`/`end_date` that does not exist in the calendar (`2026-13-01`, `2026-02-30`, `31/02/2026`, `2026-02-30T00:00:00`) now answers with `**Problema:** start_date deve ser uma data real (YYYY-MM-DD)`, and an `end_date` earlier than `start_date` (both as `YYYY-MM-DD`) with `**Problema:** end_date deve ser igual ou posterior a start_date`, each with a `**Como resolver:**` line and without calling the API (before: the value went to the API and came back as a 422 in English under `Código`/`Mensagem`). Nothing the API accepts is rejected: `YYYY-MM-DD` is the recommended format, but `2026-11-1`, `01/11/2026` (read as day/month) and ISO datetimes such as `2026-11-01T00:00:00` are still sent as given, and so is any format the tool does not recognize (the API then answers, possibly with its own 422). A missing date keeps `**❌ Parâmetro obrigatório ausente**`. See [Formato de erros](#formato-de-erros).

**Parameters:**
- `start_date` (string, required): Start date of the period, `YYYY-MM-DD` recommended. Must be a real calendar date (`2026-13-01` and `2026-02-30` are rejected before the API is called); other formats the API accepts (`01/11/2026`, ISO datetime) are passed through
- `end_date` (string, required): End date of the period. Same rule as `start_date`; with both in `YYYY-MM-DD`, it must not be earlier than `start_date`
- `user_ids` (string, optional): Comma-separated N2 technician IDs (max 15). Use `user_names` for name-based resolution.
- `user_names` (string, optional): Comma-separated N2 technician names for automatic resolution.
- `desk_ids` (string, optional): Comma-separated desk IDs (max 15) to enable desk sub-breakdown in the report. Use `desk_names` for name-based resolution.
- `desk_names` (string, optional): Comma-separated desk names for automatic resolution (enables desk sub-breakdown).
- `client_ids` (string, optional): Comma-separated client IDs (max 15). Use `client_names` for name-based resolution. See caveats A1/A2 in `list_appointments_global`.
- `client_names` (string, optional): Comma-separated client names for automatic resolution (alternative to `client_ids`). Max 15 resolved clients — more than that is rejected with an explicit error (never silently truncated).
- `contract_ids` (string, optional): Comma-separated contract IDs (max 15). Also accepts a contract group ID — see the note in `list_appointments_global` about the ID collision caveat (group vs. contract): on collision, use `contract_group_ids`. Appointments without a contract are excluded when active. See caveat A1 in `list_appointments_global`.
- `contract_group_ids` (string, optional): Comma-separated contract group IDs (max 15), expanded by the API into the member contracts; union with `contract_ids`. Same validation and caveats as in `list_appointments_global`.
- `include_valorization` (boolean, optional): Include total value per technician (and per desk when breakdown enabled). Default: `false`.

**Returns:**
Markdown report with:
- Global totals: total appointments count, total hours, total value with manual sub-total in parentheses when applicable (e.g. `**Valor total:** R$ 1.200,00 (R$ 400,00 em valor manual)`)
- Per-technician section (sorted by appointment count desc): appointment count, total hours, total value — with `(R$ X manual)` suffix when any manual-value appointment exists for that technician
- Desk sub-breakdown per technician (shown only when `desk_ids`/`desk_names` provided): count + hours + value per desk, with manual suffix when applicable
- Warning footer when `contract_ids` or `contract_group_ids` is active: appointments without a contract are excluded from the aggregation (same notice as `list_appointments_global` — relevant for billing audits, since totals may be under-reported)
- Footer with real-time data notice

The `manual_value` breakdown (when `include_valorization=true`) makes it immediately clear how much of the billed total came from manually-entered values vs. contract-calculated rates — important for billing audits.

The report paginates through all available data automatically (no `offset`/`limit` needed — all pages are fetched internally before aggregating).

**Example:**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31",
  "user_names": "Fernando N2, Peterson N2",
  "desk_names": "Suporte - Dúvidas"
}
```

### list_pre_appointments
List open (in-progress) time records for a specific ticket. A pre-appointment represents a running stopwatch: `init_time` is filled in and `end_time` is `null` (meaning the timer is still running). Once stopped, it becomes a consolidated appointment (see `list_appointments` for closed records).

> **Permission note:** Requires the "Criar e editar apontamentos" (create and edit appointments) permission and a Tickets license. If your API key returns a `403`, check these permissions or use an admin key.

**Parameters:**
- `ticket_number` (string, required): Ticket number to list pre-appointments from (accepts `#123` since v2.72.0; anything other than the number fails locally)
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Pre-appointments per page (default: 20, max: 200)

**Returns:**
Markdown table with 5 columns: ID, Data (date), Inicio (start time), Fim (end time), Usuario (user name). When `end_time` is `null` (or an empty string), the cell shows **"em andamento"** — this is the normal state of an open pre-appointment, not missing data. Null fields in `date`, `init_time`, or `user.name` are shown as `—`. Cell values are escaped (`|` and line breaks) so API data cannot break the table layout. Footer includes pagination info with total count from the `X-Total-Items` response header.

When no pre-appointments exist for the ticket, a friendly message is returned (not an error).

**Example:**
```json
{
  "ticket_number": "258"
}
```

**Typical output:**
```
**Pre-apontamentos do Ticket #258 (1 de 1)**

| ID | Data | Inicio | Fim | Usuario |
|---|---|---|---|---|
| 3 | 2026-07-07 | 14:35 | em andamento | Velda Windler |
```

### control_pre_appointment
Start (`play`) or pause (`stop`) the ticket's time-tracking stopwatch — the "Play apontamento" button of the ticket. It applies **only to the authenticated user** (owner of the API key / OAuth login): it cannot start another technician's stopwatch. To see the accumulated time use `list_pre_appointments`; to post the final appointment use `create_appointment`.

**Parameters:**
- `ticket_number` (string, required): Ticket number (accepts `#123`)
- `action` (string, required): `play` (start) or `stop` (pause)

**Errors:** `play` with a stopwatch already open on the ticket → `422` ("There is already an opened pre appointment…"), the tool says to use `stop`; `stop` without an open stopwatch → `404` ("Not found an opened pre appointment…", shown in the `Mensagem:` line), the tool says to use `play`; unknown ticket → `404`. The ticket must be open, out of the Pending stage, with the SLA running, in a desk that allows appointments; otherwise the API answers `422` ("Cannot add pre_appointments in closed tickets" / "with pending stage" / "with ticket SLA stopped" / "in tickets without appointments" — the last one means the **desk** does not allow appointments) and the tool explains what to do (reopen, change the stage, resume the SLA with `update_ticket stopped: false`). Any other `action` is rejected locally.

**Example:**
```json
{ "ticket_number": "258", "action": "play" }
```

**Returns:** pre-appointment ID, date, start time, end time (`em andamento` while running), duration (after `stop`) and user.

## Chats

### get_chat
Exibir detalhes de um chat específico pelo id. Retorna card com status, cliente, contato/solicitante, departamento, origem, avaliação e datas.

**New in v2.81.0:** `**Entrou na fila em:**` (`department.selected_at`, when the chat entered the department queue), in `rich` and `compact`, omitted when the API does not return it.

**Parameters:**
- `id` (number, required): Numeric ID of the chat (also accepts numeric string — the handler calls parseInt)

**Returns:**
Card with all relevant chat fields including:
- Status (archived, canceled, online)
- `Pendente p/ atendente:` — `Sim` when there is a pending client message for the attendant, `Não (aguardando cliente)` when the attendant already answered/read **or** the client never answered (the API's `waiting_answer` flag is `null` in that case — semantically equivalent to `false`)
- Client name
- Contact/requestor: `Solicitante: <name> (ID <id>)` when the chat has a registered requestor, or `Contato: <name> (sem solicitante vinculado)` when it's a free-text contact with no requestor record. Shows the requestor's email when available.
- Department and responsible attendant
- Origin channel (the API returns `origin` as an object `{ integration_id, _type, fields }`; the card displays `_type`, e.g. `whatsapp`, `site_widget`, `chat`) and room
- Linked ticket (number + title, e.g. `#127 — Erro no login`); title is normalized to a single line and truncated at 150 chars; shows `Sem ticket vinculado` when no ticket is linked
- Assessment rating (1–5) if available
- `Última msg do cliente em:` — timestamp of the last client message (this field is a date, not message text)
- Timestamps (created, updated, assumed) in Brazil (São Paulo) time — `rich` as `dd/mm/yyyy, hh:mm:ss`, `compact` as short ISO with `-03:00` offset (UTC `Z` until v2.63)

**Example:**
```json
{
  "id": 42
}
```

### list_inbox_chats
Listar chats na caixa de entrada (chats não assumidos) em modo atendente, com filtros opcionais de departamento, cliente, origem, data e paginação. Chats em triagem (bot/departamento, sem responsável) não aparecem aqui — use `list_in_attendance_chats` com `status=triage`.

**New in v2.81.0 (the 4 chat listings — inbox, mine, in attendance, archived):** the header says `N de TOTAL` (`X-Total-Items`) or `N nesta página` (was `N encontrados`, the page size); each item gets `Entrou na fila em:` (`department.selected_at`) when present; the description tells the agent to use `created_at_*` for "chats in the period" (opened in the period), to say which date criterion it used, and to count from the total without paging.

**Parameters:**
- `offset` (number, optional): Page number (default: 1, minimum: 1)
- `limit` (number, optional): Chats per page (default: 20, max: 200)
- `department_id` (number, optional): Filter by department ID. To discover the ID from a name, use `list_departments` (e.g. `list_departments name:"financeiro"`)
- `client_id` (number, optional): Filter by client ID
- `requestor_id` (number, optional): Filter by requestor ID — must be greater than 0
- `number` (number, optional): Filter by WhatsApp contact number — **requires WhatsApp license**
- `origins` (string, optional): Comma-separated origin channels: `chat`, `site_widget`, `campaign`, `whatsapp`, `whatsapp_web`, `gupshup`, `whatsapp_cloud`
- `started_by` (string, optional, enum `Client`/`Attendant`/`Campaign`/`API`): Chat initiator type — the API is case-sensitive and returns 422 for other casing
- `created_at_start` (string, optional): Filter chats created on or after this datetime. Pure date (`YYYY-MM-DD`) = start of day in Brazil time (normalized to `T00:00:00-03:00`); with time, use an explicit offset (e.g. `-03:00`) or `Z`
- `created_at_end` (string, optional): Filter chats created on or before this datetime. Pure date (`YYYY-MM-DD`) = end of day in Brazil time (normalized to `T23:59:59-03:00`). Must be >= `created_at_start`

**Returns:**
Paginated list of chats. Each item includes origin (displayed as `_type`, e.g. `chat`, `whatsapp`), online status, `Pendente p/ atendente:` (`Sim`/`Não (aguardando cliente)` — `Não` also covers chats the client never answered), client, contact/requestor (`Solicitante: <name> (ID <id>)` or `Contato: <name> (sem solicitante vinculado)`), department, `Última msg do cliente em:` (timestamp, Brazil time in `rich`), creation date, and — when the chat has a linked ticket — `Ticket: #<number> — <title>` (title normalized to a single line and truncated at 150 chars; the whole line is omitted when no ticket is linked). `Assumido em:` is omitted for inbox chats because they are not yet assumed. Shows `Total:` when the API returns the total item count; long pages are cut at the end of an item (~40k chars) with an exact continuation `offset`/`limit`.

**Example:**
```json
{
  "origins": "whatsapp",
  "created_at_start": "2026-06-01",
  "created_at_end": "2026-06-30",
  "limit": 10
}
```

### list_my_chats
Listar chats assumidos pelo usuário autenticado (dono da API key) com filtros opcionais e paginação.

**Parameters:**
- `offset` (number, optional): Page number (default: 1, minimum: 1)
- `limit` (number, optional): Chats per page (default: 20, max: 200)
- `department_id` (number, optional): Filter by department ID. To discover the ID from a name, use `list_departments` (e.g. `list_departments name:"financeiro"`)
- `client_id` (number, optional): Filter by client ID
- `requestor_id` (number, optional): Filter by requestor ID — must be greater than 0
- `number` (number, optional): Filter by WhatsApp contact number — **requires WhatsApp license**
- `origins` (string, optional): Comma-separated origin channels (see list_inbox_chats)
- `started_by` (string, optional, enum `Client`/`Attendant`/`Campaign`/`API`): Chat initiator type (see list_inbox_chats)
- `created_at_start` (string, optional): Filter chats created on or after this datetime. Pure date (`YYYY-MM-DD`) = start of day in Brazil time (normalized to `T00:00:00-03:00`); with time, use an explicit offset or `Z`
- `created_at_end` (string, optional): Filter chats created on or before this datetime. Pure date (`YYYY-MM-DD`) = end of day in Brazil time (normalized to `T23:59:59-03:00`). Must be >= `created_at_start`

**Returns:**
Paginated list of chats assumed by the authenticated user. Each item includes origin (displayed as `_type`, e.g. `whatsapp`, `chat`), online status, `Pendente p/ atendente:` (see list_inbox_chats), client, contact/requestor (`Solicitante:`/`Contato:`, see list_inbox_chats), department, `Última msg do cliente em:` timestamp, creation date, `Assumido em:` timestamp (Brazil time in `rich`), and — when the chat has a linked ticket — `Ticket: #<number> — <title>` (title normalized to a single line and truncated at 150 chars; the whole line is omitted when no ticket is linked). Shows `Total:` when the API returns the total item count.

**Example:**
```json
{
  "department_id": 3,
  "created_at_start": "2026-06-01",
  "limit": 20
}
```

### list_in_attendance_chats
Listar todos os chats **abertos** da organização: inclui os não assumidos da caixa de entrada e os em triagem (bot/departamento, sem responsável), além dos já assumidos. Use `user_id` para ver só os chats de um atendente específico.

**Parameters:**
- `offset` (number, optional): Page number (default: 1, minimum: 1)
- `limit` (number, optional): Chats per page (default: 20, max: 200)
- `department_id` (number, optional): Filter by department ID. To discover the ID from a name, use `list_departments` (e.g. `list_departments name:"financeiro"`)
- `client_id` (number, optional): Filter by client ID
- `requestor_id` (number, optional): Filter by requestor ID — must be greater than 0
- `number` (number, optional): Filter by WhatsApp contact number — **requires WhatsApp license**
- `origins` (string, optional): Comma-separated origin channels (see list_inbox_chats)
- `started_by` (string, optional, enum `Client`/`Attendant`/`Campaign`/`API`): Chat initiator type (see list_inbox_chats)
- `user_id` (number, optional): Filter by responsible attendant ID
- `status` (string, optional, enum `waiting_client`/`waiting_attendance`/`triage`): Attendance status. `waiting_client` = there's a pending client message for the attendant. `waiting_attendance` = the attendant already answered/read and is waiting on the client — does **NOT** include chats the client never answered (omit `status` to see those too). `triage` = no responsible yet, in bot/department queue.
- `created_at_start` (string, optional): Filter chats created on or after this datetime. Pure date (`YYYY-MM-DD`) = start of day in Brazil time (normalized to `T00:00:00-03:00`); with time, use an explicit offset or `Z`
- `created_at_end` (string, optional): Filter chats created on or before this datetime. Pure date (`YYYY-MM-DD`) = end of day in Brazil time (normalized to `T23:59:59-03:00`). Must be >= `created_at_start`

**Returns:**
Paginated list of all open chats in the organization. Each item includes origin (displayed as `_type`, e.g. `whatsapp`, `site_widget`), `Atendente: <name> (ID <id>)` or `Atendente: — (não assumido)` when unassigned, `Pendente p/ atendente:` (see list_inbox_chats), client, contact/requestor (`Solicitante:`/`Contato:`, see list_inbox_chats), department, `Última msg do cliente em:` timestamp, creation date, `Assumido em:` timestamp (Brazil time in `rich`), and — when the chat has a linked ticket — `Ticket: #<number> — <title>` (title normalized to a single line and truncated at 150 chars; the whole line is omitted when no ticket is linked). Shows `Total:` when the API returns the total item count.

**Example:**
```json
{
  "user_id": 7,
  "status": "triage",
  "created_at_start": "2026-06-15"
}
```

### list_archived_chats
Listar chats arquivados (finalizados ou cancelados) com filtros opcionais de data de criação e finalização. Exibe avaliação do atendimento e status de cancelamento.

**Chats without attendance (v2.87.0):** an archived chat that nobody assumed (`assumed_at` null) shows `Assumido em: não assumido`, and the header gains `Nesta página: X de Y sem atendimento (não assumidos)`. For "who was left without attendance yesterday?": filter by `finished_at_start`/`finished_at_end` and read the not-assumed items. The count is per page: when `Total` is larger than the limit, page through and add up. (`get_chat`, `list_inbox_chats` and `list_in_attendance_chats` keep omitting the line when `assumed_at` is null.)

**Order of the page (#104938):** always newest first. With a date filter the page is ordered by the **same date as the filter** (`finished_at_*` → `order_by=finished_at`; only `created_at_*` → `order_by=created_at`; both → `finished_at`), which also makes old periods answer fast (March 2025 on the test base: timeout at 50s before, 0.4s after). Without a date filter nothing is sent and the API orders by update time. The header ends with `Ordem: finalização|criação|atualização (mais recente primeiro)`, so the agent knows which date orders the pages. `order_by` forces another order; the total and the set of chats do not change, only the order across pages.

**Period criterion (v2.81.0):** `created_at_*` counts chats **opened** in the period; `finished_at_*` counts chats **finished** in the period — the totals differ (e.g. cancelled chats in 2026 on staging: 5,644 by creation × 6,516 by finishing). The description asks the agent to say which one it used and to cite the header total (`20 de 5644`) instead of paging.

**Parameters:**
- `offset` (number, optional): Page number (default: 1, minimum: 1)
- `limit` (number, optional): Chats per page (default: 20, max: 200)
- `department_id` (number, optional): Filter by department ID. To discover the ID from a name, use `list_departments` (e.g. `list_departments name:"financeiro"`)
- `client_id` (number, optional): Filter by client ID
- `requestor_id` (number, optional): Filter by requestor ID — must be greater than 0
- `number` (number, optional): Filter by WhatsApp contact number — **requires WhatsApp license**
- `origins` (string, optional): Comma-separated origin channels (see list_inbox_chats)
- `started_by` (string, optional, enum `Client`/`Attendant`/`Campaign`/`API`): Chat initiator type (see list_inbox_chats)
- `canceled` (boolean, optional): `true` = only canceled chats, `false` = only normally finished, omitted = all archived chats
- `created_at_start` (string, optional): Filter chats created on or after this datetime. Pure date (`YYYY-MM-DD`) = start of day in Brazil time (normalized to `T00:00:00-03:00`); with time, use an explicit offset or `Z`
- `created_at_end` (string, optional): Filter chats created on or before this datetime. Pure date (`YYYY-MM-DD`) = end of day in Brazil time (normalized to `T23:59:59-03:00`). Must be >= `created_at_start`
- `finished_at_start` (string, optional): Filter chats finished on or after this datetime. Same pure-date normalization as `created_at_start`. Only applicable to archived chats
- `finished_at_end` (string, optional): Filter chats finished on or before this datetime. Same pure-date normalization as `created_at_end`. Must be >= `finished_at_start`. Only applicable to archived chats
- `order_by` (string, optional, enum `updated_at`/`finished_at`/`created_at`): order field, always descending. Omit it to let the MCP use the date filter field (see "Order of the page"); a value outside the enum is rejected locally (validation error listing the 3 accepted values) before calling the API

**Returns:**
Paginated list of archived chats. Each item includes origin (displayed as `_type`, e.g. `whatsapp`, `chat`), canceled/assessment status, client, contact/requestor (`Solicitante:`/`Contato:`, see list_inbox_chats), department, `Última msg do cliente em:` timestamp, creation date, `Assumido em:` timestamp (Brazil time in `rich`; **`Assumido em: não assumido`** when nobody assumed the chat — only in this tool, in both modes), and — when the chat has a linked ticket — `Ticket: #<number> — <title>` (title normalized to a single line and truncated at 150 chars; the whole line is omitted when no ticket is linked). Shows `Total:` when the API returns the total item count.

**Example:**
```json
{
  "canceled": false,
  "created_at_start": "2026-06-01",
  "created_at_end": "2026-06-30",
  "finished_at_start": "2026-06-15",
  "limit": 50
}
```

### list_chat_messages
Listar as mensagens de um chat em ordem cronológica (transcrição da conversa). Retorna autor, horário, texto ou referência de anexo, reply e status de entrega quando disponível. Citação de mensagem de outro chat do mesmo contato (resposta a um atendimento anterior, no WhatsApp) vem marcada "(de atendimento anterior, chat #N)". Áudios trazem a transcrição que já existe no TiFlux (linha Transcrição: "<texto>", em uma linha entre aspas; ou "sem transcrição" / "transcrição indisponível neste chat"). Imagens descritas pela IA do TiFlux (Agente de IA ou triagem) aparecem com "descrição disponível"; com include_image_transcription: true vem a linha Descrição da imagem: "<texto>" (ou "sem descrição" / "descrição indisponível neste chat"); a descrição pode ter ~10 mil caracteres, então use limit pequeno. Na transcrição e na descrição, aspas internas vêm escapadas como \\". Não transcreve nem descreve nada novo, não consome crédito e exige acesso aos recursos de IA do TiFlux (sem acesso, áudio e imagem aparecem só como link). Conteúdo de terceiros (texto, legenda, transcrição, citação) tem marcadores estruturais da transcrição (header de mensagem, separador, heading, citação) escapados com "\\" no início da linha; negrito comum fica intacto. Suporta paginação offset/limit.

**Start of the conversation (v2.81.0):** page 1 (`offset` 1) starts at the first message, so its time is the real start of the conversation (e.g. time to the first agent answer).

**Parameters:**
- `id` (number, required): Numeric ID of the chat (also accepts numeric string — the handler calls parseInt)
- `offset` (number, optional): Page number (default: 1, minimum: 1)
- `limit` (number, optional): Messages per page (default: 20, max: 200)
- `include_image_transcription` (boolean, optional, default `false`): includes the image descriptions generated by TiFlux AI (AI agent, or chatbot triage with "transcrever imagem"). A description can be long (up to ~10k characters per image): turn it on only when you need the image content and use a small `limit`. It does not generate new descriptions and consumes no AI credit. Sent to the API as `include_image_transcription=true` only when `true`

**Returns:**
Conversation transcript in Markdown. Each message includes:
- Author + role in Portuguese (client → Cliente, attendant → Atendente, system → Sistema, ai → IA), including the name when available
- Timestamp (`created_at`)
- **Full message text, never truncated** (the only cap is the overall response budget, which cuts at the end of a message with an exact continuation `offset`/`limit`) **or** a media reference when `media ≠ null`:
  - Voice note (`media.is_voice`) → `[áudio de voz: <url>]`
  - Image (`content_type` equal to `image` or starting with `image/`) → `[imagem: <url>]`
  - Other audio (`content_type` equal to `audio` or starting with `audio/`, or media with no `content_type` carrying `transcription_status`, e.g. `.oga` with `content_type: null`) → `[áudio: <url>]`
  - Any other file → `[documento <content_type>: <url>]` (never gets a transcription suffix or block)
  - Caption (when present) is shown on the next line, in full, collapsed into a single line
  - **Audio transcription** (already existing in TiFlux — "Ler com IA", AI agent, chatbot triage or AI features that read the chat). Read from `media.transcription` / `media.transcription_status`:
    - `available` → a line `Transcrição: "<full text>"` after the label (and after the caption, when present): whitespace and line breaks collapsed into a single line, wrapped in double quotes (inner `"` escaped as `\"`), never truncated
    - `not_transcribed` (or `available` with empty text) → suffix ` · sem transcrição` on the label
    - `unsupported` (chat origin does not allow it) → suffix ` · transcrição indisponível neste chat`
    - Fields absent → label only, as before. The API omits them when the API key user has no access to TiFlux AI features (or has not accepted the AI terms of use); unknown statuses are ignored the same way
    - The MCP does **not** transcribe new audio and consumes no AI credit: an untranscribed audio can be transcribed in TiFlux ("Ler com IA")
  - **Image description** (generated by TiFlux AI: AI agent or chatbot triage). Same `media.transcription_status` field; the text (`media.transcription`) only comes with `include_image_transcription: true`:
    - `available` + text (param on) → a line `Descrição da imagem: "<full text>"` after the label (and after the caption): single line, double quotes (inner `"` escaped as `\"`), never truncated
    - `available` without the text and the param off → suffix ` · descrição disponível (use include_image_transcription: true)` (decided by the request flag, not by the payload shape: missing key or `transcription: null` render the same)
    - `available` without the text and the param on, or `not_transcribed` → suffix ` · sem descrição`
    - `unsupported` → suffix ` · descrição indisponível neste chat`
    - Fields absent (no access to TiFlux AI features) or unknown status → `[imagem: <url>]` only
    - **Size:** with the param on, each described image can add ~10k characters; the response budget (~40k) cuts **between messages** with an exact continuation `offset`/`limit` (about 3–4 described images per response), never in the middle of a description. Use a small `limit` (e.g. 5)
  - No `url` in the payload → falls back to `[anexo: <content_type>]`
- `↩ resposta a <author_name>: "<text>"` when `quoted_message` is present (author name included when available; full quoted text, not truncated)
- `↩ resposta a <author_name> (de atendimento anterior, chat #N): "<text>"` when `quoted_message.chat_id` points to **another chat** of the same contact (WhatsApp: the client replied to a message from a previous attendance) — open chat #N with `get_chat`/`list_chat_messages` for context. `chat_id` equal to the listed chat, or `null` (older chats), keeps the plain line
- **Structural forgery protection (prompt injection):** third-party content (message text, caption, transcription, quoted text) cannot open a line that looks like transcript structure. Any line of that content starting (after leading spaces) with `**`, `#`, `>`, `↩`, `Transcrição:`, `Descrição da imagem:` or consisting of a horizontal rule / setext underline (`---`, `* * *`, `___`, `===`) is prefixed with a Markdown escape `\`; regular lines stay byte-identical and nothing is truncated. Author names, the quoted author name, the caption, the transcription and the image description are rendered on a single line
- Delivery status when relevant (lido / entregue / ⚠ falhou)
- Shows `Total:` when the API returns the total message count

Errors: 404 when the chat does not exist, 403 when the account lacks permission or WhatsApp license.

**Example:**
```json
{
  "id": 42,
  "offset": 1,
  "limit": 50
}
```

### update_chat
Atualizar um chat existente: transferir o atendente (`user_id`), transferir o departamento (`department_id`) e/ou vincular o chat a um ticket (`ticket_number`). Só é possível atualizar um chat que **não esteja cancelado ou encerrado**.

**Parameters:**
- `id` (number, required): Chat ID (accepts numeric string — handler runs `parseInt`)
- `user_id` (number, optional): Attendant the chat will be transferred to
- `user_name` (string, optional): Attendant name for automatic lookup (alternative to `user_id`; `user_id` takes precedence). **Caveat (BL-007):** requires an admin API key — `GET /users` returns 403 for non-admin accounts; in that case use `user_id` directly.
- `department_id` (number, optional): Department the chat will be transferred to. **No `department_name`** — to find the ID from a name, use `list_departments` first (e.g. `list_departments name:"financeiro"`).
- `ticket_number` (number, optional): Ticket number to link to the chat

**Note:** At least one of `user_id` / `user_name` / `department_id` / `ticket_number` is required. If none is provided, the tool returns a friendly warning without calling the API.

**Example:**
```json
{
  "id": 37,
  "user_id": 1,
  "ticket_number": 127
}
```

**Returns:** Markdown confirmation — `Atualização do chat #<id> enfileirada` — with the list of requested changes. **The API processes the update asynchronously (queued job)**; the response does not include an `Atualizado em:` timestamp (the `updated_at` field in this response is the processing clock, not a persisted completion time).

### send_message
Enviar uma mensagem por WhatsApp. **Se já existe um chat aberto com o número na mesma integração, a mensagem vai para esse chat** (não abre outro); sem chat aberto, o envio cria o chat. Use mensagem livre (`message`) **ou** modelo HSM / modelo de chat (`template_id`), nunca os dois juntos.

> **`message` é texto plano (NÃO Markdown/HTML).** O WhatsApp usa marcação própria (asterisco para negrito, underscore para itálico); HTML apareceria literal. Por isso, diferentemente de `description`/`answer` de ticket, o conteúdo **não é convertido** para HTML.

**Parameters:**
- `number` (number, required): Destination phone number. Validated as Brazilian by default; for another country also pass `country_code`.
- `integration_id` (number, required): WhatsApp integration ID. Accepted types: `gupshup`, `whatsapp_cloud`. Discover it with `list_integrations`.
- `message` (string, optional): Free-text message (plain text). Use `message` OR `template_id`.
- `template_id` (number, optional): HSM / chat template ID. Use `parameters`/`header_parameters` for variables.
- `country_code` (string, optional): ISO 3166-1 alpha-2 country code (e.g. `US`). Default `BR`.
- `name` (string, optional): Requester name.
- `department_id` (number, optional): Link the created chat to a department.
- `ticket_number` (number, optional): Link the created chat to a ticket. **Requires `client_id`** — the API only links the ticket when the chat has an associated client; without it, the API silently ignores the link. Other conditions: the ticket must be open, belong to the same client, and be on a desk where the authenticated user can open tickets.
- `client_id` (number, optional): Link the created chat to a client.
- `parameters` (string[], optional): Values for the HSM body variables (`template_id`).
- `header_parameters` (string[], optional): Values for the HSM header variables — `whatsapp_cloud` only.
- `archive` (boolean, optional): Default `false`. `true` = create and send straight to the finished/archived box.
- `chat_flux_id` (number, optional): ID of a chatbot **step** where the chat stays after the send — **without an attendant**; the chatbot handles the client's next reply. Use only when the user gives the step number: no tool (nor the API, nor the chatbot screen) lists the steps, and the ID **changes on every publication** of the chatbot. The step must be published and wait for the client's reply (otherwise the API answers `422` and the MCP explains that the ID may be outdated). **Does not combine with `archive: true`** (rejected locally, before the API). If a chat with the number is already open on the same integration, that chat leaves its attendant and goes back to the chatbot. Without `chat_flux_id`, the request body is the same as before.

**Note:** Besides `number` + `integration_id`, at least one of `message` / `template_id` is required (validated locally). `ticket_number` without `client_id` is also rejected locally, before calling the API. Success status from the API: **201**, returned as a **queued job** (`status: 'enqueued'`, `job_id`) — not a guarantee of delivery. Confirm actual delivery with `list_chat_messages`.

**Example (free message):**
```json
{
  "number": 5568976728276,
  "integration_id": 1,
  "message": "Olá, tudo bem?"
}
```

**Example (HSM template with parameters):**
```json
{
  "number": 5519993017428,
  "integration_id": 1,
  "template_id": 1,
  "parameters": ["Valor 1", "Valor 2"]
}
```

**Returns:** Markdown confirmation — `**📨 Envio enfileirado**` (never "enviada com sucesso") — with the send details (type, number, integration, links), the line `• Etapa do chatbot: ID N (sem atendente; ...)` when `chat_flux_id` is sent, and the `job_id` when returned by the API.

### archive_chat
Finalizar (encerrar) um chat. A API responde **202 (Accepted)** — o encerramento é processado de forma assíncrona (job enfileirado); o tool trata 202 como sucesso.

**Parameters:**
- `id` (number, required): Chat ID to finish (accepts numeric string — handler runs `parseInt`)
- `services_catalogs_item_id` (number, optional): Service catalog item ID. **Conditional:** required **only** when the organization is configured to "Usar catálogo de serviços no chat" — otherwise the API returns 422. **No `catalog_item_name`**: catalog item search requires a `desk_id`, which the chat does not provide; pass the ID directly when needed.

**Note:** If the organization requires a linked ticket to finish a chat, link one first with `update_chat` (`ticket_number`) — otherwise the closing is silently discarded during processing.

**Example:**
```json
{
  "id": 37,
  "services_catalogs_item_id": 1
}
```

**Returns:** Markdown confirmation that the chat was finished (202 Accepted, processed asynchronously).

### cancel_chat
Cancelar (descartar) um chat (`PUT /chats/{id}/cancel`, sem body). A API responde **202 (Accepted)** com `{"status":"enqueued","job_id":"..."}` — o cancelamento é processado de forma assíncrona; a API não devolve o status final, que aparece depois em `get_chat`.

**Cancel vs. finish (`archive_chat`):** canceling discards the attendance and does **not** require a linked ticket, a service catalog item, or the attendant being online. Finishing (`archive_chat`) closes the attendance following the organization's rules. The AI should only cancel when the user explicitly asks — **canceling cannot be undone through the API**.

**Parameters:**
- `id` (number, required): Chat ID to cancel (accepts numeric string; must be a positive integer — validated locally, no request is sent otherwise)

**Accepted states:** any chat not yet canceled nor finished (queue, inbox, in attendance).

**Permissions:** the user needs the **"Acessar o chat"** and **"Cancelar chat"** permissions in their permission group (no admin bypass), and their attendant group must be linked to the chat's department. A chat from another organization also returns 403 (not 404).

**Errors:**
- 422 `42202` (`This conversation has already been canceled`) → "Chat já cancelado"
- 422 `42203` (`This conversation is no longer active`) → "Chat já encerrado"
- 403 → "Sem permissão para cancelar chat", with the permissions/department hint above
- 404 → "Chat não encontrado" (only when the ID does not exist)

**Example:**
```json
{
  "id": 75
}
```

**Returns:** Markdown confirmation `Cancelamento do chat #75 enfileirado`, with the `job_id` and a note that processing is asynchronous (check the result with `get_chat`).

### get_chats_feedback_report
Relatório de avaliações de atendimento (CSAT) de chats com comparação automática de período. Retorna métricas de satisfação (média, avaliados, finalizados, taxa de resposta) com deltas entre dois períodos, e opcionalmente a lista de chats avaliados.

**Comparison period in `compact` (v2.97.1):** the summary gains its own line, previous → current, with the variation, e.g. `Variação (comparação → atual): média 4.2 → 4.5, Δ +0.3 (+7.1%) | respondidos 64.3% → 66.7%, Δ +2.4 p.p. (+3.7%)`. For the response rate, the absolute variation is in percentage points (`p.p.`) and the one in parentheses is relative. Before, `compact` only showed the previous number of evaluations. A period with no evaluations (or a value that is not a number) shows `—`, and the variation is only shown when both periods have evaluations. With `group_by`, the line refers to the total and comes before the group table. `rich` is unchanged.

**Group by attendant, client, or channel (`group_by`, v2.97.0):** one call returns one row per group with evaluations, average (2 decimals) and ratings 1-2 (count and %). Values: `responsible`, `client`, `origin` (channel, same vocabulary as the chat `origin`, e.g. `whatsapp`). The MCP reads the evaluation list itself (200 per page, up to **5 pages = 1,000 evaluations**, 2 pages at a time, within a 40 s budget counted from the start of the call; each page has one attempt of `min(50 s, time left)` and is not requested with less than 5 s left) and groups by ID (the name is the label; a missing responsible/client shows as "Sem atendente"/"Sem cliente"). Order: groups with 3+ evaluations by average ascending (worst first, ties by more evaluations), then the groups with fewer than 3, marked `poucas avaliações`. A coverage line is always shown: `Cobertura: todas as 340 avaliações do período.` or, when partial, `Cobertura: 1.000 de 1.340 avaliações lidas (5 páginas); grupos calculados sobre o lido.` with the reason (page cap, time, or a page that timed out) and how to reduce the cut (shorter period or a filter). With `group_by`, `include_list`/`offset`/`limit` are ignored (summary + group table, no item list); the comparison period stays only in the total (groups are for the main period). A value outside the enum is a local `Problema`/`Como resolver` error, without calling the API. A page-1 error (403/422/timeout) keeps the usual error; an API error on a later page (e.g. `429`) is also an error, naming the page (`página N da lista do período principal`), and stops the pages not yet requested; a timeout/network failure on a later page becomes a partial result. An evaluation repeated between pages (the list moved during the read) is counted once. Above ~40k characters (e.g. `group_by="client"` with hundreds of clients) the table is cut at the end of a row, with a line saying how many groups were left out (the best-rated and the ones with few evaluations). The table is the same in `rich` and `compact`.

```
**Por atendente** (período principal; comparação só no total)
Cobertura: todas as 340 avaliações do período.
| Atendente | Avaliações | Média | Notas 1-2 |
|---|---|---|---|
| Ana (#12) | 48 | 3,90 | 6 (12,5%) |
| Bruno (#15) | 3 | 4,33 | 0 (0%) |
| Carla (#20) | 2 | 5,00 | 0 (0%) · poucas avaliações |
```

`responsible_ids` with several IDs still returns **one summed summary** (not one per person): use `group_by` for per-person averages. **Evaluation is not attendance:** for how many chats each person handled, use `get_chats_attended_by_attendant`.

With `include_list` in `compact`, the list is one line per item: `id|cliente|responsavel|nota|ultima_msg_cliente(aprox_avaliacao)|ticket`.

**When to use vs other tools:**
- **CSAT / satisfaction ratings for CHATS** → `get_chats_feedback_report` (this tool)
- **CSAT / satisfaction ratings for TICKETS** → `get_tickets_feedback_report`
- **Ticket count / trend comparison** → `get_tickets_comparison`

**Default comparison period:** if `compare_start_date`/`compare_end_date` are not provided, the comparison period is the immediately preceding period of the same duration. Provide only `start_date` and `end_date` and the comparison window is calculated automatically.

**Single-day report:** `start_date == end_date` is accepted (e.g. "how was chat satisfaction yesterday?"). The default comparison period in that case is the previous day.

**Dates are whole days in the organization's time zone** (v2.96.0, the same cut as the web report; time is ignored). Before, the API cut the days in UTC, so totals at the edges of a day may differ from older answers. `get_tickets_feedback_report` still cuts in UTC.

**Cut criterion (v2.87.0):** the report counts the chats **finished** between `start_date` and `end_date` (whole days in the organization's time zone), not by the evaluation date. Both modes show it in a line: `Recorte: chats finalizados entre 2026-11-01 e 2026-11-30 (dias inteiros no fuso da organização), não pela data da avaliação.` A `start_date` after today is refused with a validation error, without calling the API.

**Temporary failure — `503` (v2.96.0):** when the API cannot compute the summary (it already retries on the primary database), it answers `503` (`error_code` 50302) instead of an all-zero summary. The answer keeps `**Código:** 503` and `**Mensagem:**` and adds: `O TiFlux não conseguiu calcular a satisfação dos chats agora (falha temporária, não é zero). Não diga que as avaliações caíram. Tente de novo em alguns minutos ou com um período menor.` — for the main and for the comparison period. No retry in the MCP.

**Zero is a real zero (v2.96.1):** a zero that comes without an error means no chats were finished or evaluated in that period (current or comparison). The old "suspicious zero" ⚠️ warning was removed: the API fixed the race that sometimes returned an all-zero summary, and a failure now always comes as the `503` above.

**No evaluations in a period:** when a period has zero evaluated chats, the average rating and response rate show as `—` (not `0.0`) — no evaluation happened, it's not a real zero.

**No filter by rating in the API** — to filter by rating, use `include_list=true` and filter the returned list by `rating` client-side (e.g., "show only chats with rating < 3").

**Note:** The `comments` field (evaluation comment) is **not available** in the chats report — only in the tickets report.

**Enrichment workflow:**
1. Run with `include_list=true` to get the list of evaluated chats (with `rating`, `rating_time`, client, responsible, linked ticket number).
2. For full chat details (requestor, department, service catalog, origin, timestamps) → use `get_chat` with the `id` returned.

**Note:** This report requires **administrator/reports permission** — non-admin API keys receive 403.

**Slow report (v2.83.0):** the main and comparison periods are fetched in parallel, each with a single attempt of up to 50 s (no retry). On timeout (`**Código:** TIMEOUT`) the title says which period was too slow and the message asks for a smaller cut: a shorter period, or a filter by `responsible_ids`, `department_ids` or `technical_group_ids` (the list — `include_list`/`limit` — does not change the cost). If the main period fails, the comparison request is cancelled.

**Parameters:**
- `start_date` (string, required): Start of the main period (YYYY-MM-DD, e.g., "2026-07-01")
- `end_date` (string, required): End of the main period (YYYY-MM-DD, e.g., "2026-07-31")
- `compare_start_date` (string, optional): Start of comparison period (YYYY-MM-DD). Must be provided with `compare_end_date`. If omitted, the immediately preceding period of the same duration is used.
- `compare_end_date` (string, optional): End of comparison period (YYYY-MM-DD). Pair with `compare_start_date`.
- `include_list` (boolean, optional): If true, includes the paginated list of evaluated chats in the main period. Default: false.
- `offset` (integer, optional): Page number for the list (default: 1). Only relevant with `include_list=true`.
- `limit` (integer, optional): Items per page (default: 20, max: 200). Only relevant with `include_list=true`.
- `responsible_ids` (string, optional): Comma-separated responsible user IDs (max 15). Applied to both calls (main + comparison).
- `department_ids` (string, optional): Comma-separated department IDs (max 15). Applied to both calls.
- `technical_group_ids` (string, optional): Comma-separated technical group IDs (max 15). Applied to both calls.
- `group_by` (string, optional, v2.97.0): `responsible`, `client` or `origin` — one row per group (see above). Ignores `include_list`/`offset`/`limit`.

**Example — compare this week vs last week:**
```json
{
  "start_date": "2026-07-07",
  "end_date": "2026-07-13"
}
```

**Example — CSAT of chats per attendant in the month (`group_by`):**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31",
  "group_by": "responsible"
}
```

**Example — get list of evaluated chats to filter by rating client-side:**
```json
{
  "start_date": "2026-07-01",
  "end_date": "2026-07-31",
  "include_list": true,
  "limit": 100
}
```

**Rich response example:**
```markdown
**📊 Relatório de avaliações de atendimento — Chats**

**Período principal:** 2026-07-01 a 2026-07-31
**Período de comparação:** 2026-05-31 a 2026-06-30

| Métrica | Período atual | Período anterior | Δ |
|---------|--------------|-----------------|---|
| Média de avaliação | **4.5** | 4.0 | +0.5 (+12.5%) |
| Chats avaliados | **20** | 15 | +5 (+33.3%) |
| Chats finalizados | **100** | 80 | +20 (+25%) |
| Clientes avaliadores | **15** | 12 | +3 (+25%) |
| Taxa de resposta (%) | **80.0** | 75.0 | +5 (+6.7%) |

*✅ Dados obtidos da API TiFlux em tempo real*
```

### get_chats_attended_by_attendant
How many chats each attendant handled in the period (v2.97.0). Use for "how many chats did each one handle?" / "chat volume per attendant". It is **not** the evaluation report: for rating/CSAT per attendant use `get_chats_feedback_report` with `group_by="responsible"`.

**Cut:** handled = chats **finished** (not cancelled) in the period in which the person was the **last** attendant. A transferred chat counts only for whoever finished it. For a user who is not an administrator and has no WhatsApp license, WhatsApp chats are left out of the count (API rule). Dates are whole days in the organization's time zone; a single day (`start_date == end_date`) is accepted; a start after today is refused.

**How it works:** one `GET /reports/feedbacks/chats` summary call per person (`responsible_ids` with 1 ID, no list), 3 at a time, within a 40 s budget (each call: one attempt of `min(50 s, time left)`). A person that did not fit in the budget (or whose call timed out) shows as `não calculado (tempo)`, and a connection failure (or an unexpected exception, logged) as `não calculado (falha de rede)`, with a line telling to call again only with them; the total does not include them. Any other API error in any call (403, 422, 429, 500, 503...) discards all rows and returns that error (`Código`/`Mensagem` + hint), like the evaluation report; the people not yet requested are not called (protects the organization's quota): call again later or with fewer people. Requires administrator/reports permission.

**Attendant name:** the summary has no name, so the table shows `#id`. Resolve names (and the IDs) beforehand with `search_technical_user` or `list_technical_group_users`.

**Parameters:**
- `start_date` (string, required): Start of the period (YYYY-MM-DD)
- `end_date` (string, required): End of the period (YYYY-MM-DD)
- `responsible_ids` (string, required): Comma-separated attendant IDs, 1 to 15 (duplicates removed; non-integer → local error). For more than 15, split into calls of up to 15.
- `department_ids` (string, optional): Comma-separated department IDs (max 15), applied to every call
- `technical_group_ids` (string, optional): Comma-separated technical group IDs (max 15), applied to every call

**Example:**
```json
{
  "start_date": "2026-12-01",
  "end_date": "2026-12-15",
  "responsible_ids": "12,15,20"
}
```

**Response example:**
```markdown
**Chats atendidos por atendente** (2026-12-01 a 2026-12-15)
Recorte: atendidos = chats finalizados (não cancelados) no período em que a pessoa foi o **último** atendente. Chat transferido conta só para quem finalizou.

| Atendente | Atendidos (finalizados) | Avaliados | Média | Taxa de resposta |
|---|---|---|---|---|
| #15 | 120 | 40 | 4,00 | 33,3% |
| #12 | 80 | 20 | 4,50 | 25% |
| #20 | 0 | 0 | — | — |
| **Total** | 200 | 60 | 4,17 | — |
```

## Desk Tools

Explore and inspect desks (service queues) without leaving the chat. Use `list_desks` to discover available desks, `get_desk` to inspect full configuration, `list_desk_priorities` to discover priority IDs before creating tickets, and `list_desk_services_catalogs` to list service catalog containers linked to a desk.

### list_desks
Listar mesas (desks) disponiveis no tenant para descoberta e exploracao. Retorna tabela com id, nome, display name, status ativo e a coluna **Apontamento** (tipo de apontamento da mesa). Use antes de criar tickets ou para explorar quais mesas existem. Para localizar uma mesa por nome (parcial/fuzzy), use `get_desk` com `desk_name`.

**Parameters:**
- `active` (boolean, optional): Filter active (`true`) or inactive (`false`) desks. Default: `true` (active only)
- `limit` (number, optional): Results per page (default: 20, max: 200)
- `offset` (number, optional): Page number (default: 1)

**Returns:** Markdown table with `id`, `name`, `display_name`, active status and the **Apontamento** column (v2.97.0): the desk's `appointment_type` in Portuguese (`com valorização`, `sem valorização`, `sem apontamentos`), with `· exige p/ fechar` when every ticket of the desk needs at least one appointment to be closed (any type other than `Without Appointments`). Intentional change: the column used to be labeled "Tipo de Atendimento" and showed the raw English value, although it always carried `appointment_type`.

**Example:**
```json
{
  "active": true,
  "limit": 50
}
```

### get_desk
Retornar configuracoes completas de uma mesa (30+ campos) agrupadas em secoes: Identificacao, Atendimento, SLA, Comportamento de tickets e Campos obrigatorios no formulario. Campos vazios ou falsy sao omitidos automaticamente.

Accepts `desk_id` (direct) **or** `desk_name` (fuzzy, uses the same Smart Name Resolution mechanism). If both are provided, `desk_id` takes precedence.

**Parameters:**
- `desk_id` (number, optional): Numeric desk ID. If provided, used directly without name resolution
- `desk_name` (string, optional): Partial, full or multi-word desk name (tokens in any order) — e.g. `"cansados"` or `"dev cansados"` resolve to `"Dev - Cansados"`; `"dev experimentos"` resolves to `"DEV - Experimentos"` (see Smart Name Resolution). Alternative to desk_id

**Note:** At least one of `desk_id` or `desk_name` is required.

**Returns:** Markdown with sections covering:
- **Identificacao**: name, display name, description, active status, internal desk flag, receiving new tickets
- **Atendimento**: appointment type (v2.97.0: in Portuguese with the closing rule, e.g. `com valorização (todo ticket precisa de ao menos 1 apontamento para fechar)` or `sem apontamentos (fechar não exige apontamento)`; `get_ticket` shows the same value in its "Tipo de apontamento" line), attendance type, permissions, cancelable tickets, feedback, e-mail settings, desk exchange
- **SLA**: SLA active flag, SLA goal, can stop SLA, SLA time tracking
- **Comportamento de tickets**: ticket review settings, reopening rules, time limits, billing behavior
- **Campos obrigatorios no formulario**: service catalog requirements and the desk's `required_fields` — fields required on ticket opening **and** closing. The API returns a flat object of booleans; only the `true` keys are listed, with Portuguese labels: `requestor_name` → Nome do solicitante, `requestor_email` → E-mail do solicitante, `requestor_telephone` → Telefone do solicitante, `requestor_ramal` → Ramal do solicitante, `equipment_id` → Grupo de recurso, `attachment_file` → Anexo (unknown/legacy keys, e.g. `services_catalog_id`, appear with the raw name). No `true` key → `Nenhum`; `null` → line omitted. **Fixed in v2.50.1:** previously shown as `[object Object]`.

**Example:**
```json
{
  "desk_id": 3
}
```

Or using fuzzy name resolution:
```json
{
  "desk_name": "cansados"
}
```

### create_desk
Create a service desk. **The API has no way to delete desks** — a created desk can only be deactivated (in the portal, or created with `active: false`).

**Permissions:** "Gerenciar mesas de serviços" (403 `40301`) + Tickets License (403 `40304`) — each case has its own message.

**Parameters:**
- `name` (string, required): Internal name
- `display_name` (string, required): Display name
- `description` (string, required): Description
- `appointment_type` (string, optional): `"Without Appointments"`, `"Appointments with Valorization"` or `"Appointments with no Valorization"`
- `attendance_type` (string, optional): `"All technical groups"` or `"Only selected technical groups"`
- `sla_goal` (integer, optional): SLA goal (%)
- Booleans (optional): `active`, `receiving_new_tickets`, `internal_desk`, `cancelable_tickets`, `desk_exchange`, `require_service_catalog_open_ticket`, `desk_with_sla`, `ticket_review`, `add_ticket_feedback`, `can_reopen_revised_tickets`, `user_without_access_create_ticket`
- `required_fields` (object, optional): booleans `requestor_name`, `requestor_email`, `requestor_telephone`, `requestor_ramal`, `equipment_id`, `attachment_file` (true = required on the ticket form)

Review, reopening, reminder and summary settings (`review_type`, `behavior_billed_tickets`, `behavior_not_billed_tickets`, `default_revised`, `time_limit_to_reopening`, `ticket_with_sla_time`, `can_stop_sla`, `reminder`, `summary`, `services_catalog_item`) are not exposed in this version — adjust them in the portal. Invalid enums, non-boolean flags and unknown `required_fields` keys are rejected before the API call; only the informed keys are sent. When omitted, the API applies its own defaults (observed on 2026-10-06: `Appointments with Valorization`, `Only selected technical groups`, SLA active).

**Example:**
```json
{
  "name": "suporte-n2",
  "display_name": "Suporte N2",
  "description": "Segundo nível de suporte",
  "appointment_type": "Without Appointments",
  "required_fields": { "requestor_email": true }
}
```

**Returns:** The created desk in the same format as `get_desk` (sections Identificacao, Atendimento, SLA, ...). 422 (`42202`) lists the message per field (e.g. `description: can't be blank`). Endpoint: `POST /desks`.

### list_desk_priorities
Listar prioridades configuradas em uma mesa do Tiflux. Use para descobrir os IDs de prioridade antes de criar ou atualizar tickets (ex: "alta prioridade" → `priority_id`). O filtro `priority_name` e feito client-side com fuzzy match apos buscar os registros da API.

Accepts `desk_id` (direct) **or** `desk_name` (fuzzy). If both are provided, `desk_id` takes precedence.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `desk_id` | number | one of | — | Numeric desk ID. Used directly, no name lookup |
| `desk_name` | string | one of | — | Partial or exact desk name (fuzzy resolved). Alternative to `desk_id` |
| `priority_name` | string | no | — | Optional fuzzy filter on priority name (client-side). E.g. `"alta"` |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table with `id`, `name`, `order`, `start_time`, `end_time`.

**Example — list all priorities by desk_id:**
```json
{
  "desk_id": 3
}
```

**Example — filter by priority name using desk_name:**
```json
{
  "desk_name": "suporte",
  "priority_name": "alta"
}
```

**Example response:**
```
| ID | Nome | Ordem | Inicio | Fim |
|---|---|---|---|---|
| 17 | High | 1 | 04:00 | 24:00 |
| 18 | Low | 2 | 10:00 | 48:00 |
```

### list_desk_services_catalogs
Listar catalogos de servicos vinculados a uma mesa do Tiflux. Catalogos sao os containers pai — diferentes dos itens de catalogo (use `search_catalog_item` para itens selecionaveis em tickets). O filtro `catalog_name` e feito client-side com fuzzy match.

> **Disambiguation:** this tool is **desk-scoped** (catalogs linked to a specific desk, operations view). To list, create, update or delete catalogs org-wide (configuration/management view), use `list_services_catalogs` and the other `*_services_catalog*` tools.

Accepts `desk_id` (direct) **or** `desk_name` (fuzzy). If both are provided, `desk_id` takes precedence.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `desk_id` | number | one of | — | Numeric desk ID. Used directly, no name lookup |
| `desk_name` | string | one of | — | Partial or exact desk name (fuzzy resolved). Alternative to `desk_id` |
| `catalog_name` | string | no | — | Optional fuzzy filter on catalog name (client-side). E.g. `"infra"` |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table with `id`, `name`.

**Example — list all catalogs:**
```json
{
  "desk_name": "suporte"
}
```

**Example — filter by catalog name:**
```json
{
  "desk_id": 3,
  "catalog_name": "infra"
}
```

**Example response:**
```
| ID | Nome |
|---|---|
| 6 | Catalogo 1 |
| 7 | Catalogo 2 |
```

## Department Tools

Discover department IDs by name — required for filtering chats by department. The two-step flow: `list_departments(name:"financeiro")` → get `id` → `list_my_chats(department_id:...)`.

### list_departments
Listar departamentos da organização com filtro opcional de busca parcial por nome. Use para descobrir o `department_id` a partir de um nome antes de filtrar chats. Retorna tabela `ID | Nome`.

**Permissions:** Admin API keys return all active departments. Technical (non-admin) keys return only departments linked to their attendant group.

**Parameters:**
- `name` (string, optional): Partial name search, case-insensitive (e.g. `"financeiro"`, `"suporte"`). Max 255 characters.
- `limit` (number, optional): Results per page (default: 20, max: 200)
- `offset` (number, optional): Page number (default: 1)

**Returns:** Markdown table with `ID` and `Nome` columns.

**Example:**
```json
{
  "name": "financeiro"
}
```

**Example response:**
```
| ID | Nome |
|---|---|
| 3 | Financeiro |
```

Use the `id` as `department_id` in `list_inbox_chats`, `list_my_chats`, `list_in_attendance_chats`, or `list_archived_chats`.

## Knowledge Base Tools

Search and manage the organization's knowledge base articles. Without the "Gerenciar base de conhecimento" permission, only public articles and those from the user's attendant group are returned.

**API limitations (v2):** There is no endpoint for uploading images or attachments; images must be embedded by URL (Markdown `![alt](url)`). To edit an existing article, use `update_knowledge`. To archive an article (soft-delete: content and versions are kept, but it can only be restored in the TiFlux app), use `delete_knowledge`. There is no versions endpoint — the API only exposes `created_at`/`updated_at`; sending `description` via `update_knowledge` creates a new version, but past versions cannot be listed, compared, or restored via MCP. Folders can be created via `create_knowledge_folder` and edited via `update_knowledge_folder`, but cannot be deleted via MCP. The API does not return the folders of an article in `GET /knowledges/{id}` (use `list_knowledges`, column `Pastas`).

### list_knowledges
List knowledge base **articles** with optional search and folder filters. Returns a Markdown table with ID, title, visibility, folders (name and ID), tags, and last updated date and time. Folder and article are different things: to find the **folder** to publish in, use `list_knowledge_folders`.

**Permissions:** Without "Gerenciar base de conhecimento" — only public articles and those from the user's attendant group. With the permission — all articles.

**Note:** The `description` field returned by the API is truncated at 300 characters (preview only — partial content).

**Parameters:**
- `search` (string, optional): Search by title, tags, or beginning of the description (case-insensitive).
- `knowledge_folder_ids` (array of numbers, optional): Filter by folder IDs. Example: `[1, 2]`.
- `limit` (number, optional): Results per page (default: 20, max: 200).
- `offset` (number, optional): Page number (default: 1).

**Returns:** Markdown table with columns `ID | Titulo | Privado | Pastas | Tags | Atualizado`. `Pastas` shows each folder as `Name (#id)` (one extra call to `GET /knowledge-folders` with `limit: 200` per request; if it fails, only the IDs are shown). `Atualizado` shows date and time in Brasília time (`2026-06-01T09:00-03:00`). The table respects the ~40k-character response budget: a page that does not fit is cut with a continuation line.

**Example:**
```json
{
  "search": "VPN",
  "knowledge_folder_ids": [1],
  "limit": 10
}
```

**Example response:**
```
| ID | Titulo | Privado | Pastas | Tags | Atualizado |
|---|---|---|---|---|---|
| 101 | Como configurar VPN | Sim | Rede e VPN (#1), Seguranca (#2) | VPN, acesso remoto | 2026-06-01T09:00-03:00 |
```

*A descricao e exibida truncada em ate 300 caracteres pela API (preview parcial).*

### get_knowledge
Fetch the full detail of a knowledge base article by ID. The `description` body is returned in **Markdown** (converted from HTML by the MCP — no raw HTML noise in context).

**Important:** To edit an existing article, use `update_knowledge` passing the `expected_updated_at` value shown at the end of the response — that way another person's edit is not overwritten. To add or remove only some access/catalog links, use `update_knowledge` with `add_*`/`remove_*`. To archive (soft-delete) an article, use `delete_knowledge`.

**Parameters:**
- `knowledge_id` (number, required): ID of the knowledge article (obtained from `list_knowledges`).

**Returns:** Article detail with title, visibility, tags, creation date, update date **and time** (Brasília time), who has access and the linked catalog items, the full body in Markdown and, at the end, the line `Para atualizar sem sobrescrever outra edição, passe expected_updated_at=<value>.` (the raw `updated_at` from the API).

**Access and links** (lines after `Atualizado em`, before the body):
- `**Acesso:**` — `restrito aos grupos e clientes abaixo` (private article) or `todos (artigo publico)` (public article).
- `**Grupos de atendentes com acesso:**` — `Name (#id)`; private articles only. The names come from one call to `GET /technical-groups` (`limit: 200`), made only when the article has groups; if it fails or the group is not on that page, only `#id` is shown.
- `**Clientes com acesso:**` — client IDs (`#163, #164`; the name via `get_client`); private articles only.
- `**Itens de catálogo vinculados:**` — catalog item IDs; always on private articles, and on public ones only when there are items.
- An empty list on a private article shows `nenhum` (a private article without groups and clients is only seen by users with the knowledge management permission). Lists with more than 50 IDs show 50 + `+K (LISTA INCOMPLETA: mostrando 50 de N; para alterar, use add_<field>/remove_<field>, nunca <field> com a lista inteira)`, so a model never rebuilds the whole list from a truncated line.
- The article's folders are not shown: the API does not return them in `GET /knowledges/{id}` (use `list_knowledges`, column `Pastas`).
- The footer adds: `Para incluir ou tirar só alguns vínculos, use update_knowledge com add_*/remove_*.`

**Note on links:** the HTML→Markdown conversion is not a general-purpose HTML sanitizer (final sanitization is the MCP client renderer's responsibility), but it does neutralize the one vector that survives conversion: links and images with an executable URI scheme (`javascript:`, `vbscript:`, and `data:` for links) lose the URL and keep only the visible text/alt. Regular `http(s)` links and inline `data:image/...` images are preserved.

**Example:**
```json
{ "knowledge_id": 101 }
```

**Example response:**
```
**Conhecimento: Como configurar VPN**

**ID:** 101
**Visibilidade:** Privado
**Tags:** VPN, acesso remoto
**Criado em:** 10/01/2026
**Atualizado em:** 01/06/2026, 09:00:00
**Acesso:** restrito aos grupos e clientes abaixo
**Grupos de atendentes com acesso:** Suporte N1 (#413), Financeiro (#420)
**Clientes com acesso:** #163, #164 (nome via get_client)
**Itens de catálogo vinculados:** #8

---

## Introducao

Este guia cobre a configuracao de VPN...

*Para editar este conhecimento, use update_knowledge. Para arquivar o artigo, use delete_knowledge (arquivamento irreversivel pela API).*
Para incluir ou tirar só alguns vínculos, use update_knowledge com add_*/remove_*.
Para atualizar sem sobrescrever outra edição, passe expected_updated_at=2026-06-01T12:00:00Z.
```

### delete_knowledge
Archive (soft-delete) a knowledge base article by ID. Requires the "Gerenciar conhecimento" permission.

**⚠ Warning:** This is a soft delete — the content and version history are kept — but it **cannot be undone via the API**: the archived article disappears from reads (`get_knowledge`/`update_knowledge` return 404) and there is no restore endpoint. It can only be restored in the TiFlux app, where its folders must be linked again, because the article is unlinked from **all folders** where it was published. To edit the article before archiving, use `update_knowledge`.

A pre-flight lookup fetches the article title before the DELETE (for the confirmation message). If the pre-flight fails, the DELETE proceeds anyway.

**Parameters:**
- `knowledge_id` (number, required): ID of the knowledge article to archive (obtained from `list_knowledges` or `get_knowledge`).

**Returns:** Confirmation message with the article ID and title, listing the effects (archived + unlinked from folders).

**Example:**
```json
{ "knowledge_id": 101 }
```

**Errors:**
- `404`: Article not found or not visible to the user. Without the "Gerenciar base de conhecimento" permission, only public articles and those in the user's attendant groups are accessible.
- `403`: Missing the "Gerenciar base de conhecimento" permission.

### get_knowledge_folder
Fetch the full detail of a knowledge base folder by ID, including the list of articles published in it.

**Parameters:**
- `folder_id` (number, required): ID of the knowledge folder (obtained from `list_knowledge_folders`).

**Returns:** Folder detail with title, description, icon, tags, total article count, and a table of visible articles (`ID | Titulo`). If `qty_knowledges` is greater than the number of listed articles, the user lacks permission to see all of them — both numbers are shown.

**Example:**
```json
{ "folder_id": 1 }
```

**Example response:**
```
**Pasta de Conhecimento: Rede e VPN**

**ID:** 1
**Icone:** —
**Tags:** rede, VPN
**Descricao:** Artigos sobre redes corporativas.
**Artigos:** 5

| ID | Titulo |
|---|---|
| 101 | Como configurar VPN |
| 102 | Politica de Senhas |
```

**Errors:**
- `404`: Folder not found or not visible to the user. Without the "Gerenciar base de conhecimento" permission, only folders containing public articles or articles from the user's attendant groups are returned.

### update_knowledge_folder
Partially update an existing knowledge base folder (title, description, icon, tags). Only the fields provided are sent — omitted fields remain unchanged. Requires the "Gerenciar conhecimento" permission. This endpoint does **not** change the folder's published articles — use `get_knowledge_folder` to see them.

**Required fields:**
- `folder_id` (number): ID of the folder to update (obtained from `list_knowledge_folders` or `get_knowledge_folder`).

**Optional fields (at least one must be provided):**
- `title` (string): New folder title (max 255 chars; empty string rejected by the API).
- `description` (string): New folder description. **Plain text** — unlike `update_knowledge`, this field does not accept Markdown/HTML conversion.
- `icon` (string or `null`): New icon — a single emoji (e.g. `"🚀"`). **Sending `icon: null` explicitly removes the current icon** — this is different from omitting the field, which preserves the existing icon. An empty string (`""`) or more than one emoji is rejected by the API (422).
- `tags` (array of strings): Replaces all current tags. Tags must not contain commas; the combined length (including separator commas) must not exceed 255 chars. An empty array (`[]`) removes all tags.

**Returns:** Confirmation with the folder ID, title, icon, tags, description, article count (`qty_knowledges`), and the list of changed fields. Does **not** re-print the folder's article list — the endpoint doesn't alter it, and the list can be large.

**Example:**
```json
{ "folder_id": 1, "icon": "🚀", "tags": ["rede", "VPN", "infra"] }
```

**Example response:**
```
**Pasta de conhecimento #1 atualizada**

**ID:** 1
**Titulo:** Rede e VPN
**Icone:** 🚀
**Tags:** rede, VPN, infra
**Descricao:** Artigos sobre configuracao de redes corporativas e VPN.
**Artigos:** 3
**Campos alterados:** icon, tags

*Tags substituidas.*

*Use get_knowledge_folder para ver os artigos publicados nesta pasta.*
```

**Example — removing the icon:**
```json
{ "folder_id": 1, "icon": null }
```

**Errors:**
- `403`: Missing the "Gerenciar conhecimento" permission.
- `404`: Folder not found, or belongs to another organization.
- `422`: Validation error (empty/too-long title, non-emoji icon, tag with comma, tags total over 255 chars) — the API's error detail is shown in the response.

### create_knowledge_folder
Create a new knowledge base folder. Requires the "Gerenciar conhecimento" permission. The folder always starts empty — use `create_knowledge` with `knowledge_folder_ids` to publish articles into it.

**Required fields:**
- `title` (string): Folder title (max 255 chars; empty string rejected by the API).

**Optional fields:**
- `description` (string): Folder description. **Plain text** — unlike `create_knowledge`, this field does not accept Markdown/HTML conversion.
- `icon` (string): A single emoji (e.g. `"🚀"`). Empty string (`""`) or more than one emoji is rejected by the API (422).
- `tags` (array of strings): Tags must not contain commas; the combined length (including separator commas) must not exceed 255 chars.

**Returns:** Confirmation with the new folder's ID, title, icon, tags, description, and article count (always `0` — a new folder is always empty).

**Example:**
```json
{ "title": "Rede e VPN", "icon": "🚀", "tags": ["rede", "VPN"] }
```

**Example response:**
```
**Pasta de conhecimento #15 criada**

**ID:** 15
**Titulo:** Rede e VPN
**Icone:** 🚀
**Tags:** rede, VPN
**Descricao:** —
**Artigos:** 0

*Pasta criada vazia — use create_knowledge com knowledge_folder_ids: [15] para publicar artigos nela.*
```

**Errors:**
- `403`: Missing the "Gerenciar conhecimento" permission.
- `422`: Validation error (empty/too-long title, non-emoji icon, tag with comma, tags total over 255 chars) — the API's error detail is shown in the response.

### list_knowledge_folders
List knowledge base folders with optional search and pagination. Returns a Markdown table with ID, title, description (truncated), icon, article count, and tags. Use this tool (not `list_knowledges`, which returns articles) to find the folder where an article will be published.

**Folder path:** when `search` contains `>` or `/` (e.g. `"Manuais > Financeiro"`), the MCP searches by the **last level** (`Financeiro`) and matches the folder title **exactly** (ignoring case, accents and extra spaces), because the API search matches any word. Answers:
- `Pasta encontrada: #12 "Financeiro"` — one exact match;
- `Mais de uma pasta "Financeiro": #12, #40 — pergunte ao usuário qual.` — several folders with that title;
- `Nenhuma pasta com o título exato "Financeiro"` — followed by the similar folders, marked as not exact.

Only the last level is checked: the API does not expose the parent folder, and the answer says the parent was **not** checked. A folder whose own title has `/` or `>` (`"TI/Infra"`) also matches by the full text. The path search reads one page of 200 folders; when the API reports more, the answer says the check was partial.

**Parameters:**
- `search` (string, optional): Search by folder title (case-insensitive, any word). With `>` or `/`, exact title of the last level.
- `limit` (number, optional): Results per page (default: 20, min: 1, max: 200). Values outside the range are clamped; a non-integer value (`"abc"`, `"0x10"`, `1.5`, negative) is rejected with a validation error instead of being silently coerced.
- `offset` (number, optional): Page number, 1-based (default: 1, min: 1). Same strict validation as `limit`.

**Returns:** Markdown table with columns `ID | Titulo | Descricao | Icone | Qtd | Tags`.

**Example:**
```json
{ "search": "rede", "limit": 10 }
```

```json
{ "search": "Manuais > Financeiro" }
```

**Example response:**
```
| ID | Titulo | Descricao | Icone | Qtd | Tags |
|---|---|---|---|---|---|
| 1 | Rede e VPN | Artigos sobre redes... | — | 5 | rede, VPN |
```

### create_knowledge
Create a new knowledge base article. Requires the "Gerenciar conhecimento" permission.

**One call = one article.** `knowledge_folder_ids: [A, B]` creates **one** article that appears in both folders, not two copies. For a separate copy per folder, make one call per folder. The confirmation shows each folder by name: `Pastas: Financeiro (#12), RH (#34)`.

**No duplicates (behavior change in v2.87.0):** the API accepts a repeated title, so before the `POST` the MCP reads each folder (`GET /knowledge-folders/{id}`, one call per folder). If an article with the **same title** (ignoring case, accents and extra spaces) already exists in one of the folders, nothing is created and the answer is:

```
Artigo já existe: #501 "Manual Boleto" na pasta "Financeiro" (#12).

Para mudar o conteúdo, use update_knowledge com knowledge_id=501. Para criar outro com o mesmo título de propósito, repita com allow_duplicate=true.
```

A folder that cannot be read (404, no permission) also stops the creation, with nothing created.

**Note:** The `description` field accepts **Markdown** (the MCP converts it to HTML before sending). HTML is also accepted (idempotent). Images must be embedded by URL: `![alt](https://url)` — base64 and local files are not supported by the API.

**Required fields:**
- `title` (string): Article title.
- `description` (string): Article body in Markdown or HTML. Example: `"## Section\n\n- Step 1\n- Step 2"`.
- `knowledge_folder_ids` (array of numbers, min 1): IDs of the folders where the article will be published. To find the IDs, use `list_knowledge_folders`. Example: `[12, 34]`.

**Optional fields:**
- `tags` (array of strings): Tags for the article. Tags must not contain commas. Example: `["VPN", "remote access"]`.
- `private` (boolean): Whether the article is private (default: `true`). If `false`, the article is public.
- `client_ids` (array of numbers): Client IDs with access — only relevant when `private: true`. Example: `[100, 200]`.
- `technical_group_ids` (array of numbers): Technical group IDs with access — only relevant when `private: true`. Example: `[5, 10]`.
- `services_catalogs_item_ids` (array of numbers): Related service catalog item IDs. Example: `[301, 302]`.
- `allow_duplicate` (boolean, default `false`): `true` creates the article even when a same-title article exists in the folder. Use only when the user really wants another article with the same title. Not sent to the API.

**Returns:** Confirmation with the created article's ID, title, visibility, folders (name and ID; with more than one folder, a note says it is a single article published in all of them), tags, and related IDs.

**Example:**
```json
{
  "title": "How to configure VPN",
  "description": "<p>Step-by-step VPN setup guide for remote access.</p>",
  "knowledge_folder_ids": [1, 2],
  "tags": ["VPN", "remote access"],
  "private": true,
  "technical_group_ids": [5]
}
```

**Example response:**
```
**Conhecimento #201 criado com sucesso!**

**ID:** 201
**Titulo:** How to configure VPN
**Visibilidade:** Privado
**Pastas:** Rede e VPN (#1), Seguranca (#2)
*(um unico artigo, publicado nas 2 pastas — nao sao copias)*
**Tags:** VPN, remote access
**Grupos tecnicos vinculados:** 5
```

### update_knowledge
Partially update an existing knowledge base article. Only the fields provided are sent — omitted fields remain unchanged. Requires the "Gerenciar conhecimento" permission.

**No blind overwrite:** before the `PUT`, the MCP reads the article (`GET /knowledges/{id}`, one extra call). With `expected_updated_at` (the value `get_knowledge` shows) and an article whose `updated_at` changed after that (another save via API, a publication), nothing is saved and the answer is `O artigo #<id> foi alterado em <date-time> depois da sua leitura. Releia com get_knowledge e refaça a alteração sobre o texto atual.` Without the parameter, the update goes on as before and the confirmation shows `Versão anterior: atualizada em <date-time>`. The comparison is to the second and is best effort (it runs right before the `PUT`; a save in that same instant still goes through). With `expected_updated_at` and an article whose `updated_at` cannot be read, nothing is saved either. It does not detect drafts/autosave of the current version in the web editor (they do not change the article's `updated_at`).

**Required fields:**
- `knowledge_id` (number): ID of the knowledge article to update (obtained from `list_knowledges` or `get_knowledge`).

**Optional fields (at least one must be provided):**
- `title` (string): New article title (max 255 chars; empty string rejected by API).
- `description` (string): New article body in Markdown or HTML. **⚠ Sending this field creates a new version** — per the API contract, only the 10 latest versions are retained (retention is not observable through the public API). Empty string is rejected by the API (422).
- `private` (boolean): If `false`, makes the article public and automatically clears `client_ids` and `technical_group_ids`. Do not send non-empty `client_ids`/`technical_group_ids` together with `private: false`.
- `tags` (array of strings): Replaces current tags. Tags must not contain commas.
- `client_ids` (array of numbers): **Replaces** the whole client access list; to add or remove only some, use `add_client_ids`/`remove_client_ids`. Empty array removes all. Only applicable to private articles.
- `technical_group_ids` (array of numbers): **Replaces** the whole attendant group access list; to add or remove only some, use `add_technical_group_ids`/`remove_technical_group_ids`. Empty array removes all. Only applicable to private articles.
- `knowledge_folder_ids` (array of numbers): **Replaces** current folder associations — send the full list (current folders + the new one). **Empty array is rejected by the API** — the article must belong to at least one folder.
- `expected_updated_at` (string, ISO 8601): the `updated_at` you read with `get_knowledge`. If another save changed the article's `updated_at` after it, the MCP refuses without saving (draft/autosave of the current version is not detected, nor a links-only change, which does not move `updated_at`). It must carry the time zone (`Z` or `-03:00`), as `get_knowledge` shows it; an invalid value or one without time zone is a validation error.
- `services_catalogs_item_ids` (array of numbers): **Replaces** the whole list of linked service catalog items; to add or remove only some, use `add_services_catalogs_item_ids`/`remove_services_catalogs_item_ids`. Empty array removes all.
- `add_client_ids` / `remove_client_ids` (arrays of numbers): add/remove clients, keeping the others. Adding requires a private article: on a public article send `private: true` together.
- `add_technical_group_ids` / `remove_technical_group_ids` (arrays of numbers): same for attendant groups.
- `add_services_catalogs_item_ids` / `remove_services_catalogs_item_ids` (arrays of numbers): same for catalog items (valid on public or private articles).

**Adding or removing links without erasing the rest:** the MCP already reads the article before the `PUT`; the final list is `(current ∪ add) − remove`, computed by the MCP and sent in the API field (`client_ids` etc.) — no extra call. Local errors, before any write (nothing is saved):
- the whole list and `add_`/`remove_` of the same link together (e.g. `client_ids` with `add_client_ids`): "use um ou outro";
- the same ID in `add_` and `remove_`;
- `add_client_ids`/`add_technical_group_ids` on an article that stays public (already public without `private: true`, or `private: false` sent).

**"Nada mudou":** when only `add_`/`remove_` were sent and the final list equals the current one (ID already linked, or removing an ID that was not linked), the MCP does **not** call the `PUT` (no new version, `updated_at` unchanged) and answers `Conhecimento #<id>: nada mudou`, listing the IDs that were already/not linked. Removing an ID that was not linked together with other real changes saves the rest and lists it under `Nao aplicado (ja estava assim)`.

**Concurrency limit for links:** the API does **not** change the article's `updated_at` when a save only changes links (`client_ids`, `technical_group_ids`, `services_catalogs_item_ids`). So `expected_updated_at` does **not** detect another person's link change: it only catches changes that move `updated_at` (title, body, visibility, publication). A link change made by someone else after your read can be overwritten; `add_*`/`remove_*` shrink this to the millisecond window between the MCP's read and the `PUT`, but do not remove it.

**Returns:** Confirmation with the article ID, title, visibility, tags, updated fields and `Versão anterior: atualizada em <date-time>` (the article's `updated_at` before this update), the linked clients/groups (when the API returns them) and the catalog items, with the same labels as `get_knowledge` (`**Clientes com acesso:**`, `**Grupos de atendentes com acesso:**`, `**Itens de catálogo vinculados:**`). A link list with more than 50 IDs (in `get_knowledge` and here) shows the first 50 followed by `+K (LISTA INCOMPLETA: mostrando 50 de N; para alterar, use add_client_ids/remove_client_ids, nunca client_ids com a lista inteira)` — never rebuild the whole list from that line. When a link was touched (whole list or `add_`/`remove_`), the three link lines appear even if empty (`nenhum`), plus one diff line per touched link: `**Clientes:** +163 · −164`. Includes a notice when a new version was created or when `private: false` zeroed the access bindings.

**Contract validated against the live API (2026-09-01, test org, disposable article created and archived):** `PUT /knowledges/{id}` responds `200`; all 8 updatable field names are accepted (an unknown field returns `400`); a partial update sending only `title` preserves `description`; `knowledge_folder_ids: []`, `title: ""` and `description: ""` each return `422 can't be blank`; `private: false` alone clears `client_ids` and `technical_group_ids`; `private: false` together with non-empty bindings returns `422` (the MCP guard pre-empts this); a non-existent ID returns `404`. The 10-version retention is the only claim that could not be observed (there is no versions endpoint) and is therefore stated conditionally.

**Example:**
```json
{
  "knowledge_id": 4,
  "title": "VPN Setup Guide (revised)",
  "tags": ["VPN", "remote access", "updated"]
}
```

**Example response:**
```
Conhecimento #4 atualizado com sucesso!

**ID:** 4
**Titulo:** VPN Setup Guide (revised)
**Visibilidade:** Privado
**Tags:** VPN, remote access, updated
**Campos alterados:** title, tags
**Versão anterior:** atualizada em 01/06/2026, 09:00:00
```

**Example — release the article to one more client (keeps the others):**
```json
{ "knowledge_id": 120, "add_client_ids": [165] }
```

```
**Conhecimento #120 atualizado com sucesso!**
...
**Campos alterados:** client_ids
**Clientes com acesso:** 163, 164, 165
**Grupos de atendentes com acesso:** 413
**Itens de catálogo vinculados:** 8
**Clientes:** +165
```

### list_contracts
List the organization's contracts (to edit one, use `update_contract`). Returns a Markdown table with 9 columns: ID, name, client, contract type, modality, status (`Ativo`/`Início agendado`/`Pendente de reajuste`/`Expirado`/`Cancelado`, with a `(cancelamento agendado)` suffix when the contract has not ended yet but already has a scheduled cancellation — e.g. `Início agendado (cancelamento agendado)`), expiration date, readjustment date, and total value.

**Contract groups (Shared modality):** a row with `kind: "contract_group"` is a **contract group**, not an individual contract — its ID column renders as `<id> · grupo` (e.g. `5 · grupo`). Contracts and contract groups come from **separate tables with independent IDs**: the same number can appear twice in the listing, once as a plain contract and once as a group. When the current page has at least one group, a footer explains this and points to `get_contract_group` for the group's detail and member contracts. A missing `kind` field (older API/mock) is treated as a plain `"contract"`.

**Known API bug — duplicate rows:** when a contract group has two riders with the same number/version, the API's `GET /contracts` UNION joins both and the row comes back duplicated (reported to the API team). The tool de-duplicates by `kind+id` **within the current page** (keeping the first occurrence) and appends a note when it happens; the `X-Total-Items` count itself can still be inflated by the duplicate, since the tool doesn't recompute it. A duplicate that spans two pages isn't detectable without fetching everything, and is out of scope.

**Note:** Inactive records (`active: false`) **never** appear in this listing, regardless of the `status` filter. Member contracts of a Shared contract group **never** appear as their own row either — only the group row shows up; use `get_contract_group` to see its members. For the detail of an individual contract, use `get_contract` (a contract ID that is a group member returns `404` there — use `get_contract_group` in that case). To discover `contract_type_ids` values, use `list_contract_types` (recommended); `include_details: true` remains a useful alternative, surfacing `client.id`/`contract_type.id` alongside the contract row without an extra round-trip.

**Permissions:** The monetary fields (`rider_tax`, `rider_value`) are only available in the details block when using `include_details: true`, and only for users with the "Visualizar valores dos tickets" permission. Without it, the API returns `"--"` for those fields (rendered as-is). `total_value` is shown in the default table column.

**Parameters (all optional):**
- `include_details` (boolean, default `false`): When `true`, appends a detail block after the table with one line per contract showing `client.id` (useful in `client_ids`), `contract_type.id` (useful in `contract_type_ids`), `duration`, `readjust_duration`, `rider_value`/`rider_tax`, and "Permitir apontar" (`apontamento: Sim/Não`; on a group row the API always returns `null`, since the flag is per member contract, so it shows `apontamento: por membro (use get_contract_group)`). **Not sent to the API — rendering-only.**
- `client_ids` (string, CSV): Filter by clients, IDs separated by commas (e.g. `"982,2,1024"`).
- `contract_type_ids` (string, CSV): Filter by contract types, IDs separated by commas (e.g. `"3,27"`).
- `status` (string, CSV): Filter by status — `actives` (in force; does **not** include a contract that hasn't started yet), `scheduled` (start scheduled: the first rider starts in the future — shown as `Início agendado`), `readjust`, `expired`, separated by commas (e.g. `"actives,expired"`). **Without `status`, the API lists `actives,scheduled`** (in force + start scheduled; API default since 2026-12-16). "Contracts that haven't started yet" → `status: "scheduled"`. Any other value returns `422`, and the hint lists the 4 values.
- `limit` (number, optional): Results per page (default: 20, max: 200). Strictly validated — a non-integer value (e.g. `"abc"`, `0`) raises a validation error instead of silently falling back to the default; values above 200 are clamped.
- `offset` (number, optional): Page number (default: 1).

**Returns:** Markdown table with columns `ID | Nome | Cliente | Tipo | Modalidade | Situação | Expiração | Reajuste | Valor total`. Modality and status are translated to PT-BR (unknown enum values fall back to the raw API value). Text cells from the API (name, client, type) are escaped, so a `|` in a name doesn't break the table. Dates are rendered as ISO `YYYY-MM-DD`. Monetary values are formatted as `R$ 1.234,56` (with thousand separator). Total contract count from `X-Total-Items` header is shown in the pagination footer when available. With `include_details: true`, a `**Detalhes**` section follows the table; when the combined table + details output would exceed the response budget (e.g. `limit: 200` with `include_details: true`), both sections are cut at the same contract, with a continuation line showing the exact `offset`/`limit` to resume. When the requested page comes back empty but the filter has results on other pages (`X-Total-Items > 0`), the tool says so explicitly ("página N está além do fim...") instead of the generic "no contracts found" message.

**Example:**
```json
{
  "client_ids": "44",
  "status": "actives,expired",
  "include_details": true,
  "limit": 10
}
```

**Example response:**
```
| ID | Nome | Cliente | Tipo | Modalidade | Situação | Expiração | Reajuste | Valor total |
|---|---|---|---|---|---|---|---|---|
| 87508 | Contrato de licença de uso | 2V Sistemas | Contrato Tiflux | SaaS/Produto | Ativo | — | 2027-05-25 | R$ 974,30 |
| 5 · grupo | Contrato compartilhado XPTO | Acme Corp | Contrato compartilhado | Compartilhado | Ativo | — | — | R$ 5.000,00 |
| 103 | Contrato Expirado | Initech | Suporte | Horas | Cancelado | 2024-12-31 | 2024-01-01 | R$ 28.963,20 |

> ℹ️ Esta página contém grupo(s) de contrato (linhas "· grupo"). IDs de grupo e de contrato são independentes — o mesmo número pode aparecer duas vezes na lista. Veja o detalhe e os membros de um grupo com `get_contract_group`.
>
> *1 linha(s) duplicada(s) pela API foram omitidas; o total informado pela API pode estar inflado.* (exibido só quando a API devolveu uma linha de grupo duplicada)

**Detalhes**
- **#87508** · cliente ID 2274047 · tipo ID 178 · duracao: — · reajuste a cada 12 meses · adicional: R$ 974,30 (taxa R$ 0,00) · apontamento: Sim
```

### list_contract_types
List the contract types registered in the organization: ID, name, and modality (humanized text, e.g. "Horas", "Compartilhado", "Crédito"). No search parameter — only pagination (`offset`/`limit`). The IDs returned are the ones accepted by the `contract_type_ids` filter of `list_contracts`: use this tool to discover those IDs instead of running `list_contracts` with `include_details: true`.

**Permissions:** Requires "Visualizar contratos" permission.

**Parameters (all optional):**
- `offset` (number): Page number (default: 1).
- `limit` (number): Results per page (default: 20, max: 200).

**Returns:** Markdown table `ID | Nome | Modalidade`. A missing/untranslated `modality` from the API (blueprint has a `rescue ""` fallback) renders as `—` instead of an empty cell. Total count from `X-Total-Items` header shown in the pagination footer when available.

**Example:**
```json
{ "limit": 50 }
```

**Example response:**
```
| ID | Nome | Modalidade |
|---|---|---|
| 1 | Contrato Horas | Horas |
| 2 | Contrato Compartilhado | Compartilhado |
```

### get_contract_group
Get the detail of a contract group (Shared modality) by ID: name, client, contract type, status (`Ativo`/`Inativo`/`Expirado`/`Cancelado`, derived from the expiration date and the record — this endpoint returns `200` even for an inactive or expired group, which `list_contracts` hides; rich output adds a `(faturado)` suffix when the API sends `billed: true`), expiration, duration, automatic renewal, billing configuration (automatic with N days before due date, or batch), consumption reminders (one alert per line with scope, percentages and e-mails when the API sends `consumption_reminders[]`; otherwise the legacy single reminder — see `get_contract`), last rider (number, release/version, due day, monthly credit (`Crédito mensal`), additional monthly value (`Valor adicional mensal`, the API's `tax`), discount, description — same labels as `list_contract_riders`/`get_contract_rider`), and the group's member contracts. For the group's previous riders, use `get_contract_history` with `contract_group_id`.

**Status precedence:** `last_rider.cancelled` → `Cancelado` (defensive — today's view doesn't expose this field, so this only fires if the API starts sending it) > `expiration_date` in the past (America/Sao_Paulo) → `Expirado` > `active: false` → `Inativo` > otherwise `Ativo`.

**Note:** the `contract_group_id` must come from a `· grupo` row of `list_contracts` — contracts and contract groups have **independent IDs**, the same number can exist in both, and a plain contract ID does not work here (404). The last rider shown **can be a cancelled one** (the API takes the highest rider/release regardless of cancellation) — the label is always "Último aditivo" ("last rider"), never "current/active rider".

**Permissions:** requires "Visualizar contratos" + Tickets License. Monetary fields of the rider (`value`, `discount_value`, `tax`) come as `"--"` without the "Visualizar valores dos tickets" permission — same rule as `list_contracts`/`get_contract`.

**Parameters:**
- `contract_group_id` (number, required): ID of the contract group (obtained from a `· grupo` row in `list_contracts`). Must be a positive integer.

**Returns (rich):** header with name and `#id`; client (name + id); contract type (name + id); status; expiration; duration; automatic renewal; billing; consumption reminder; last rider section (number, release, due day, `Crédito mensal` (`value`), `Valor adicional mensal` (`tax`), discount — in `R$` when `discount_type: "currency"`, in `%` when `"percentage"` (or the legacy `"percent"`; the API sends it as a fraction, `0.1` → `10%`, `0.125` → `12,5%`; a masked `"--"` stays as is), raw otherwise — and description); `**Contratos do grupo (N)**` list with `#id name` per member, with a ` (não permite apontar)` suffix on members whose "Permitir apontar" is off (the flag is per member; the group has none of its own) (cut with a "+N membros não exibidos" notice if the group has too many members); technical observations (truncated at 800 chars).

**Returns (compact):** header, client, status, monthly value, and members on a single line (`#1 nome; #2 nome (não permite apontar); ...`), plus the counts line (`Deslocamentos: N · Anexos: N · Avisos: N`). Consumption reminder and technical observations are omitted in compact mode.

**Registration data:** the same three sections as `get_contract` (expiration/readjustment notices, active travel shifts, attachments with temporary links) appear in the rich output after the consumption reminder; the group has no `billing_modality`.

**Errors:** `404` (`error_code 40401`) includes a hint that the ID must come from a `· grupo` row of `list_contracts`. `403` (`40301`/`40304`) includes a hint about the "Visualizar contratos" permission and the Tickets License.

**Example:**
```json
{ "contract_group_id": 5 }
```

### get_contract
Get the detail of an individual contract (not Shared modality) by ID: name, client, contract type (name + modality), status (active/start scheduled/expired/inactive/cancelled/cancellation scheduled, billed, with appointments), **contract start** (`**Início do contrato:**`), expiration, duration, automatic renewal, "Permitir apontar" (whether the contract accepts appointments), permits appointments pending readjustment, billing (automatic with N days before due date, or batch), consumption reminders (one alert per line — see below), technical observations, created/updated timestamps, and the last rider — number, release/version, due day, monthly value, discount, description, closing period, periodicity and billing timing (translated to PT-BR), and, **when present in the payload** (decided by field presence, never by modality), the fields specific to each modality: hour allowance + surplus hour value (Horas/Horas cumulativas), accumulation cycle (Horas cumulativas), ticket allowance + surplus ticket value (Por atendimento), "Valor da hora interna/externa/remota" (Crédito — with the portal labels; in Crédito the rider value is shown as "Crédito mensal" and `tax` as "Valor adicional mensal"), equipment limit + additional equipment value (Livre), and who created the rider. It also shows the registration data that only the contract screen had: expiration/readjustment notices, active travel shifts, attachments and, when it differs from the contract type, the billing modality.

**Start scheduled and contract start:** when the API sends `start_scheduled: true` (the contract's first rider starts in the future), the status is `Início agendado (começa em 2027-02-01)` — the contract has no consumption cycle until then. Precedence: cancelled > cancellation scheduled > expired > inactive > start scheduled > active, except that a contract that has not started and already has a cancellation scheduled reads `Início agendado (começa em 2027-02-01) (cancelamento agendado)` (same label as the `list_contracts` row); without the field (older API) it stays `Ativo`. The `**Início do contrato:**` line is the contract's real start, even after renewals (the `Início` inside the last-rider block is that rider's start): when the last rider is rider 1 version 0, it is its `start_date` (no extra call); otherwise the tool reads `GET /contracts/{id}/histories` (200 per page, up to 5 pages; the API returns newest first) and takes the earliest `start_date` among the current riders — the latest snapshot of each rider/version, deleted riders excluded (same view as `get_contract_history`'s rider summary). With more than 1000 events it also reads the last page (oldest events) and marks the date `(aprox.)` (also in `começa em`). It is also `(aprox.)` when the history has no event for rider 1 version 0 (contract older than the history log): the date is then the first recorded one. Each history page is a single attempt of up to 8 s (no retry), so `get_contract` stays well under the client timeout; if that call fails or times out, the line reads `— (consulte get_contract_history)` and the detail is returned normally. In compact, ` · início <date>` follows the status.

**Note:** a contract that is a **member of a contract group** (Shared modality) returns `404` here even though its ID exists — member contracts are only queried through their group. The error message explains both possibilities (non-existent ID or group member) and points to `get_contract_group`. The `kind` field from `list_contracts` tells you which route to use: `"contract"` → `get_contract`, `"contract_group"` → `get_contract_group`. IDs of contracts and contract groups are independent and can collide. For how much of the contract has been consumed and the balance per billing cycle, use `get_contract_usage`. **SaaS/Produto items:** the last rider's items come one per line under `- Itens:` — `Licença Pro (#881) · qtd 12 · unitário R$ 30,00 · total R$ 360,00` — with the item ID (needed to edit or readjust the item), the unit value with up to 4 decimals, and what changed in the **next** rider (`· no aditivo seguinte: quantidade mudou` / `· removido no aditivo seguinte`). The block is capped at ~6000 chars with `(+N itens não exibidos; o total do aditivo já considera todos)`. This detail only carries the **last** rider — for previous riders (value and start date of each one, including deleted ones), use `get_contract_history`.

**Consumption reminders (multiple alerts):** when the API returns `consumption_reminders[]` (Swagger snapshot 2026-10-22), the "Lembrete de consumo" line becomes `N alerta(s)` followed by one line per alert: scope (`Contrato e deslocamentos` / `Só contrato` / `Só deslocamentos`; unknown scopes are shown raw), percentages (e.g. `30%, 80%`) and e-mails. When the array is missing or empty, the tool falls back to the single legacy `consumption_reminder` field (`Ativo — alerta em X% …` / `Desativado`). Same behavior in `get_contract_group`.

**Registration data** — three sections near the end, in `get_contract` and `get_contract_group` (an empty list shows `nenhum`; a missing array omits the section):
- **Avisos de vencimento e reajuste (N)** (`notifications[]`): one line per recipient, `ana@cliente.com · 2 dias antes · reajuste e vencimento` — `reajuste` = notice before the end of the last rider's validity, `vencimento` = notice before the contract's expiration date; no flag on → `sem aviso ativo`. Not to be confused with the consumption reminder.
- **Deslocamentos ativos (N)** (`shifts[]`, only active ones): `Joinville (#27976) · R$ 100,00 por deslocamento · 2 inclusos por período` — `qtd_per_period` is the quantity included in the period (the surplus is billed at the unit value); `0` → `nenhum incluso`. The value comes `"--"` without "Visualizar valores dos tickets". Capped with a "+N deslocamentos não exibidos" notice.
- **Anexos (N)** (`files[]`): `contrato.pdf (application/pdf, 120 KB)` + URL, with one note: **links are temporary** — ask for the contract again to get a valid link. Capped with a "+N anexos não exibidos" notice.
- **Modalidade de faturamento** (`billing_modality`, `get_contract` only): shown only when it differs from the contract type's modality (`Horas (difere do tipo atual: Crédito)`) or is `null` (`não registrada (contrato legado)`).
- In `compact`, a single line of counts: `Deslocamentos: 1 · Anexos: 0 · Avisos: 1` (no URLs).

**Permissions:** Requires "Visualizar contratos" + Tickets License. Monetary fields of the rider come as `"--"` without the "Visualizar valores dos tickets" permission — the MCP renders what the API returns, without masking on its own.

**Parameters:**
- `contract_id` (number, required): ID of the contract (from a `list_contracts` row without the `· grupo` suffix). Must be a positive integer.

**Returns (rich):** header with name and `#id`; client (name + id); contract type (name + id + modality); status (with extra flags in parentheses when `billed`/`has_appointments`/`readjust` are true); expiration; duration; automatic renewal; `**Permite apontar:** Sim/Não` (`—` when the API doesn't send `allow_appointment`; with `Não`, the contract's riders disappear from `get_ticket_service_types` and `create_appointment` is refused — turn it back on with `update_contract`); permits appointments pending readjustment; billing; consumption reminder; created/updated timestamps; last rider section (number, release, due day, monthly value, discount — `R$` for `discount_type: "currency"`, `%` for `"percentage"` (or the legacy `"percent"`; the API sends it as a fraction, `0.1` → `10%`; a masked `"--"` stays as is), raw otherwise — start date, cancellation date when cancelled, periodicity, billing timing, closing period, per-modality fields listed above, description, who created the rider, and an item list when the rider has `items`); technical observations (truncated at 800 chars).

**Returns (compact):** header, client, status, and monthly value on a single line (with a ` · não permite apontar` suffix only when `allow_appointment` is `false`), plus the counts line of the registration data.

**Errors:** `404` (`error_code 40401`) explains the contract may not exist OR may be a group member, and suggests `get_contract_group`. `403` (`40301`/`40304`) includes a hint about the "Visualizar contratos" permission and the Tickets License.

**Example:**
```json
{ "contract_id": 82657 }
```

### update_contract
Edit an individual contract (`PUT /contracts/{id}`, partial — only the fields you pass are sent): registration fields, **billing settings** and the **current rider**. Reopens the PR #131 decision: since the API documented `rider.*` and the billing fields in this `PUT` (Swagger snapshot 2026-11-25), they are accepted here. The API validates what each modality accepts; the MCP only drops unknown keys.

**`contract_id` or `contract_group_id`.** `contract_id` accepts **only a contract ID** — the ID of a `list_contracts` row with `kind=contract` (no `· grupo` suffix) or the one used in `get_contract`; groups and contracts have **independent numbering** (separate tables), so a group ID in `contract_id` edits the standalone contract that happens to have the same number. For a group, pass `contract_group_id` (`PUT /contract-groups/{id}`, see [Contract groups](#contract-groups-compartilhado--contract_group_id-and-subcontracts)). Member contracts (subcontracts) of a Shared group are refused by the API (`422`, `modality ... (shared) is not supported`) — the message points to `contract_group_id`.

**Which contracts:** **Livre**, **Crédito**, **Horas**, **Horas cumulativas**, **SaaS/Produto** and **Por atendimento** ("Por ticket" in the API) contracts are editable through this `PUT` (and through the `/full` edit); **Compartilhado** groups through `contract_group_id`. Horas cumulativas and Por atendimento have no automatic renewal: `automatic_renewal: true` returns `422` unless it is already stored that way (the message names the modality); the accumulation cycle does not change here (create a new rider). `permit_appointments_readjustment` only exists on Livre and SaaS/Produto.

**Run `preview_contract_billing` first** when changing `rider.due_day`, `automatic_billing` or `billing_days_before`: it shows, without saving, which installments would end up with a due date or billing date in the past.

**ATENÇÃO — billing and `rider` fields change what the client is charged:** the description tells the AI to confirm the values with the user before calling. When the call touches `rider` or a billing field, the tool reads the contract first (`GET /contracts/{id}`, best-effort, no retry and a 5 s timeout — a failed read never blocks the edit) and the response shows the previous value next to the new one (`R$ 2.000,00 (antes: R$ 1.500,00)`). `rider.discount_value` follows the contract's saved `discount_type` (`10%` or `R$ 10,00`, as in `get_contract`); with no type in the response nor in the previous read, the raw number is shown, without a unit.

**Permissions:** "Gerenciar contratos" + Tickets License (client users never have it).

**Parameters:**
- `contract_id` (number, required): contract ID only (`list_contracts` `kind=contract` row, without `· grupo`, or `get_contract`). Never a group ID.
- `allow_appointment` (boolean): "Permitir apontar". `false` blocks new appointments on this contract's riders (they disappear from `get_ticket_service_types` and `create_appointment` returns "Contrato não permite apontamento"); `true` allows again.
- `permit_appointments_readjustment` (boolean): allow appointments while the contract is pending readjustment. Livre and SaaS/Produto only (`422` translated otherwise).
- `automatic_renewal` (boolean): only `false` on Horas cumulativas and Por atendimento.
- `name` (string, up to 255 chars)
- `technical_observations` (string, replaces the current text)
- `automatic_billing` (boolean): automatic billing (`true` requires `billing_days_before`). **With the Asaas integration active in the organization**, turning it on also requires the client's registration to be complete — address (`create_client_address`), CPF/CNPJ and financial e-mail (`update_client` with `social_revenue` / `email_financial`) and the client's Asaas integration (portal only). Otherwise the API answers `422` listing what is missing, and the tool explains how to fix it (same for `create_contract` and `update_contract_full`).
- `billing_days_before` (number 0–28 or `null`): bill N days before the due date.
- `billing_in_batch` (boolean): batch billing.
- `rider` (object): current rider fields — `due_day` (1–28), `description`, `value`, `discount_value`; Horas: `qtd_hours` (> 0), `surplus_hour_value`; Crédito: `tax` ("Valor adicional mensal" — the response labels it that way); Livre: `max_equipments` (integer 0–999,999,999, `null` saves 0) and `additional_equipment_value`; Por atendimento: `qtd_tickets` (integer ≥ 0) and `surplus_ticket_value`. Crédito hour values (`internal_value`, `external_value`, `remote_value`) are **not** editable here — use `update_contract_rider` (last rider, without appointments) or `create_contract_rider`. `due_day` and `description` work even on a billed rider; the values do not (to change values from a date on, create a new rider with `create_contract_rider`). Unknown keys inside `rider` are dropped. On **SaaS/Produto**, `rider` only takes `due_day` and `description` (the API answers `400 found unpermitted parameter: :value` for a value field, and the tool says to change the items with `update_contract_rider` or `create_contract_rider`).

Any other argument (e.g. top-level `value`, `organization_id`) is ignored and never sent. A cancelled contract with a past date only accepts the billing fields (no `rider`); an expired contract cannot change `automatic_renewal`, `allow_appointment` or the rider values.

**Local checks (no request):** no field to update; `name` empty or over 255 chars; non-boolean flags; `billing_days_before` outside 0–28; `rider` field out of range (e.g. `due_day` 31, `qtd_hours` 0).

**Errors:** `422` come as `42202` (or `42201` from the body validators), mapped by `detail`: Shared group member and unsupported modality (only a Compartilhado ID reaches it; both point to `contract_group_id`), automatic renewal on Horas cumulativas / Por atendimento, percentage discount on Livre (send the fraction, `0.1` = 10%), incomplete client registration for automatic billing (with a **Como resolver** listing only the action for each missing item: `create_client_address`, `update_client` with `social_revenue` / `email_financial`, or the portal for the Asaas integration), cancelled contract, inactive contract, contract without an active rider, `billing_days_before` required with automatic billing, rider already billed (→ `create_contract_rider`), `qtd_hours` not greater than zero; any other field error is listed with the field name. `403` mentions "Gerenciar contratos" and that the API also answers `403` for a contract of another organization; `404` suggests `list_contracts`.

**Returns:** contract (ID + name), each changed field with its new value (as returned by the API; rider fields from `last_rider` when present, values in R$), "Atualizado em", a hint to check the next installments when due date/billing changed, and a reminder that **each changed field writes a line in the contract history** (`get_contract_history`, description prefixed with `[API]`).

**Example:**
```json
{ "contract_id": 82657, "rider": { "due_day": 15 }, "automatic_billing": true, "billing_days_before": 5 }
```

### list_consumption_reminders
List the consumption reminders of a contract (`contract_id`) or of a Shared contract group (`contract_group_id`) — pass exactly one. Each reminder shows its ID, scope (`Só contrato` / `Só deslocamentos` / `Contrato e deslocamentos`), the consumption percentages that trigger the e-mail and the e-mails notified, oldest first (max 10 per owner, no pagination). A reminder only fires when it has at least one percentage **and** one e-mail. A member contract of a group has no reminders of its own (`404`): use the group.

**Permissions:** "Visualizar contratos" + Tickets License.

**Example:**
```json
{ "contract_id": 82657 }
```

**Example response:**
```
**Lembretes de consumo do contrato #82657 (2)**

- #13 · Contrato e deslocamentos — alerta em 50%, 120% de consumo; e-mails: gestor@cliente.com
- #14 · Só contrato — alerta em 90% de consumo; e-mails: —
```

### create_consumption_reminder
Create a consumption reminder on a contract (`contract_id`) or a Shared contract group (`contract_group_id`) — pass exactly one.

**Parameters:**
- `percentages` (integer[]): consumption percentages that trigger the e-mail — integers from 1 to 999, no repeats, up to 10 (above 100 warns about surplus). Numeric strings (`"50"`) are converted; anything else (e.g. `12.5`) is rejected locally.
- `emails` (string[]): recipients. The API trims, lowercases and de-duplicates them; the summary shows what the API stored. A blank or whitespace-only entry (`[" "]`, `""`) is rejected locally instead of being dropped.
- `alert_scope` (string): `contract_only` (default), `shifts_only` or `contract_and_shifts`. Travel shifts only apply to Horas, Por atendimento and Horas cumulativas contracts — Crédito contracts and groups only accept `contract_only`.

At least one percentage or e-mail is required, but the reminder only fires with both (the summary warns when one is missing). Percentages already exceeded in the current cycle don't fire retroactively — they apply from the next cycle.

**Rules enforced by the API (mapped from `422 detail.base`):** up to 10 reminders per owner; travel-shift scope only in Horas/Por atendimento/Horas cumulativas; the owner must be a consumption contract (Crédito, Horas, Por atendimento, Horas cumulativas) or a Shared group — Livre and SaaS/Produto have no consumption and don't accept reminders (translated `422`). Several errors can come together and all are shown. `404` covers a missing owner, a group member (the reminder lives in the group) and a reminder of another owner. `403` mentions "Gerenciar contratos".

The body only carries `percentages`/`emails`/`alert_scope` — the API rejects any other key with `400`.

**Permissions:** "Gerenciar contratos" + Tickets License.

**Example:**
```json
{ "contract_id": 82657, "percentages": [50, 80], "emails": ["gestor@cliente.com"] }
```

**Returns:** the first line carries the ID of the new reminder and its owner (`**✅ Lembrete de consumo #13 criado com sucesso no contrato #82657!**`), followed by the owner and the reminder as stored by the API (scope, percentages, e-mails). Use that ID in `update_consumption_reminder`. Without exactly one owner (`contract_id` or `contract_group_id`), the tool answers with `Problema` / `Como resolver` (pointing to `list_contracts`) and calls nothing.

**New in v2.69.0:** the success message starts with the reminder ID, in the same shape as the other `create_*` tools: `**✅ Lembrete de consumo #13 criado com sucesso no contrato #82657!**` (before: `**✅ Lembrete de consumo criado no contrato #82657**`). When the API returns no ID, the line has no `#<id>`.

### update_consumption_reminder
Update a consumption reminder of a contract (`contract_id`) or group (`contract_group_id`) — exactly one owner, plus `reminder_id` (from `list_consumption_reminders`). Partial: only the fields you pass change, and **lists replace the current ones** (to add an e-mail, send the full list). Same fields and validation as `create_consumption_reminder`; with none of the three fields, the tool returns a local error without calling the API.

**No delete in the API:** to turn a reminder off, send `percentages: []` or `emails: []` — it stays saved but never fires (the summary says so). Only the literal empty list does this: blank entries (`[" "]`, `""`) are rejected locally so recipients are never wiped by accident.

**Permissions:** "Gerenciar contratos" + Tickets License.

**Example:**
```json
{ "contract_id": 82657, "reminder_id": 13, "emails": [] }
```

### get_contract_usage
Get the consumption and balance per billing cycle of an individual contract (not a group) by ID: up to 3 cycles (most recent first, started on or before `base_date`), with contracted/used/balance/% used/surplus in the modality's unit — hours for Horas/Horas cumulativas, R$ for Crédito, ticket count for Por atendimento. New endpoint (`GET /contracts/{id}/usage`, added 2026-10-06).

**Year history (v2.81.0):** each call returns up to 3 cycles. For the year (or any period longer than 3 cycles), call first with `base_date` on the last day of the period, then again with `base_date` one day before the start of the oldest cycle returned (oldest cycle starts 2026-03-01 → `base_date` 2026-02-28; on the start date itself that cycle comes back again), and repeat until the period is covered.

**No cycle of consumption:** contracts in Livre, SaaS/Produto, and Compartilhado (group) modalities never have a billing cycle — the tool says so explicitly (`cycles: []` with a modality-specific message) instead of returning an empty list silently. For other modalities, an empty `cycles` list happens when the contract has a scheduled start (hasn't started yet), is expired, pending readjustment, cancelled, has no rider, or `base_date` is past the contract's validity — the tool lists these causes and suggests `get_contract` or an earlier `base_date`.

**Note:** does **not** work for a contract **group** (there is no `/contract-groups/{id}/usage` in the API v2 — use `get_contract_group` for the group's detail instead) nor for a free date range (only a single `base_date`, a point in time). A contract ID that is a group member returns `404` here, same caveat as `get_contract`.

**Permissions:** requires "Visualizar contratos" (atendente) or "Visualizar contrato" (usuário-cliente) + Tickets License. In Crédito contracts, `surplus` is masked (`"--"`) without "Visualizar valores dos tickets" (atendente) / "Visualizar informações de valorização" (usuário-cliente); `contracted`/`used`/`balance`/`percent_used` are masked too, but **only in Crédito** — these are plain numbers (hours, ticket counts) in every other modality, so there's nothing to mask.

**Parameters:**
- `contract_id` (number, required): ID of the individual contract (not a group). Must be a positive integer.
- `base_date` (string, optional): `YYYY-MM-DD`. Default is today (or tomorrow, when today is day 1 of the month). The returned cycles are the ones started on or before this date — not a free interval.

**Returns (rich):** header with contract name, `#id`, modality, `base_date` (or "hoje"), and the last consumption-reminder date when present; one `### Ciclo <previous_billing_date> → <billing_date> (aberto|fechado · <período>)` section per cycle (with a `(cancelado)` suffix when the cycle's rider was cancelled), each with Contratado/Usado/Saldo/% usado/Excedente, then the travel shifts (Horas, Horas cumulativas and Por atendimento; omitted when `null` — always `null` in Crédito): `- Deslocamentos: <used> de <included> inclusos` followed by one item per shift (`  - Centro: 2 de 4`, with ` (inativo)` for an inactive shift and ` (excedeu N)` when used exceeds included; up to 20 shifts per cycle, then `  - … +N deslocamentos`). Used = appointments of **all** the contract's riders within the cycle window (same basis as the hours and the web "Gráfico de Consumo do Contrato"); included = each shift's quantity per period; inactive shifts only appear when they were used in the cycle. With an older API payload (only `used_shifts`), the line stays `- Deslocamentos usados: N`; and, in Crédito only, Atendimento externo/remoto/interno in `h:mm` (converted from minutes). A note is added when the modality is Horas cumulativas (contracted includes previous cycles' accumulated credit) and when an open cycle shows a negative balance with `surplus: "0.00"` (the surplus only counts reviewed tickets yet — the final value comes out at closing).

**Returns (compact):** one line per cycle (`<início>→<fim> (aberto|fechado): usado X de Y (P%) · saldo S · excedente E`, plus ` · deslocamentos <used> de <included>` at the end when the API sends `included_shifts`), no sections, no attendance breakdown.

**Errors:** `404` (`error_code 40401`) uses the same text as `get_contract` (non-existent ID or group member) plus a note that there is no group-level consumption endpoint in the API v2. `422` (`42201`) shows the `detail.base_date` message. `403` (`40304`) is the license hint; `403` (`40301`) cites both permissions (atendente/usuário-cliente).

**Example:**
```json
{ "contract_id": 82657, "base_date": "2026-10-06" }
```

**Example response (rich, Horas modality):**
```
## Consumo — Contrato Horas Teste (#82657)

**Modalidade:** Horas
**Data-base:** 2026-10-06

### Ciclo 2026-10-01 → 2026-10-31 (aberto · Mensal)
- Contratado: 30,00 h
- Usado: 0,03 h
- Saldo: 29,97 h
- % usado: 0,11%
- Excedente: R$ 0,00
- Deslocamentos usados: 1
```

### get_contract_history
Get the rider (aditivo) history of an individual contract (`contract_id`) **or** of a contract group (`contract_group_id`) — pass exactly one of the two (the `· grupo` marker in `list_contracts` tells which). Use it whenever you need the value or start date of riders **before** the current one: `get_contract`, `get_contract_group` and `list_contracts` only expose the **last** rider. New endpoints (`GET /contracts/{id}/histories`, `GET /contract-groups/{id}/histories`, Swagger snapshot 2026-10-22).

The tool reads the **whole** history (pages of 200, up to 5 pages = the 1000 most recent events; above that, a notice says the summary only covers those 1000 events; if the API sends no `X-Total-Items` and 5 full pages were read, a notice says the history may have more events) and returns:
1. **"Aditivos registrados"** — one row per rider number + release, built by walking the events in chronological order: events with status 0/1/3/4 record the latest snapshot (start date, value, discount), status 2 marks the rider as **excluído** (deleted), and a later event with the same number **reopens** it as "registrado" (rider numbers can be reused). Columns: Nº, Versão, Início, Valor, Desconto (R$ or %), Situação (`registrado`/`excluído`), Último evento (date) and Autor. The summary has its own cap (~15k chars, rich and compact): above it, the highest numbers/releases are left out with a `+N aditivos não exibidos no resumo` notice pointing to the timeline (`events_limit` up to 200) and to `get_contract`/`get_contract_group` for the current rider.
2. **"Eventos"** — timeline from newest to oldest, cut at `events_limit` and at the response budget (~40k chars; the summary always comes first, within its own cap). Each event shows date/time, type (`Aditivo criado` = 0, `Aditivo alterado` = 1, `Aditivo excluído` = 2 (no value), `Contrato criado` = 3, `Aditivo editado` = 4 (edit via API); unknown → `Status N`), rider number/release, start date, value, discount, description (truncated at 300 chars) and author. A `+N eventos não exibidos` notice says how many were left out.

**Caveats (also in the response footer):** the history is an event trail, not the record — it does **not** carry the rider's end of validity, duration or modality fields (hour allowance, surplus hour value); the tool never infers them (use `get_contract`/`get_contract_group` for the current rider). Events created through the API v2 have the `[API] ` prefix in the description. Riders older than the history log may have no event at all. Without the "Visualizar valores dos tickets" permission, `value`/`discount_value` come as `"--"`.

**Permissions:** requires "Visualizar contratos" (or "Visualizar contrato" for client users) + Tickets License.

**Parameters:**
- `contract_id` (number, optional): ID of an individual contract (a `list_contracts` row without `· grupo`). Positive integer.
- `contract_group_id` (number, optional): ID of a contract group (a `· grupo` row). Positive integer.
- `events_limit` (number, optional): how many events to show in the timeline, 1–200 (default 20; above 200 is clamped to 200; non-integer or < 1 is a validation error). Does not affect the summary.

Passing both IDs, or none, is a local validation error (no API call).

**Returns (compact):** header (`**Histórico — contrato #N** · X eventos`) and one short line per rider (`nº N vR · início · valor · situação`), no timeline.

**Errors:** `404` with `contract_id` uses the same text as `get_contract` (non-existent ID **or** group member — use `contract_group_id`); `404` with `contract_group_id` uses the same text as `get_contract_group` (the ID must come from a `· grupo` row). `403` (`40304`) is the license hint; `403` (`40301`) cites "Visualizar contratos". An empty history returns "Nenhum evento registrado" (not an error).

**Example:**
```json
{ "contract_id": 71909, "events_limit": 5 }
```

**Example response (rich, trimmed):**
```
## Histórico de aditivos — contrato #71909

**Eventos registrados:** 21

### Aditivos registrados (8)

| Nº | Versão | Início | Valor | Desconto | Situação | Último evento | Autor |
|---|---|---|---|---|---|---|---|
| 1 | 0 | 2024-01-01 | R$ 100,00 | — | registrado | 17/02/2025, 08:52:02 | Fulano |
| 4 | 0 | 2024-04-01 | R$ 100,00 | — | excluído | 08/10/2026, 13:38:01 | Ciclano |
| 5 | 0 | 2024-05-01 | R$ 110,00 | — | excluído | 18/06/2026, 07:40:24 | Beltrano |

### Eventos (do mais recente para o mais antigo)

- 08/10/2026, 13:38:01 · **Aditivo excluído** · nº 4 v0 · por Ciclano
- 08/10/2026, 13:37:39 · **Aditivo criado** · nº 4 v0 · início 2024-04-01 · valor R$ 100,00 · teste · por Ciclano
```

### list_contract_readjustments
Contract readjustment board (read-only): lists contracts **and** contract groups whose current rider ends by the end of the month of `date`, with that rider's values — the base for the readjustment calculation. Use it for questions like "which contracts are due for readjustment by November, and with what base value?". New endpoint (`GET /contracts/readjustments`, Swagger snapshot 2026-10-22).

**Permissions:** requires **"Faturar serviços avulsos e contratos"** (role `billing` — the **same** permission as `get_billings_history`, *not* "Visualizar contratos") + Tickets License. It scans the whole organization (no client or technical-group scoping). The `403` message says exactly that. Monetary fields come as `"--"` without "Visualizar valores dos tickets".

**Parameters:**
- `date` (string, **required**): `YYYY-MM-DD` (e.g. `"2026-11-30"`). Validated locally with the same format the API requires — `2027-04`, `20270430` and non-existent dates like `2027-02-30` fail without calling the API.
- `client_ids` (string, optional): comma-separated integer client IDs (e.g. `"982,2"`); anything else is a local validation error.
- `contract_type_id` (number, optional): one contract type ID (from `list_contract_types`).
- `offset` / `limit` (number, optional): page (1-based) and page size, 1–200 (default 20; above 200 clamped).

**Returns (rich):** table with ID (`<id> · grupo` when `kind: "contract_group"`, same convention as `list_contracts`), Nome, Cliente, Tipo (`Nome (#id)` — the contract type ID, also present on group rows, leads to `list_contract_types` and to the `contract_type_id` filter; only the name when the payload has no `id`), Modalidade (raw text as the API returns it, e.g. `Hours`, `Saas/Product` — this endpoint returns a translated label, not the numeric enum of `list_contracts`), Fim do aditivo (`rider.cancel_date`), Valor and Valor adicional (`tax`, the portal's "Valor adicional mensal") — plus an Expiração column **only when** some row on the page has `expiration_date`. Then a **"Detalhes do aditivo"** block per row with only the modality fields that are **non-zero** (hora excedente, atendimento excedente, valor da hora externa/interna/remota, equipamento adicional), the rider's items (`items[]`, SaaS/Produto: `Licença Pro #881 (qtd 12 · unitário R$ 30,00 · total R$ 360,00)` — the item ID and the exact unit value, up to 4 decimals, are what `readjust_contracts` needs in `contracts[].items`) and, for groups, the member contracts (`contracts[]`); long item/member lists are cut with a `+N não exibidos` notice. Table and detail block are cut **at the same row** when the response exceeds ~40k chars, with an exact `offset`/`limit` continuation line. Pagination uses `X-Total-Items`; a page past the end says which page is the last.

**Returns (compact):** only the table.

**Errors:** `403` (`40301`) → permission "Faturar serviços avulsos e contratos"; `403` (`40304`) → license; `422` (`42201`) is relayed with the API `detail` (e.g. `limit` above 200, blank `date`).

**Example:**
```json
{ "date": "2026-11-30", "client_ids": "845981", "limit": 50 }
```

### Contracts (Livre, Crédito, Hours, SaaS/Produto, Por atendimento, Compartilhado) — create, riders, notices, shifts, files, subcontracts (24 tools)

Tools for **Crédito**, **Horas**, **Horas cumulativas** (modality 6, called "Horas acumuladas" in the API docs — the portal says "Horas cumulativas") **SaaS/Produto**, **Livre** and **Por atendimento** ("Por ticket" in the API) contracts, matching what the contract screen does (API PR delivered with the Swagger snapshot 2026-11-25; Horas cumulativas and the rider delete by ID arrived in the snapshot 2026-11-30; Crédito in the snapshot 2026-12-01; SaaS/Produto items in the snapshot 2026-12-09; Livre and Por atendimento in production since 2026-12-03). **The MCP writes to these six modalities** through `contract_id`, and to **Compartilhado** (contract groups) through `contract_group_id` — see [Contract groups (Compartilhado)](#contract-groups-compartilhado--contract_group_id-and-subcontracts) below. A Compartilhado ID sent to a `/contracts` route still answers `422 modality ... is not supported`, now translated to "informe `contract_group_id` em vez de `contract_id`". All rider/notice/shift/file/cancel/delete/preview/readjust tools were checked live on a SaaS/Produto contract (2026-12-09) and on a Livre and a Por atendimento contract (2026-12-14), shifts included.

**SaaS/Produto:** the rider has no typed value — it has a list of **items** (`name`, `qtd`, unit `value`), and the rider value is the sum of `qtd × value` ("Valor mensal … (soma dos itens)"). Item rules checked locally before calling the API (each one saves a `422` round trip): at least 1 item; `name` trimmed, not empty, up to 255 chars, not repeated in the list (case and edge spaces ignored); `qtd` integer 0–2147483647; `value` ≥ 0 with up to 4 decimals; `id` (optional) positive integer, not repeated. `value` together with `items` is refused (no modality takes both). The closing cycle is always 1 and the start keeps the day sent (1–28). Where each tool takes the items:

| Tool | Field | Meaning |
|---|---|---|
| `create_contract` | `rider.items` | required on SaaS/Produto, instead of `rider.value` |
| `update_contract_full` | `rider.items` + `remove_item_ids` | **complete** list (with `id` = keep/update, without = create) |
| `create_contract_rider` | `items` | complete list of the new rider; without it, the API copies the last rider's items; `id` points to an item of the last rider |
| `update_contract_rider` | `items` + `remove_item_ids` | complete list of the last rider; on SaaS/Produto only `items`, `discount_value` and `description` |
| `readjust_contracts` | `contracts[].items` | required on SaaS/Produto: **exactly** the last rider's items (`id`, `qtd`, `value`), copied from `list_contract_readjustments`; with `percentage`, the API readjusts each unit value (4 decimals); do not send `value` |

**No silent item removal:** on edits (`update_contract_full`, `update_contract_rider`) the API **removes** every stored item missing from the list. With `items`, the MCP reads the current rider first (`GET /contracts/{id}` or `GET /contracts/{contract_id}/riders/{id}` — only when `items` is sent) and, when a stored item is missing and its ID is not in `remove_item_ids`, **nothing is saved** and the response lists the items that would be removed:
```
⚠️ Nada foi gravado. A lista de itens não traz 2 itens do aditivo atual, e a API os removeria:
- #881 Licença Básica · qtd 5 · unitário R$ 30,00
- #882 Suporte Premium · qtd 1 · unitário R$ 200,00
Para manter, reenvie esses itens com o id. Para remover, informe remove_item_ids: [881, 882].
```
A `remove_item_ids` ID that is not in the rider is refused, and so is an ID both in `items` and in `remove_item_ids`. If the rider read has no `items` (not a SaaS/Produto contract), the edit is refused locally: on the rider routes the API ignores `items` silently (`200`, nothing changed). `create_contract_rider` has no read: when `items` is sent and the created rider comes back without items, the response warns that the list was ignored. To "add 2 licenses", read the items (`get_contract` / `get_contract_rider`), change the quantity and send the complete list with the IDs.

**Items errors** (the API always answers in English; the `Código`/`Mensagem` lines stay and a Portuguese hint goes below): `items` "It is required to contain at least 1 registered item"; "There is already an item with this name in the rider"; `items.N.id` "is invalid" (the ID does not belong to the rider being edited, or to the last rider on a new rider); `400 found unpermitted parameter: :items` (only SaaS/Produto takes `items`) and `:value` (SaaS/Produto takes `items`, not `value`); `closing_period` "is not included in the list" (always 1 on SaaS/Produto); "Billing has to be a complete period"; "Discount value cannot be greater than contract value" (the discount is checked against the sum of the items). On `readjust_contracts`, the reason of each non-readjusted contract comes as `field: message` with a hint for the items reasons (`items: is invalid` → send exactly the last rider's items, each once).

**Changed fields:** the API writes a rider's `changed_fields` on the **previous** rider (which becomes history), so the riders show them as **"Mudou no aditivo seguinte:"** (`valor`, `dia de vencimento`, `fim da vigência`, `início`; unknown keys raw) — for every modality. Items do the same per item (`· no aditivo seguinte: quantidade e valor mudaram`, `· removido no aditivo seguinte`).

**Livre:** `rider.billing` is **required** on create (`0` = prepaid, `1` = postpaid — the API has no default here; the `422 billing: can't be blank` is translated); the closing cycle is always 1; the start keeps the day sent (1–28). Optional `max_equipments` ("Máx. de equipamentos", integer 0–999,999,999, `null` saves 0) and `additional_equipment_value` ("Valor por equipamento adicional", ≥ 0). The discount follows the type stored on the contract (R$ or %); on a percentage discount, `discount_value` is the fraction (`0.1` = 10%) and the API's `422` ("Percentage discount must be a fraction between 0 and 1") is translated. `permit_appointments_readjustment` is accepted on create/full/`update_contract` (Livre and SaaS/Produto only). Livre has no consumption cycle (no consumption reminders).

**Por atendimento:** `rider.qtd_tickets` ("Franquia de atendimentos", integer ≥ 0) and `rider.surplus_ticket_value` ("Valor do atendimento excedente", ≥ 0) are **required** on create (translated `422`); billing is postpaid only (`billing: 0` → translated `422`); the start is always day 1 of the month; no automatic renewal. Batch readjustment requires `value` + `surplus_ticket_value` (the allowance is copied); on Livre, `value` + `additional_equipment_value` (the equipment limit is copied); with `percentage`, both values are readjusted.

Fields of another modality answer `400 found unpermitted parameter` (nothing saved) and the tool says which modality takes them: `max_equipments`/`additional_equipment_value` → Livre; `qtd_tickets`/`surplus_ticket_value` → Por atendimento; `qtd_hours`/`surplus_hour_value` → Horas and Horas cumulativas; `tax` and hour values → Crédito; `permit_appointments_readjustment` → Livre and SaaS/Produto.

**Crédito:** the rider takes `tax` ("Valor adicional mensal", optional — empty saves 0) and the hour values `internal_value`, `external_value`, `remote_value` ("Valor da hora interna/externa/remota", **required** by the API on create, ≥ 0); `value` is the monthly credit ("Crédito mensal"). `qtd_hours`/`surplus_hour_value` belong to Horas/Horas cumulativas only. A Crédito contract or rider always starts on **day 1** of the given month (create, `during_contract`, `due_date_new`), the full edit ignores `rider.start_date`, billing is postpaid only, and an hour value **cannot change on a rider that already has appointments** (the old appointments would be recalculated — the `422` points to `create_contract_rider`). Batch readjustment of Crédito readjusts `value`, `tax` and the three hour values. Riders are shown with the portal labels. The MCP does not require the per-modality fields locally (it does not know the modality of `contract_type_id` without an extra read): the API refuses field by field and the `422` is listed with the field name.

**Horas cumulativas:** the rider takes `accumulation_cycle` — how many closing cycles the unused hours stay valid as credit (integer 1–120, at most the readjustment cycle divided by the closing cycle). It is **required** on `create_contract`/`update_contract_full` for this modality, accepted on the three `create_contract_rider` types (the only way to change it) and **not** accepted by `update_contract_rider`/`update_contract`. The modality has no automatic renewal (`automatic_renewal: true` → `422`, translated). Riders show "Ciclo de acúmulo de horas" when the field is present. The MCP does **not** replicate this rule: when the API releases other modalities, the tools start working without a release. Common `422`s (cancelled, inactive, expired contract, no active rider, invalid `contract_type_id`) are translated to actionable messages; a `404` on rider/file/PDF/preview reads means the contract does not exist, is **inactive**, or is a **member of a Shared group** (query it through `get_contract_group`).

**Permissions:** reads (riders, PDF, files) need "Visualizar contratos" or "Gerenciar contratos"; writes need "Gerenciar contratos"; all need the Tickets License. Exceptions: `create_contract_shift` accepts "Gerenciar contratos" (clients of the agent's technical group) **or** "Gerenciar deslocamentos", while `update_contract_shift`/`delete_contract_shift` require **only** "Gerenciar deslocamentos"; `readjust_contracts` needs "Faturar serviços avulsos e contratos" or "Gerenciar contratos". Destructive tools say "ATENÇÃO — confirme com o usuário antes de chamar" in their description.

**No automatic retry on writes:** every contract write (create, edit — including `update_contract` —, cancel, delete, riders, notices, shifts, files, readjustments) is sent **once**. On a timeout or network error the tool says the result is **uncertain** and asks to check the current state before trying again, instead of repeating the write blindly. This includes `429` (rate limit): the write is not repeated automatically either — the tool says **nothing was saved** and that it is safe to try again after a few seconds. `preview_contract_billing` is also sent once, for consistency; only reads (`GET`) keep the automatic retry. `preview_contract_billing` writes nothing, but the API requires "Gerenciar contratos" for it.

**Not supported:** uploading a contract file (`POST /contracts/{contract_id}/files`) — use the portal (tracked in the attachments-by-URL spec).

#### Contract groups (Compartilhado) — `contract_group_id` and subcontracts

Since 2026-12-16 the API v2 writes contract groups through their own routes (`/contract-groups`, 21 routes). The contract tools accept **exactly one** of `contract_id` and `contract_group_id` (the `· grupo` row of `list_contracts`); `contract_id` left the schema's `required` but is still required at runtime when there is no `contract_group_id`, so old calls behave exactly as before. Both or neither → validation error with the `· grupo` hint.

**Money rule of the group:** monthly credit (`value`), monthly additional value (`tax`) and discount live on the group and are **mirrored** to every subcontract; only the hour values (`internal_value`, `external_value`, `remote_value`) are per subcontract. The group rider always starts on day 1 of the month, and the group discount is always in R$ (percentage → `422`, translated).

| Tool | Group route | What changes for the group |
|---|---|---|
| `list_contract_riders` | `GET /contract-groups/{id}/riders` | No pagination; monthly credit, discount and monthly additional value per rider |
| `get_contract_rider` | `GET …/riders/{rider_id}` | Subcontract table (name, Permitir apontar, 3 hour values; `"--"` without the values permission; capped with "+N subcontratos não exibidos"), also in compact |
| `get_contract_rider_pdf` | `GET …/riders/{rider_id}/pdf` | Resource URI `tiflux://contract-groups/{id}/riders/{rider_id}.pdf` |
| `create_contract_rider` | `POST …/riders` | `value`, `tax`, `discount_value` (R$), `description`, cycles and `subcontracts: [{id, internal_value?, external_value?, remote_value?}]` (sent as `contracts`); a subcontract left out keeps its hour values. `items`, `qtd_hours`, `surplus_hour_value`, `accumulation_cycle`, Livre/Por atendimento fields and hour values at the root are refused locally (the API would ignore them silently); an item without `id` points to `create_contract_subcontract`. The output says the start was moved to day 1 |
| `update_contract_rider` | `PUT …/riders/{rider_id}` | `value`, `tax`, `discount_value`, `description`, `subcontracts: [{id, name?, hour values?}]`. The API only rewrites the listed subcontracts, so the MCP reads the rider first and **sends every subcontract of the rider** (missing ones with just `id`), so the new group value reaches all of them. No `deleted`, no item without `id` (use the subcontract tools) |
| `delete_contract_rider` | — (not supported) | Refused locally, no API call: the API only offers `DELETE …/riders/last` (no ID), which deletes whatever is the last rider at that moment — a rider created in between, or a repeated call, would delete a rider nobody confirmed. Deleting a group rider (or undoing a group cancellation) is done in the TiFlux portal until the API offers a delete by ID |
| `create_contract` | `POST /contract-groups` | Chosen by the presence of `subcontracts: [{name, allow_appointment?, internal_value, external_value, remote_value}]` (at least 1); without it, `POST /contracts` as before. `permit_appointments_readjustment` and other modalities' rider fields are refused. Output reuses the `get_contract_group` formatter |
| `update_contract` | `PUT /contract-groups/{id}` | `name`, `automatic_renewal`, `billing_in_batch`, `automatic_billing`, `billing_days_before`, `technical_observations`, `rider{due_day, description}`. `allow_appointment` is refused (per subcontract: `update_contract_subcontract`), as are `permit_appointments_readjustment` and other `rider` keys. Explicit `contract_group_id` removes the group × contract ID collision (BL-036) |
| `update_contract_full` | `PUT /contract-groups/{id}/full` | Fields of the group create; `subcontracts` is the **complete** list (with `id` edits, without creates). The API **deletes** an active subcontract left out, so the MCP reads the group first and saves nothing when one is missing, listing it; to delete on purpose, pass `remove_subcontract_ids` |
| `cancel_contract` | `POST /contract-groups/{id}/cancel` | Output says every subcontract of the current rider was cancelled too. Undoing a group cancellation is **not** possible through the MCP (only in the TiFlux portal), so the description asks to confirm the date first |
| `delete_contract` | `DELETE /contract-groups/{id}` | Reads the group first (echoes name and client) |
| `preview_contract_billing` | `POST /contract-groups/{id}/billing-preview` | Same response |
| `readjust_contracts` | `POST /contract-groups/readjustments` | `contract_groups: [{id, rider_id, value?, tax?, subcontracts?}]`. The API requires **all** active subcontracts: the MCP reads each pending rider (4 at a time) and, with `percentage`, fills `value`, `tax`, missing subcontracts and hour values with the current values (the API applies the percentage); without `percentage`, it refuses listing what is missing. `contracts` + `contract_groups` in one call = 2 requests, one summary |
| `create/update/delete_contract_notification`, `create/update/delete_contract_shift`, `list/get/delete_contract_file` | `…/notifications`, `…/shifts`, `…/files` | Route only (file upload is still out) |

Group `422`s are translated, keeping the `Mensagem:` line: `contracts[N].campo` becomes "subcontrato #id (nome) — campo" (the MCP knows whether `N` is a position or a contract ID by the route), plus "Only the last rider can be edited", "This rider already has billings.", "has appointments in this rider…", "is not a contract of this contract group", "Full edit is only allowed…", "Could not remove … only existing contract", "Contract group empty", "Can't register contract with name duplicate" and "must list every active contract of the group".

#### create_contract_subcontract
Add a subcontract to a contract group (`POST /contract-groups/{contract_group_id}/contracts`). Required: `contract_group_id`, `name` (not repeated among the group's active subcontracts) and the 3 hour values `internal_value`, `external_value`, `remote_value` (≥ 0, refused locally when missing); `allow_appointment` defaults to `true`. It joins the group's current rider starting on day 1 of the month. The response is the group (`get_contract_group` formatter) with the new subcontract.
```json
{ "contract_group_id": 4142, "name": "Filial RJ", "internal_value": 150, "external_value": 200, "remote_value": 120 }
```

#### update_contract_subcontract
Turn "Permitir apontar" on/off for a subcontract (`PUT /contract-groups/{contract_group_id}/contracts/{id}`). **Only `allow_appointment`** (required): the API would silently ignore `name` and hour values, so the MCP refuses them and points to `update_contract_rider` with `subcontracts`. Inactive (removed) subcontract → `422`, translated.
```json
{ "contract_group_id": 4142, "subcontract_id": 502, "allow_appointment": false }
```

#### delete_contract_subcontract
Remove a subcontract from a group (`DELETE /contract-groups/{contract_group_id}/contracts/{id}` → `204`). It is **cancelled with today's date**, not deleted — the output says "cancelado em DD/MM/AAAA"; history and existing appointments stay. The last active subcontract is refused (use `cancel_contract` with `contract_group_id`). The `delete_` prefix marks it as destructive for AI assistants: confirm with the user first.
```json
{ "contract_group_id": 4142, "subcontract_id": 503 }
```

#### list_contract_riders
List a contract's riders in number/version order (1.0, 1.1, 2.0…): ID, period (start → end, or the cancellation date on the cancellation rider), monthly value, discount, hours per closing cycle and surplus hour value (Horas), "Crédito mensal", "valor adicional mensal" and "valor da hora interna/externa/remota" (Crédito), `até N equipamentos · equipamento adicional R$` (Livre; `N equip.` in compact), `franquia N atendimentos · atendimento excedente R$` (Por atendimento; `N atend.` in compact) or `N itens` (SaaS/Produto, value "(soma dos itens)"), and due day; description truncated. No pagination in the API: the output is capped at ~40k chars, and above 50 riders it switches to compact automatically.
```json
{ "contract_id": 123 }
```

#### get_contract_rider
Rider detail: period, values (Crédito: "Crédito mensal", "Valor adicional mensal", "Valor da hora interna/externa/remota"; Livre: "Máx. de equipamentos", "Valor por equipamento adicional"; Por atendimento: "Franquia de atendimentos", "Valor do atendimento excedente" — same labels as `get_contract`, no hour lines), hours, or — on SaaS/Produto — the **Itens** block (one line per item: name, `#id`, quantity, unit value, total and what changed in the next rider; capped at ~6000 chars) followed by "Valor mensal: R$ X (soma dos itens)" instead of the hour lines (`N itens` in compact), cycles (billing/closing/readjustment), contract term and expiration, whether it is **editable** (only the last rider, without billing), has billing / appointments, "Mudou no aditivo seguinte" (the rider's `changed_fields`, translated), author and description (up to 1000 chars, with a cut indicator).
```json
{ "contract_id": 123, "rider_id": 456 }
```

#### get_contract_rider_pdf
Download the rider PDF. Returns a text summary (file name, size) in `content[0]` and the file as an **EmbeddedResource** in `content[1]`: `{ "type": "resource", "resource": { "uri": "tiflux://contracts/123/riders/456.pdf", "mimeType": "application/pdf", "blob": "<base64>" } }`. Above ~4.5 MB of base64 (below the 6 MB Lambda response limit) the tool returns an actionable error instead of the blob. Without the "see values" permission the PDF prints `--` for values.
```json
{ "contract_id": 123, "rider_id": 456 }
```

#### create_contract_rider
Create a new rider; whatever is not sent is copied from the last rider. `rider_type` (required): `during_contract` (same number, next version; **requires** `start_date`, month only), `end_of_cycle` (next number, from the day after the last rider ends; only when the readjustment cycle differs from the term and before expiration) or `due_date_new` (next number, from the day after expiration; accepts `contract_duration`: `null` = indefinite, omitted = keep). Optional: `duration`, `period`, `closing_period` (1/2/3/6/12), `due_day` (1–28), `value`, `discount_value`, `qtd_hours` (> 0), `surplus_hour_value`, `accumulation_cycle` (Horas cumulativas, 1–120), `tax`, `internal_value`, `external_value`, `remote_value` (Crédito, ≥ 0), `max_equipments`, `additional_equipment_value` (Livre), `qtd_tickets`, `surplus_ticket_value` (Por atendimento), `items` (SaaS/Produto, complete list of the new rider — see above), `description`. A field that does not change in the chosen `rider_type` (`422 cannot be changed in this rider type`) is translated with the field name. On Crédito the rider always starts on day 1 of the month. For a readjustment send the already-readjusted values. `start_date` outside `during_contract` and `contract_duration` outside `due_date_new` are rejected locally.
```json
{ "contract_id": 123, "rider_type": "during_contract", "start_date": "2026-06-01", "value": 5500 }
```
Livre ("gera um adendo no contrato livre a partir de janeiro com valor R$ 1.500, até 80 equipamentos"):
```json
{ "contract_id": 92179, "rider_type": "during_contract", "start_date": "2027-01-01", "value": 1500, "max_equipments": 80 }
```
SaaS/Produto ("the client went from 10 to 12 licenses"):
```json
{ "contract_id": 9300, "rider_type": "during_contract", "start_date": "2027-01-10",
  "items": [{ "id": 881, "name": "Licença Pro", "qtd": 12, "value": 30 }, { "id": 882, "name": "Suporte Premium", "qtd": 1, "value": 200 }] }
```

#### update_contract_rider
Edit the **last** rider, if it has no billing: `value`, `discount_value`, `description`; Horas: `qtd_hours`, `surplus_hour_value`; Crédito: `tax`, `internal_value`, `external_value`, `remote_value`; Livre: `max_equipments`, `additional_equipment_value`; Por atendimento: `qtd_tickets`, `surplus_ticket_value`; SaaS/Produto: only `items` (complete list), `discount_value` and `description`, plus `remove_item_ids` to remove items on purpose (only those sent; see "No silent item removal" above). Installments are not regenerated. On Crédito, an hour value cannot change when the rider already has appointments: the `422` (`cannot be changed in a rider with appointments`) is translated to "gere um novo aditivo com `create_contract_rider`". `accumulation_cycle` is not accepted (create a new rider to change it). `422 Only the last rider can be edited` / `This rider already has billings.` point to `create_contract_rider`.
```json
{ "contract_id": 123, "rider_id": 456, "value": 6000 }
```
SaaS/Produto, removing one item on purpose:
```json
{ "contract_id": 9300, "rider_id": 276957, "items": [{ "id": 139769, "name": "Licença Pro", "qtd": 12, "value": 30 }], "remove_item_ids": [139770] }
```

#### delete_contract_rider
Delete the rider given in `rider_id` (required, with `contract_id`; with `contract_group_id` the tool refuses without calling the API — see below) via `DELETE /contracts/{contract_id}/riders/{id}`. The API only deletes the **most recent** rider: any other ID answers `422 Only the last rider can be deleted` and nothing is deleted (the tool points to `list_contract_riders`). Repeating the call with the same ID after the deletion answers `404` and does **not** delete the previous rider, so for a contract the tool calls the `DELETE` directly, without listing the riders first. **Contract groups (`contract_group_id`) are not supported:** the API's only route is `DELETE /contract-groups/{id}/riders/last`, which takes no ID and deletes whatever rider is last at that moment, so the tool refuses locally (nothing is deleted, no API call) and points to the TiFlux portal. Rider 1.0, billed riders and riders with appointments cannot be deleted. On a **cancelled** contract, deleting the cancellation rider **undoes the cancellation** — but automatic renewal and the shifts deactivated by the cancellation **do not come back** on their own (the response says so).
```json
{ "contract_id": 123, "rider_id": 456 }
```

#### list_contract_files / get_contract_file / delete_contract_file
List the files attached to a contract (ID, name, type — `—` when null —, size, signed URL valid for **72 h**; compact mode omits the URL), get one file, or delete one (`ATENÇÃO`; `422` for an inactive contract). No pagination in the API.
```json
{ "contract_id": 123, "file_id": 1 }
```

#### create_contract_notification / update_contract_notification / delete_contract_notification
Expiration/readjustment e-mail notices. Create: `email` and `period` (days in advance, ≥ 1) required; `cancellation` = notice of the contract **expiration** (not of cancellation) and `readjust` = notice of the readjustment (end of the last rider), both `true` by default in the API (not sent when omitted). Update: only `cancellation`/`readjust` — e-mail and advance cannot change (delete and recreate; `email`/`period` passed anyway are ignored with a warning). Delete: `ATENÇÃO`. The notice IDs are shown by `get_contract` (`(#id)` after the e-mail).
```json
{ "contract_id": 123, "email": "gestor@cliente.com", "period": 30, "cancellation": true }
```

#### create_contract_shift / update_contract_shift / delete_contract_shift
Contract shifts (travel): `name` (unique among the active shifts of the client), `value` (≥ 0, charged per extra shift) and `qtd_per_period` (included per period, ≥ 0). Update is partial. Delete is a **soft delete**: appointments already made keep the shift, and it no longer accepts changes (`404`). The `403` of update/delete says it requires **"Gerenciar deslocamentos"**. IDs are shown by `get_contract`.
```json
{ "contract_id": 123, "name": "Centro", "value": 80, "qtd_per_period": 2 }
```

#### create_contract
Create a Livre, Crédito, Horas, Horas cumulativas, SaaS/Produto or Por atendimento ("Por ticket" in the API) contract with rider 1.0 — or, with `subcontracts`, a **Compartilhado** contract group (`POST /contract-groups`, see [Contract groups](#contract-groups-compartilhado--contract_group_id-and-subcontracts)). Required: `name`, `client_id`, `contract_type_id` (a type from `list_contract_types`) and `rider` with `start_date`, `period`, `closing_period`, `due_day`, `value` (on SaaS/Produto, `rider.items` instead of `value`; both together are refused) — per modality, Horas/Horas cumulativas also need `qtd_hours` and `surplus_hour_value` (plus `rider.accumulation_cycle` on Horas cumulativas) Crédito needs `internal_value`, `external_value`, `remote_value` (optional `tax`), Livre needs `rider.billing` (0 prepaid or 1 postpaid; optional `max_equipments`, `additional_equipment_value`) and Por atendimento needs `qtd_tickets` and `surplus_ticket_value`, checked by the API; plus `contract_duration` (1–120 months) or, with `contract_duration: null` (indefinite), `rider.duration`. Optional: `automatic_renewal`, `billing_in_batch`, `automatic_billing` (with Asaas active, requires the client's complete registration — see `update_contract`), `billing_days_before` (0–28), `technical_observations`, `permit_appointments_readjustment` (Livre and SaaS/Produto), `rider.billing` (`0` prepaid — Livre and SaaS/Produto only — or `1` postpaid, the default elsewhere), `rider.discount_value`, `rider.description`. Shape and enums are checked locally; calendar rules (closing multiple of billing, readjustment cycle divides the term…) come from the API and are translated. The response reuses the `get_contract` formatter. Notices and shifts go through their own tools.
```json
{
  "name": "Suporte 2027", "client_id": 10, "contract_type_id": 3, "contract_duration": 12,
  "rider": { "start_date": "2026-12-01", "period": 1, "closing_period": 1, "due_day": 10, "value": 5000, "qtd_hours": 160, "surplus_hour_value": 50 }
}
```
Crédito:
```json
{
  "name": "Crédito 2027", "client_id": 10, "contract_type_id": 4, "contract_duration": 12,
  "rider": { "start_date": "2026-12-01", "period": 1, "closing_period": 1, "due_day": 10, "value": 1000, "tax": 50, "internal_value": 120, "external_value": 150, "remote_value": 100 }
}
```
Livre (prepaid, up to 50 equipments):
```json
{
  "name": "Livre 2027", "client_id": 10, "contract_type_id": 61372, "contract_duration": 12,
  "rider": { "start_date": "2026-12-15", "period": 1, "closing_period": 1, "due_day": 10, "value": 800, "billing": 0, "max_equipments": 50, "additional_equipment_value": 35.5 }
}
```
Por atendimento (20 tickets per month at R$ 2.000, R$ 120 per extra ticket):
```json
{
  "name": "Por atendimento 2027", "client_id": 10, "contract_type_id": 61377, "contract_duration": 12,
  "rider": { "start_date": "2026-12-01", "period": 1, "closing_period": 1, "due_day": 10, "value": 2000, "qtd_tickets": 20, "surplus_ticket_value": 120 }
}
```
SaaS/Produto (10 Pro licenses at R$ 30 + support = R$ 500,00 per month):
```json
{
  "name": "SaaS Acme", "client_id": 10, "contract_type_id": 61376, "contract_duration": 12,
  "rider": { "start_date": "2026-12-10", "period": 1, "closing_period": 1, "due_day": 10,
    "items": [{ "name": "Licença Pro", "qtd": 10, "value": 30 }, { "name": "Suporte Premium", "qtd": 1, "value": 200 }] }
}
```

#### update_contract_full
Full edit (all `create_contract` fields, including client and rider 1.0) — **only** for an active contract with a single rider, no billing, no appointments and not expired (typically right after creating). Nothing is required; `rider` may be `null`; `rider.start_date`/`rider.duration` do not accept `null`. Changing `contract_type_id` only works within the same modality (e.g. Livre ↔ Livre, Horas ↔ Horas). The Livre and Por atendimento rider fields (`billing`, `max_equipments`, `additional_equipment_value`, `qtd_tickets`, `surplus_ticket_value`) and `permit_appointments_readjustment` (Livre and SaaS/Produto) are accepted as in `create_contract`. On Crédito the rider takes `tax` and the hour values, and the API ignores `rider.start_date` (the start does not change). On SaaS/Produto, `rider.items` is the **complete** list and `remove_item_ids` removes items on purpose (the tool reads `GET /contracts/{id}` first; see "No silent item removal" above). Otherwise use `update_contract` or `create_contract_rider` (the `422` says so).
```json
{ "contract_id": 9100, "name": "Suporte 2027 — revisado" }
```

#### cancel_contract
Cancel a contract at `cancel_date` (YYYY-MM-DD, required). `ATENÇÃO`: writes the cancellation rider, turns automatic renewal off and schedules the shifts' deactivation for the next day. The date must be within the last rider, not after expiration, and on/after the last billed day (the `422` shows the minimum date, e.g. "a partir de **10/11/2026**"); no appointments in open tickets. Undo with `delete_contract_rider`.
```json
{ "contract_id": 9100, "cancel_date": "2026-12-31" }
```

#### delete_contract
Delete a contract with all riders and installments — **irreversible** (`ATENÇÃO`). A `GET /contracts/{id}` pre-check echoes the contract name and client in the response (and stops on `404`). The API refuses billed contracts or contracts with appointments (→ `cancel_contract`).
```json
{ "contract_id": 9100 }
```

#### preview_contract_billing
Preview, **without saving**, of the impact of changing `due_day` (1–28), `automatic_billing` and/or `billing_days_before` (0–28): counters of cycles whose due date / billing date would fall in the past, and the affected cycles (current → new due date, new billing date) with the past ones highlighted. Empty body allowed. Run it before `update_contract` with those fields.
```json
{ "contract_id": 9100, "due_day": 20 }
```

#### readjust_contracts
Batch readjustment (up to 200 contracts and/or 200 groups — groups go in `contract_groups[]`, see [Contract groups](#contract-groups-compartilhado--contract_group_id-and-subcontracts)): `contracts[]` with `id` and `rider_id` (the pending rider from `list_contract_readjustments`) and optional `value`, `surplus_hour_value` (Horas) or `tax`, `internal_value`, `external_value`, `remote_value` (Crédito); Livre requires `value` + `additional_equipment_value` and Por atendimento `value` + `surplus_ticket_value` (the equipment limit / ticket allowance is copied; with `percentage` both values are readjusted); on SaaS/Produto, `items` is **required** — exactly the last rider's items, each once, with `id`, `qtd` and unit `value` (copied from `list_contract_readjustments`), no `value` (with `percentage`, each unit value is readjusted with 4 decimals); optional `percentage` (0–1000; without it the values are saved as sent) and `description`. A contract that cannot be readjusted does not break the batch: the response lists readjusted IDs and the non-readjusted ones with the reason. Readjusted items sent with `0` in `value`, an hour value, `surplus_hour_value`, `additional_equipment_value` or `surplus_ticket_value` are highlighted in the response (that charge may have been zeroed).
```json
{ "percentage": 4.5, "description": "IPCA 2026", "contracts": [{ "id": 101, "rider_id": 11 }] }
```
SaaS/Produto:
```json
{ "percentage": 5, "contracts": [{ "id": 9300, "rider_id": 276957, "items": [{ "id": 139769, "qtd": 12, "value": 30 }, { "id": 139770, "qtd": 1, "value": 200 }] }] }
```

### list_equipments
List equipments/resources of the organization. Returns a Markdown table with ID, name, client, type, group, online status, and IP address for each resource. Optional blocks for manufacturer (`manufacturer`), OS (`system`) and a summarized hardware inventory (`include_technical_info`) can be requested via flags — only populated for machines with the TiFlux agent installed.

**Note:** Agent-specific fields (`online`, `ipv4`, `last_seen`, `agent`) are only present for machines with the TiFlux agent. Manual resources (no agent) show `—` in those columns.

**Permissions:** Requires "Visualizar recursos" permission + Tickets License.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `client_id` | number | no | — | Filter resources of a specific client (client ID) |
| `include_manufacturer` | boolean | no | false | Include manufacturer info (make, model, serial/asset tag). No processor/memory — use `include_technical_info` for that. Only populated for agent-machines |
| `include_system` | boolean | no | false | Include OS info (name, version, kernel). Only populated for agent-machines |
| `include_technical_info` | boolean | no | false | Include a one-line hardware inventory summary per resource: CPU, RAM (with occupied/total memory slots, e.g. `RAM: 20 GB (1/2 slots)`), disks (size and % used), antivirus and pending Windows Updates. In compact mode, only CPU, RAM (no slots) and the fullest disk. Memory modules, network, motherboard, video, S.M.A.R.T., sound and printers stay in `get_equipment`. Only populated for agent-machines |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table `ID | Nome | Cliente | Tipo | Grupo | Online | IP`. When `include_manufacturer`/`include_system`/`include_technical_info` are requested and present, additional sections are appended below the table. Pagination footer with total count when available.

**Inventory line** (`include_technical_info: true`), e.g.:
`• **NOTE-01** (#11) — CPU: Intel i5-8250U | RAM: 8 GB (1/2 slots) | Discos: C: 238.4 GB 91% ⚠️ | Antivirus: Windows Defender (ativo, atualizado) | Windows Update: 3 pendente(s) ⚠️ criticas pendentes`
- ⚠️ flags a disk at ≥ 90% usage, an inactive/outdated antivirus and pending critical updates.
- Empty blocks (`[]`, `null`, `{pending_count: 0}`) take no space; a resource with no inventory gets no line.
- `(occupied/total slots)` only appears when the agent reports `memory.slots` and at least one module in `memory.memories[]` (older agents report only `total_gb` → `RAM: 8 GB`).

**Response budget:** the page is cut at ~40k characters at a resource boundary (table and sections show the same resources), with a continuation line (`offset`/`limit` to resume). With more than 50 resources and no explicit verbosity, the list switches to compact automatically.

**Example:**
```json
{ "client_id": 724, "include_manufacturer": true, "limit": 50 }
```

```json
{ "client_id": 724, "include_technical_info": true }
```

**Typical flows:**
- "Machines of client X online?" → `list_equipments` with `client_id` → filter `online`.
- "Manufacturer/asset tag of a machine?" → `list_equipments` with `include_manufacturer: true`.
- "Which machines have a nearly full disk or outdated antivirus?" → `list_equipments` with `include_technical_info: true` → look for ⚠️; then `get_equipment` for the full inventory.

---

### get_equipment
Get full details of a single equipment/resource by ID. Returns a comprehensive Markdown report including hardware inventory (processor, memory with total, speed, occupied/free slots and each module, disks, network adapters, sound, video, OS, manufacturer, antivirus, etc.), client, type, group, last contact date, acquisition/warranty dates (when set), and optional custom fields.

**Note:** The detail endpoint always includes hardware inventory when the TiFlux agent is installed — no extra flags needed. Fields like `agent_email`/`agent_user` may be `null` on some machines and populated on others. The `network` adapter `ipv4` field is a comma-separated string that may contain multiple IPv4 and IPv6 addresses.

**Inventory fields returned by the API** (verified against real payloads on 2026-08-07): `processor.name`; `memory.total_gb` (number, GB); `memory.speed` (MHz), `memory.slots` (motherboard slots) and `memory.memories[].{capacity (bytes),speed,bank_label,manufacturer,part_number}` (recent agents, Swagger 2026-11-30); `motherboard.{manufacturer,model,bios}`; `disks[].{name,size_gb,use_percent}`; `disksmart[].{model,status}`; `network[].{name,ipv4,mac}`; `printer[].{name,port,default}`; `sound[].name`; `vga[].{name,vram_mb}`; `operating_system.{name,version,kernel,service_pack}` (`kernel` carries the architecture, e.g. `"64 bits"`); `windows_update.{pending_count,has_critical_pending}`; `manufacturer.{name,model,serial}`; `antivirus[].{name,active,up_to_date}`; plus `current_user`.

**Permissions:** Requires "Visualizar recursos" permission + Tickets License.

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `equipment_id` | number | yes | Resource ID — use `list_equipments` to discover |
| `show_entities` | boolean | no | Include custom fields (entities) linked to the resource (default: false) |

**Returns:** Full Markdown report with all available inventory sections. Sections for empty/null inventory blocks are omitted automatically.

**Memory block**, e.g.:
```
**Memoria:** 20 GB · 2133 MHz · 2 slots (2 ocupados)
  • BANK 0 — 4 GB · 2133 MHz · Kingston · 99U5402-435.A00LF
  • BANK 2 — 16 GB · 2133 MHz · Samsung · M378A2K43CB1-CTD
```
- Module `capacity` comes in bytes and is shown in GB (integer when exact, otherwise 1 decimal, e.g. `2.5 GB`). With more slots than modules: `4 slots (2 ocupados, 2 livres)`.
- Null parts are dropped; a module without `bank_label` is shown as `pente N`. Speed, slots and modules only appear when the agent reports at least one module in `memory.memories[]`: with `memories: []` or without it (older agents), the output stays `**Memoria:** 12 GB` (an empty list may be an incomplete collection, so slots are not shown).

**Example:**
```json
{ "equipment_id": 385053 }
```

```json
{ "equipment_id": 385053, "show_entities": true }
```

---

### create_equipment
Create a new equipment/resource in TiFlux.

**Permissions:** Requires "Gerenciar recursos" permission + Tickets License.

**New in v2.70.0 — actionable validation errors:** a missing `name`, `client_id` or `equipment_type_id` now answers with `**❌ Erro ao criar recurso**` + `**Problema:**` + `**Como resolver:**` (pointing to `search_client` or `list_equipment_types`), before the API is called (before: `**❌ Erro interno ao criar recurso "..."**` with the footer "Verifique sua conexão"). The same applies to a missing `equipment_id` in `update_equipment` and `list_equipment_softwares` (hint: `list_equipments`). See [Formato de erros](#formato-de-erros).

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `name` | string | yes | Resource name (max 255 chars) |
| `client_id` | number | yes | Client ID the resource belongs to — use `search_client` or `list_clients` to discover |
| `equipment_type_id` | number | yes | Resource type ID — use `list_equipment_types` to discover |
| `equipment_group_id` | number | no | Resource group ID — use `list_equipment_groups` with `client_id` to discover. If omitted, API auto-assigns to the first group of the client |
| `acquisition_date` | string | no | Acquisition date (YYYY-MM-DD) |
| `warranty_date` | string | no | Warranty end date (YYYY-MM-DD; must be >= `acquisition_date`) |

**Returns:** Confirmation text with resource ID, name, client, type, and group.

**Example:**
```json
{
  "name": "Notebook do João",
  "client_id": 724,
  "equipment_type_id": 1,
  "equipment_group_id": 5,
  "acquisition_date": "2024-03-15",
  "warranty_date": "2027-03-15"
}
```

**Tip:** Types and groups are organization-specific — run `list_equipment_types` and `list_equipment_groups` (with `client_id`) before creating to get the correct IDs.

---

### update_equipment
Update an existing equipment/resource in TiFlux. Only provided fields are sent in the update.

**Note:** `client_id` cannot be changed via update — to change the client, create a new resource.

**Permissions:** Requires "Gerenciar recursos" permission + Tickets License.

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `equipment_id` | number | yes | Resource ID to update |
| `name` | string | no | New name (max 255 chars) |
| `equipment_type_id` | number | no | New type ID |
| `equipment_group_id` | number | no | New group ID — must belong to the same client as the resource |
| `acquisition_date` | string | no | New acquisition date (YYYY-MM-DD) |
| `warranty_date` | string | no | New warranty end date (YYYY-MM-DD; must be >= `acquisition_date`) |

**Returns:** Confirmation text with resource ID, name, and updated fields.

---

### list_equipment_softwares
List software installed on a resource (collected by the TiFlux agent). Returns a Markdown table with name, version, and vendor of each software.

**Note:** Only resources with the TiFlux agent installed have a software inventory. Manual resources (no agent) return an empty list — the response message clarifies this.

**Permissions:** Requires "Visualizar recursos" permission + Tickets License.

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `equipment_id` | number | yes | Resource ID — use `list_equipments` to discover |

**Returns:** Markdown table `Nome | Versao | Fabricante`. Empty list message explains that inventory is only available for agent-machines.

**Example:**
```json
{ "equipment_id": 11 }
```

---

### list_equipment_groups
List equipment/resource groups. Returns a Markdown table with ID, name, and client for each group.

**Note:** Groups are client-scoped — each client can have different groups. Use `client_id` to filter groups before creating a resource.

**Permissions:** Requires "Visualizar recursos" permission + Tickets License.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `client_id` | number | no | — | Filter groups of a specific client — recommended when creating resources |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table `ID | Nome | Cliente` with pagination footer.

**Example:**
```json
{ "client_id": 724, "limit": 50 }
```

---

### list_equipment_types
List equipment/resource types of the organization. Returns a Markdown table with ID and name.

**Note:** Types are organization-specific. Common defaults: "Estação", "Hardware", "Software". Use this to get the correct `equipment_type_id` before creating a resource.

**Permissions:** Requires "Visualizar recursos" permission + Tickets License.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | string | no | — | Filter by name (partial, case-insensitive, max 255 chars). E.g. `"esta"` matches "Estação" |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table `ID | Nome` with pagination footer.

**Example:**
```json
{ "name": "esta" }
```

---

## Pre-Ticket Tools

### list_pre_tickets
List pre-tickets of the organization. Pre-tickets are service requests in a pre-triage stage — they carry requestor data, title, description, and optional client/equipment links, but have not yet been converted into tickets.

**Permissions:** Requires Tickets license + "Gerenciar pré-tickets" permission.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `archived` | boolean | no | false | If `true`, returns only archived pre-tickets; if `false`, returns only active ones |
| `client_id` | number | no | — | Filter by client ID. Example: `724` |
| `created_after` | string | no | — | Return pre-tickets created on or after this date (YYYY-MM-DD). Example: `"2026-07-01"` |
| `created_before` | string | no | — | Return pre-tickets created on or before this date (YYYY-MM-DD). Example: `"2026-07-31"` |
| `include_description` | boolean | no | false | If `true`, adds a `Descrição` column with the text cut at 300 characters (omitted by default to reduce the response) |
| `pre_tickets_box_id` | number | no | — | **New in v2.93.0.** Filter by pre-ticket box. There is no box listing: the ID comes from the `Caixa` column. Example: `3` |
| `requestor_email` | string | no | — | **New in v2.93.0.** Filter by requestor e-mail (exact match, case-insensitive). Example: `"joao@acme.com"` |
| `title` | string | no | — | **New in v2.93.0.** Filter by part of the title (contains, case-insensitive). Only the title: the API does not filter by description (to search the text, list with `include_description` and read the `Descrição` column). Example: `"impressora"` |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table `ID | Título | Cliente | Solicitante | Criado em | Caixa` (plus `Descrição` with `include_description`) with pagination footer. **Since v2.93.0** `Cliente` shows `Name (#client_id)` — the `client_id` to send to `create_ticket` with `pre_ticket_id` — and the new `Caixa` column shows `Name (#box_id)` (`—` without a box). The table is capped at the response budget (~40k characters): when a page does not fit, it is cut at a whole row with a continuation line (`offset`/`limit`). The API no longer lists pre-tickets of the client authorization flow, so counts can be lower than before. **To convert a pre-ticket into a ticket**, find its row here, take the `client_id` from the `Cliente` column and call `create_ticket` with `pre_ticket_id` + that `client_id` + the desk (`client_id` is required). When the pre-ticket is linked to a registered requestor, the Solicitante column shows `Name (#requestor_id)` — use the id with `get_requestor`. Empty list returns a message with guidance. **Fixed in v2.50.1:** `Criado em` now shows the Brasília-time date — previously used the host process's timezone.

**Example:**
```json
{ "client_id": 724, "created_after": "2026-07-01", "limit": 50 }
```

```json
{ "pre_tickets_box_id": 3, "title": "impressora" }
```

---

### create_pre_ticket
Create a new pre-ticket in TiFlux. Pre-tickets represent incoming service requests before they are assigned and triaged into formal tickets. Supports file attachments.

**Permissions:** Requires Tickets license + "Gerenciar pré-tickets" permission.

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `title` | string | yes | Pre-ticket title |
| `description` | string | yes | Description/details of the request |
| `requestor_name` | string | yes | Requestor full name |
| `requestor_email` | string | no* | Requestor e-mail address. *Required only when the organization enforces e-mail on requestor registration (setting "Exigir e-mail no cadastro de solicitante"); when provided it must be a valid e-mail |
| `requestor_telephone` | string | yes | Requestor telephone number |
| `requestor_id` | number | no | ID of an already registered requestor to link to the pre-ticket (find it with `search_requestor` / `list_requestors`). Must be active and, when `client_id` is also sent, belong to that client. It does **not** fill in name or telephone: `requestor_name` and `requestor_telephone` remain required |
| `requestor_ramal` | number | no | Requestor extension (ramal) |
| `requestor_country` | string | no | Requestor country (ISO 2-letter code). Example: `"BR"`, `"US"` |
| `client_id` | number | no | Client ID to associate with the pre-ticket. Example: `724` |
| `files` | array | no | Attachments. Each item: `{ "content": "<base64>", "filename": "file.pdf" }`. Max 10 files, 25MB each |

**Returns:** Confirmation text with pre-ticket ID, title, client, and requestor info (name, e-mail only when there is one, and `#requestor_id` when the pre-ticket was linked to a registered requestor).

**Errors:** a 422 on `requestor_id` (not found, inactive or from another client) adds a hint to check it with `search_requestor`/`list_requestors`; a 422 on `requestor_email` adds a hint that the organization requires the requestor e-mail or the e-mail provided is invalid.

**Example (minimal):**
```json
{
  "title": "Sistema fora do ar",
  "description": "Não consigo acessar o sistema desde as 8h.",
  "requestor_name": "João Silva",
  "requestor_email": "joao.silva@empresa.com",
  "requestor_telephone": "11999990001"
}
```

**Example (registered requestor, no e-mail):**
```json
{
  "title": "Impressora parada",
  "description": "Não imprime desde ontem.",
  "requestor_name": "Maria Souza",
  "requestor_telephone": "11999990003",
  "requestor_id": 117609
}
```

**Example (with client and attachment):**
```json
{
  "title": "Erro na impressão",
  "description": "A impressora da recepção não imprime documentos PDF.",
  "requestor_name": "Maria Souza",
  "requestor_email": "maria.souza@empresa.com",
  "requestor_telephone": "11999990002",
  "client_id": 724,
  "files": [{ "content": "<base64>", "filename": "screenshot.png" }]
}
```

---

### list_integrations
List the account's integrations (WhatsApp Cloud, Gupshup, Z-API, Conta Azul, Asaas, Jira, GitHub, OpenAI, phone centrals): ID, type, active flag and the remaining non-sensitive settings (app name, phone, app_id and, when present, the integrated account's username, e-mail or CNPJ). Keys, tokens, passwords and credentials never appear: besides what the API already strips, the MCP hides any field whose name contains `key`, `token`, `secret`, `password`, `pass`, `auth`, `credential` or `signature` (case-insensitive). URL values (e.g. `url`, `url_call`, `url_callback`) are shown without userinfo (`user:pass@`), query string or fragment. Nested settings (objects/arrays) and empty values are not shown; long values are cut at 120 characters. Integrations without `app_name` (e.g. Conta Azul) are labelled by `name`. Use it to discover the `integration_id` and number of a WhatsApp/Gupshup integration before `send_message`, `list_whatsapp_cloud_templates` or `list_gupshup_templates`.

**Parameters:**
- `active` (boolean, optional): `true` only active, `false` only inactive
- `type` (string, optional): `asaas`, `call_center_pabxflex`, `call_center_vipsolutions`, `contaazul`, `github`, `gupshup`, `jira`, `openai`, `whatsapp_cloud` or `zapi` (sent as `_type`; the only values the API accepts — other types such as `widget`, `slack` or `jira_hub` are listed when no filter is given but cannot be filtered)
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200; above that it fails locally)

**Example output:**
```
- **#1 gupshup · Augustine** · ativa · phonenumber: 5511999998888 · app_id: miocjphbgikm
- **#12 contaazul · CA** · ativa
```

### list_recurrent_activities
List the scheduled activities (tickets that TiFlux opens automatically on a periodicity), from the next run to the farthest (an inactive activity may show a next run in the past and opens no ticket). To know when a recurring ticket will be opened or which routines a client has, use this; for tickets already opened, use `list_tickets`. Read-only: the API cannot create, edit or run a scheduled activity. Requires the Tickets license and the permission to manage desks or schedule tickets.

**Parameters:**
- `active` (boolean, optional): `true` only active, `false` only inactive (anything else fails locally)
- `desk_id` (number, optional): Desk ID (`list_desks`)
- `client_id` (number, optional): Client ID (`search_client`)
- `search` (string, optional): Partial match on the activity name **or** the client name
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

**Returns:** one line per activity with the periodicity in Portuguese (`Apenas uma vez`, `Todo dia`, `Todo dia (sem fim de semana)`, `Toda semana`, `A cada duas semanas`, `Todo mês`, `A cada dois meses`, `A cada três meses`, `A cada quatro meses`, `A cada seis meses`, `Uma vez por ano`, as on the TiFlux screen; unknown values are shown as received), the next run in Brasília time, active flag, desk, clients (up to 10 + "+K"), priority, responsible and catalog item. `compact` shows ID, name, periodicity, next run, active, desk and number of clients.

**Example output:**
```
- **#2 Backup semanal** · Toda semana · próxima 16/12/2026 09:00 · ativa · mesa Suporte (#46) · clientes Cliente A (#199), Cliente B (#200) · prioridade Alta · responsável Randi Daniel · item Manutenção preventiva (#11)
```

### list_gupshup_templates
List HSM templates from the Gupshup WhatsApp integration available in the organization. Returns the name, approval status, category, content (with variables like `{{1}}`), description, and integration ID of each template. Use to discover the approved template IDs and names that feed `send_message` (origin: `gupshup`).

**Permissions:** Requires "Gerenciar Modelos" permission.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `integration_id` | number | no | — | Filter by Gupshup integration ID. Example: `2` |
| `offset` | number | no | 1 | Page number |
| `limit` | number | no | 20 | Results per page (max 200) |

**Returns:** Compact list — one line per template with name, status, category, integration ID, and a short preview (~70 chars) of the HSM content (variables like `{{1}}` preserved). The one-line format keeps the payload bounded even on a full 200-item page. To read a template's full content, narrow the list (e.g. by `integration_id`) and use a small page.

```
**Templates Gupshup (200)**

- **first_contact_with_org** (ID 15174) · APPROVED · UTILITY · int 1867 — _Olá, tudo bem? aqui é o {{1}} da {{2}}. Podemos conversar sobre o seu…_
- **hsm_template** (ID 1) · APPROVED · ALERT_UPDATE · int 1 — _You are in department {{1}}_
```

**Example:**
```json
{
  "integration_id": 2,
  "limit": 20
}
```

---

### list_whatsapp_cloud_templates
List templates from the WhatsApp Cloud (Meta) integration available in the organization. Returns name, approval status, language, category, Meta template ID, and a short preview of the body text. Use to discover templates that feed `send_message` (origin: `whatsapp_cloud`). Filter by `status: "APPROVED"` to see only templates ready to use.

**Permissions:** Requires "Gerenciar Modelos" permission.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `integration_id` | number | no | — | Filter by WhatsApp Cloud integration ID. Example: `4` |
| `status` | string | no | — | Filter by template status: `APPROVED`, `MISSING_VARS`, `REJECTED`, or `PENDING` |
| `offset` | number | no | 1 | Page number |
| `limit` | number | no | 20 | Results per page (max 200) |

**Returns:** Compact list — one line per template with name, status, language, category, Meta template ID, and a short preview (~70 chars) of the body text. `header`/`footer` are omitted from the list row to keep it scannable and the payload bounded on full pages.

```
**Templates WhatsApp Cloud (2)**

- **integracao_teste** (ID 1) · APPROVED · pt_BR · CATEGORY · tpl `bvwzyawdpyrtibavxvnrzcvswxqbltst` — _teste idioma_
```

**Example:**
```json
{
  "status": "APPROVED",
  "limit": 50
}
```

---

### list_entities
List custom field groups (entities) available in the Tiflux organization. Use to discover which custom field groups exist, which applications they apply to (`ticket`, `client`, etc.), and their IDs — required for `list_entity_fields` and `get_entity`. The list does not include linked desks: to see which desks a field applies to (and other details), use `get_entity`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `active` | boolean | no | — | Filter active (`true`) or inactive (`false`) entities |
| `applied_in` | string | no | — | Filter by application: `"ticket"`, `"client"`, `"solicitant"`, `"services_catalog"`, `"services_catalogs_area"`, `"services_catalogs_item"`, `"equipment"` |
| `name` | string | no | — | Filter by entity name (partial match) |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table with `id`, `name`, `applied_in`, `active`.

**Example:**
```json
{
  "applied_in": "ticket"
}
```

**Example response:**
```
| ID | Nome | Applied In | Ativa |
|---|---|---|---|
| 10 | Classificação do Chamado | ticket | Sim |
| 11 | Dados do Atendimento | ticket | Sim |
```

### get_entity
Show the details of a custom field group (entity): name, where it applies (`applied_in`), active, description, `menu_item`, catalog link or equipment type, and **the linked desks by name**. Use it to answer "which desks does field X show up on?" — `list_entities` does not return desks.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `id` | number | yes | — | ID of the custom field group (entity). Obtain via `list_entities` |

**Desks section:**
- `applied_in: "ticket"` with linked desks → table `| ID | Mesa |` with the desk names (active desks from one paginated `GET /desks` call; inactive ones via `GET /desks/{id}`, in batches of 5 and at most 50 lookups per call; if a name cannot be resolved the row shows `#<id> (nome indisponivel)` and the tool does not fail).
- `applied_in: "ticket"` with **no** linked desk (`desk_ids: []`) → "**Todas as mesas**": a ticket field without desks applies to **every** desk of the organization.
- Any other `applied_in` → "não se aplica".

Errors: 404 suggests `list_entities`; 403 points to the `manage_entities` role. The footer reminds that `update_entity` accepts `add_desk_ids`/`remove_desk_ids`.

**Example:**
```json
{ "id": 10 }
```

**Example response:**
```
**Campo personalizado #10: Classificação do Chamado**

**Aplicado em:** ticket
**Ativo:** Sim
**Item de menu:** Nao

**Mesas vinculadas (2):**

| ID | Mesa |
|---|---|
| 14 | Suporte N1 |
| 15 | Infra |
```

### list_entity_fields
List subfields (entity_fields) of a custom field group in Tiflux. Returns name, type, required status, and indicates which fields have selectable options (single_select/checkbox) — use `list_entity_field_options` in those cases.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `entity_id` | number | yes | — | ID of the custom field group (entity). Obtain via `list_entities` |
| `field_type` | string | no | — | Filter by type: `"text"`, `"text_area"`, `"currency"`, `"phone"`, `"email"`, `"link"`, `"date"`, `"single_select"`, `"checkbox"` |
| `required` | boolean | no | — | Filter required (`true`) or optional (`false`) fields |
| `name` | string | no | — | Filter by field name |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table with `id`, `name`, `field_type`, `required`, and `options` hint for single_select/checkbox fields.

**Example:**
```json
{
  "entity_id": 10,
  "field_type": "checkbox"
}
```

**Example response:**
```
| ID | Nome | Tipo | Obrigatorio | Opcoes |
|---|---|---|---|---|
| 81 | Categoria do Impacto | checkbox | Nao | Sim (use list_entity_field_options) |
```

### list_entity_field_options
List options of a custom subfield (entity_field) of type `single_select` or `checkbox`. Use to get option IDs (`entity_field_option_id`) required when filling multiple-choice fields via `update_ticket_entities`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `entity_field_id` | number | yes | — | ID of the subfield (entity_field). Obtain via `list_entity_fields` |
| `value` | string | no | — | Filter options by value/text (partial match) |
| `limit` | number | no | 20 | Results per page (max: 200) |
| `offset` | number | no | 1 | Page number |

**Returns:** Markdown table with option `id`, `value`, `null_option`.

**Example:**
```json
{
  "entity_field_id": 81
}
```

**Example response:**
```
| ID | Valor | Opcao nula |
|---|---|---|
| 11 | Hardware | Nao |
| 12 | Software | Nao |
| 13 | Rede | Nao |
| 14 | (nenhuma) | Sim |
```

### get_entity_field
Detail of one subfield (entity_field) of a custom field: name, type, required flag, position on the form (1st = first subfield; the API's `index` starts at 0) and — for `single_select`/`checkbox` — the options with their IDs (first 200; beyond that, use `list_entity_field_options`). Complements `list_entity_fields`.

**Parameters:**
- `entity_id` (number, required): Custom field (entity) ID (`list_entities`)
- `id` (number, required): Subfield ID (`list_entity_fields`)

**Example:**
```json
{ "entity_id": 5, "id": 81 }
```

### Writing custom fields (create/update)

The 6 tools below write to the organization's custom field structure (entities, entity_fields and their options). Read this before using any of them:

- **Prerequisites:** all 6 require the **`manage_entities`** role on the API key's user permission group (403 otherwise). `create_entity` with `applied_in` in `ticket`, `equipment`, `services_catalog`, `services_catalogs_area` or `services_catalogs_item` additionally requires a **Tickets license** on the user (403 with a message citing `applied_in` otherwise). Organizations without the newer catalog custom-fields format enabled get an error citing "cannot create entities applied in catalogs" — there's no way to enable this via API; contact TiFlux support.
- **Confirm before executing:** all 6 tools change structure that affects ticket/catalog/client forms for the entire organization, not a single record — the assistant should confirm with the user before calling them, summarizing what will be created/changed. Extra confirmation is warranted for `update_entity` with `active: false`, `update_entity_field` with `required: true`, and `create_entity` targeting `services_catalog`/`services_catalogs_area` (broader reach than an item).
- **No delete in the API v2:** there is no DELETE for entity, entity_field or entity_field_option at any level. Corrections go through the `update_*` tools (rename, `required`, `active`) or the portal. The reversible way to "undo" a group created by mistake is `update_entity { active: false }` (re-enable with `active: true`).
- **Immutable after creation:** `applied_in`, the catalog link (`services_catalog_id`/`services_catalogs_area_id`/`services_catalogs_item_id`) and `field_type` cannot be changed after creation (the API returns 400 `found unpermitted parameter` if sent to an update tool). To change any of these, create a new entity/field and inactivate/replace the old one.

#### create_entity
Create a custom field group (entity) in the organization, optionally linked to a services catalog, area or item, to desks (ticket) or to an equipment type. First step of building a custom field — follow with `create_entity_field`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | string | yes | — | Name of the custom field group |
| `applied_in` | string | yes | — | `"ticket"`, `"equipment"`, `"client"`, `"solicitant"`, `"services_catalog"`, `"services_catalogs_area"`, `"services_catalogs_item"` |
| `description` | string | no | — | Description of the group |
| `menu_item` | boolean | no | — | Whether the field is a menu item. Forced to `false` by the API when `applied_in` is `solicitant` or any catalog level |
| `desk_ids` | number[] | no | all desks | Only valid with `applied_in="ticket"` (local error otherwise) |
| `equipment_type_id` | number | no | all types | Only valid with `applied_in="equipment"` (local error otherwise) |
| `services_catalog_id` / `services_catalog_name` | number / string | conditional | — | Required (one of them) when `applied_in="services_catalog"`. ID takes precedence over name |
| `services_catalogs_area_id` / `area_name` | number / string | conditional | — | Required (one of them, `area_name` needs a catalog too) when `applied_in="services_catalogs_area"` |
| `services_catalogs_item_id` | number | conditional | — | Required when `applied_in="services_catalogs_item"`. Obtain via `search_catalog_item` or `list_services_catalog_items` — name resolution is not supported for items |

Link parameters passed with an incompatible `applied_in` are rejected locally (no API call): `services_catalog_id`/`services_catalog_name` only with `services_catalog` or `services_catalogs_area` (as context for `area_name`), `services_catalogs_area_id`/`area_name` only with `services_catalogs_area`, `services_catalogs_item_id` only with `services_catalogs_item`.

Only 1 active entity can exist per catalog/area/item — a second attempt returns 422 on the link field; use `list_entities applied_in=<...>` to find the existing one.

**Example:**
```json
{
  "name": "Dados do pedido",
  "applied_in": "services_catalogs_item",
  "services_catalogs_item_id": 123
}
```

**Returns:** ID, name, `applied_in`, resolved link (catalog/area/item names), desk IDs, and a hint to use `create_entity_field` next.

#### update_entity
Partially update an existing custom field group (entity) — only the informed fields are changed. Also used to activate/inactivate the group (`active`).

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `id` | number | yes | ID of the entity to update |
| `name` | string | no | New name |
| `description` | string | no | New description |
| `active` | boolean | no | Activate (`true`) or inactivate (`false`) the group. `false` hides all its subfields from forms |
| `menu_item` | boolean | no | Whether the field is a menu item. Cannot be changed on entities with `applied_in="solicitant"` or a catalog `applied_in` (API returns 422) |
| `desk_ids` | number[] | no | **Replaces** the whole desk list. `[]` makes the field apply to **all** desks. Only meaningful on entities with `applied_in="ticket"`. Cannot be combined with `add_desk_ids`/`remove_desk_ids` |
| `add_desk_ids` | number[] | no | Desks to **include**, keeping the ones already linked. Unknown desk IDs are rejected before sending. Refused when the field currently applies to **all** desks (no desk linked) — see below. Up to 50 IDs. Only `applied_in="ticket"` |
| `remove_desk_ids` | number[] | no | Desks to **remove**, keeping the others. Refuses to remove the last desk (see below). Up to 50 IDs. Only `applied_in="ticket"` |
| `equipment_type_id` | number | no | Only meaningful on entities with `applied_in="equipment"` |

At least one updatable field besides `id` is required. `applied_in` and the catalog link cannot be changed (see note above).

**Example:**
```json
{ "id": 10, "active": false }
```

**Including/removing a desk without overwriting the others:** with `add_desk_ids`/`remove_desk_ids` the MCP reads the current desks (`GET /entities/{id}`), computes `current ∪ add − remove` (current order kept, new ones at the end) and sends the merged list in `PUT /entities/{id}` together with any other informed field. Local errors, without calling `PUT`: `desk_ids` combined with add/remove; the same desk in both lists; entity not applied to `ticket`; `add_desk_ids`/`remove_desk_ids`/`desk_ids` with an ID that is not a positive integer, or add/remove with more than 50 IDs; `desk_ids` returned by the API in an unexpected format; `add_desk_ids` with a desk ID that does not exist. If nothing changes (desk already linked / not linked), the tool answers "nada a alterar" without `PUT`. Removing the **last** desk is refused: a ticket field with no desk applies to **all** desks, so taking out the last one would spread the field instead of hiding it — to do that on purpose, send `desk_ids: []` explicitly (to hide the field, use `active: false`). Likewise, `add_desk_ids` on a field that currently has **no** desk (applies to all desks) is refused: including a desk would restrict the field to it instead of keeping the others — to do that on purpose, confirm with the user and send `desk_ids: [...]` explicitly. The read-then-write is not atomic (the API has no ETag): a desk change made in the portal between the read and the write can be overwritten.

```json
{ "id": 10, "add_desk_ids": [20], "remove_desk_ids": [15] }
```

**Returns:** confirmation with the updated fields and the current state (name, `active`, linked desks by name). With add/remove, lines `Incluidas` / `Removidas` / `Ja vinculadas` / `Nao estavam vinculadas`. When the final desk list is empty (`desk_ids: []`), it warns that the field now shows up on **all** desks. A desk ID that does not exist in the organization (or belongs to another one) sent in `desk_ids` makes the API answer 404 without applying anything; the tool reports "Mesa nao encontrada" (not "entity not found"). When `active: false` is sent, the response warns that subfields disappear from forms and shows how to reactivate.

#### create_entity_field
Create a subfield (entity_field) inside an existing custom field group (entity). For `field_type` `single_select`/`checkbox`, accepts inline `options[]` — recommended, since it avoids the "Padrão" placeholder and returns the option IDs in the same response.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `entity_id` | number | yes | — | ID of the parent entity |
| `name` | string | yes | — | Name of the subfield |
| `field_type` | string | yes | — | `"email"`, `"date"`, `"currency"`, `"phone"`, `"checkbox"`, `"text"`, `"text_area"`, `"single_select"`, `"link"`. Immutable after creation |
| `required` | boolean | no | `false` | Whether filling it in is mandatory |
| `options` | array of `{value}` | no | — | Only for `field_type` `"single_select"`/`"checkbox"` (local error otherwise). Duplicate values (case-insensitive, trimmed) are rejected locally before calling the API |

If `field_type` is `single_select`/`checkbox` and `options` is omitted, the API auto-creates a single "Padrão" option (`null_option: true`, no real value) — use `create_entity_field_option` afterwards to add real options.

**Example:**
```json
{
  "entity_id": 10,
  "name": "Novo campo do tipo seleção única",
  "field_type": "single_select",
  "options": [{ "value": "Opção 1" }, { "value": "Opção 2" }]
}
```

**Returns:** ID, name, `field_type`, `required`, and (for single_select/checkbox) the created `options[]` with their IDs — flags when only the "Padrão" placeholder exists.

#### update_entity_field
Partially update an existing subfield (entity_field) — rename it and/or change `required`. `field_type` is immutable (create a new subfield to change the type).

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `entity_id` | number | yes | ID of the parent entity |
| `id` | number | yes | ID of the subfield to update |
| `name` | string | no | New name |
| `required` | boolean | no | `true` blocks opening/closing tickets for whoever uses the linked desk/catalog without filling it in |

At least one of `name`/`required` is required.

**Example:**
```json
{ "entity_id": 10, "id": 44101, "required": true }
```

**Returns:** confirmation with the updated fields and current state (name, `field_type`, `required`, `index`). Warns about the impact when `required` becomes `true`.

#### create_entity_field_option
Add an option to an existing `single_select`/`checkbox` subfield (entity_field) — e.g. to replace the "Padrão" placeholder or add more choices.

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `entity_field_id` | number | yes | ID of the subfield where the option is created |
| `value` | string | yes | Value of the option |

**Example:**
```json
{ "entity_field_id": 44101, "value": "Opção C" }
```

**Returns:** the created option's `id` and `value`.

#### update_entity_field_option
Rename (update the value of) an existing option of a `single_select`/`checkbox` subfield.

**Parameters:**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `entity_field_id` | number | yes | ID of the subfield that owns the option |
| `id` | number | yes | ID of the option to update |
| `value` | string | yes | New value |

**Example:**
```json
{ "entity_field_id": 44101, "id": 501, "value": "Novo valor da opção" }
```

**Returns:** the updated option's `id` and `value`.

## Search Heuristics — Mesa-First

When a user references a name without explicitly qualifying the entity type, the following priority applies:

| User input | Filter to use | Reason |
|---|---|---|
| "tickets do tuitui" / "do Suporte" (name that matches a desk) | `desk_name="tuitui"` | Desk/team name = desk |
| "tickets da mesa X" / "equipe Y" | `desk_name` | "mesa" / "equipe" = desk |
| "tickets do cliente Z" / "empresa ACME" | `client_name` | "cliente" / "empresa" = company |
| "tickets do João" / "abertos pelo João" (person name) | `requestor_email` or `requestor_ids` | Person = requestor |
| "tickets atribuídos ao João" / "com o João" | `responsible_name="João"` (or `responsible_ids` if you have the ID) | "atribuído a" = responsible — `responsible_name` resolves automatically for both admin and non-admin |
| "tickets aberto por joao@empresa.com" | `requestor_email` | Email = requestor |
| Ambiguous / uncertain (desk or person?) | Ask the user | Visible failure > filtering by wrong entity |
| (create_ticket) "solicitante Fulano" | `requestor_name="Fulano"` — MCP auto-resolves to `requestor_id` | Avoids ghost requestor duplicate |

This heuristic is embedded in the `description` fields of `list_tickets`, `create_ticket`, and `update_ticket` schemas. The LLM reads these on every tool call decision.

## Smart Name Resolution

When using `desk_name` in any tool, the MCP server performs a two-step lookup:

1. **Direct search:** `GET /desks?active=true&name={desk_name}` — fast, uses the API's built-in filter.
2. **Fuzzy fallback (automatic):** If the direct search returns no results, the server fetches **all** active desks (paginated, up to 200 per page) and applies client-side fuzzy matching with tokenization and normalization (trim, lowercase, accent-insensitive). Works correctly regardless of how many desks the organization has. This handles common patterns like:
   - **Partial name:** `"cansados"` resolves to `"Dev - Cansados"`
   - **Accent-insensitive:** `"comunicacao"` resolves to `"Comunicação"`
   - **Token match:** `"premium"` resolves to `"Dev - Premium"`
   - **Multi-word (tokens in any order, separator-insensitive):** `"dev experimentos"` resolves to `"DEV - Experimentos"`

The fallback returns only the **highest-scoring group** of matches — so single-match terms resolve immediately, while ambiguous terms (multiple desks at equal score) return a disambiguation list.

**Behavior:**
- If exactly **1 desk** matches → auto-resolved, request proceeds normally.
- If **multiple desks** match at the same score → returns a list so you can be more specific or use `desk_id` directly.
- If **no match** → returns a clear error message.

**Fixed in v2.50.1 — exact name wins over a noisier partial match:** the direct search (step 1 above) matches `name` **or** `display_name` as a substring (e.g. `desk_name="Suporte"` also matches a desk named `"Suporte N2"`), which used to make a perfectly exact name ambiguous whenever a similarly-named desk existed. Now, when the direct search returns more than 1 desk, the MCP checks for an exact match (case/accent-insensitive) against `name` or `display_name`: if **exactly one** candidate matches exactly, that one is used directly — no disambiguation needed. If 0 or 2+ candidates match exactly, the behavior is unchanged (the full candidate list is returned for disambiguation).

This applies to: `create_ticket`, `update_ticket`, `list_tickets`, `search_stage`, `search_catalog_item`, `get_desk`, `list_desk_priorities`, and `list_desk_services_catalogs`.

**Appointment valorization resolution** (`create_appointment` and `update_appointment`): three additional name parameters resolve valorization IDs scoped to the ticket itself — no cross-organization ambiguity:
- `contract_name` → resolves to `contract_rider_id` (fuzzy match over `contract_riders[].contract.name` — returns the **rider ID**, not the contract ID)
- `loose_service_name` → resolves to `loose_service_id` (fuzzy match over available loose services)
- `shift_name` → resolves to `shift_id` (fuzzy match over available travel shifts for the ticket)

Resolution order is **contract → loose service → shift**: the contract is resolved first (when given by name or ID) so that its `contract.id` can filter shift candidates before the shift's own fuzzy match — this matters because the same client can have several contract renewals sharing the exact same shift name (e.g. three "Joinville" shifts under three different contracts), and only the contract filter tells them apart. When `attendance_kind=2` and the contract is known, only shifts of that same contract (or contract-less/generic ones) are considered; when `attendance_kind=1`, only contract-less shifts are considered — mirroring what the API itself accepts.

All three apply a stricter-than-generic-fuzzy resolution: a candidate only counts with a match score of 70+ (the term must match the start of a word in the name — a loose substring in the middle no longer resolves, closing a silent-wrong-match risk). 0 qualifying candidates → error (with up to 5 close-but-below-threshold suggestions, if any) and a pointer to the corresponding `get_ticket_*` tool; 1 candidate → resolved; 2+ candidates → resolved **only** when exactly one is an exact name match (score 100), otherwise a disambiguation list with IDs (shift ambiguity lines include the shift's scope and contract; contract ambiguity lines include the contract ID and its validity period). When both the ID field and the name field are given, the ID takes precedence and no extra API call is made.

The confirmation of a successfully created appointment (`201`) echoes back whichever contract/loose service/shift were actually used — the resolved name and ID when resolved by name, just the ID when passed directly by ID, and nothing when that field wasn't used. No extra API call is made for this — it only reflects what was already resolved in-memory before the write.

**Services catalog resolution** (all `*_services_catalog*` and `*_services_catalog_item*` tools): two additional name parameters resolve catalog and area IDs server-side using the API's built-in `ilike` filter (no client-side fuzzy):
- `services_catalog_name` → resolves to `services_catalog_id` via `GET /services-catalogs?name={value}&limit=50`
- `area_name` → resolves to `services_catalogs_area_id` via `GET /services-catalogs/{catalog_id}/areas?name={value}&limit=50`

Both apply the same 0/1/N behavior: 0 matches → error; 1 match → resolved; N matches → disambiguation list with IDs. When both the ID field and the name field are given, the ID takes precedence.

---

### get_billings_history
Returns the organization's billing history. Filters are all optional: billing period (`billing_start_date` + `billing_end_date`, mandatory in pair), due date period (`due_start_date` + `due_end_date`, mandatory in pair), client by ID (`client_id`) or name with fuzzy resolver (`client_name`), NFe number (`nfe_number`), ticket number (`ticket_number`), contract (`contract_id`) or contract group (`contract_group_id`, never both) and billing status (`type`). The response has 8 fields per billing (ID, Client, Billing date, Due date, NFe, Status, Value and Contracts — the contracts the billing charged) — a markdown table in `rich`, `|`-delimited rows (with a header line) in `compact` — plus the sum of `real_value` on the page EXCLUDING reversals (`reversal: true`), with a note of what was excluded. The endpoint returns only the record count (`X-Total-Items`), never a value total for the filter. If the page exceeds ~40k characters it is cut at a row boundary with the exact `offset`/`limit` to continue, and the page sum then covers only the rows shown (so continuation sums add up without double counting).

**Permissions:** Requires "Faturar serviços avulsos e contratos" + Tickets license. Returns **403** for users without billing permission.

**Slow report (v2.83.0):** single attempt of up to 50 s, no retry. On timeout (`**Código:** TIMEOUT`) the message asks for a smaller cut: a shorter period in `billing_start_date`/`billing_end_date` (or `due_*`), a filter by client, `contract_id` or `contract_group_id`, or a smaller `limit` (e.g. 50). With `client_name`, the client lookup gets a single attempt of up to 10 s; if it does not answer, the message asks for `client_id`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `billing_start_date` | string | no (pair) | — | Start of billing period (`YYYY-MM-DD`). Must be used with `billing_end_date`. |
| `billing_end_date` | string | no (pair) | — | End of billing period (`YYYY-MM-DD`). Must be used with `billing_start_date`. |
| `due_start_date` | string | no (pair) | — | Start of due date period (`YYYY-MM-DD`). Must be used with `due_end_date`. |
| `due_end_date` | string | no (pair) | — | End of due date period (`YYYY-MM-DD`). Must be used with `due_start_date`. |
| `client_id` | number | no | — | Filter by client ID. Takes precedence over `client_name`. |
| `client_name` | string | no | — | Client name (partial or exact) for fuzzy auto-resolution. Ignored when `client_id` is provided. |
| `nfe_number` | number | no | — | Filter by NFe number. |
| `ticket_number` | number | no | — | Filter by ticket number associated with the billing. |
| `contract_id` | number | no | — | Only billings that charged this contract. Cannot be combined with `contract_group_id` (local error). Find IDs with `list_contracts`. |
| `contract_group_id` | number | no | — | Only billings that charged this contract group. Cannot be combined with `contract_id`. |
| `type` | string | no | — | Billing status: `billed`, `reversed`, or `paid`. Omit for all statuses. |
| `offset` | number | no | 1 | Page number. |
| `limit` | number | no | 20 | Results per page (max 200). |

**Returns:** Markdown table with 8 columns — ID, Cliente, Data faturamento, Vencimento, NFe, Situação, Valor, Contratos — plus a page sum row (`Soma desta página (sem estornos)`) and pagination footer. Situação is derived: `reversal=true` → Estornado; `paid=true` → Pago; both false → Faturado. Monetary values formatted as `R$ X.XXX,XX`. The **Contratos** column lists `#id name` separated by `; ` (up to 3, then `+N`), with ` · grupo` for a contract group, and `—` for a billing with no contract (only one-off values). In `compact` it is the `contratos` field with IDs only (`#8;#12g`, `g` = group).

> **Contracts:** one billing can charge several contracts; a group billing lists the group, not its members; filtering by a **member** contract can come back empty (live check on 2026-12-01: a group member returned no billings although the group has some) — use `contract_group_id` for the group's billings (the `Contratos` column of a group billing lists the group and the contracts it charged). With `contract_id`/`contract_group_id` the page sum is the sum of the **billings** that charged the contract, not the contract's share of a multi-contract billing (a note says so). A page past the end (`X-Total-Items` > 0 but no rows) is reported as such, not as "no billings". A `403` distinguishes `40301` (missing permission) from `40304` (no Tickets license).

> **Page sum semantics:** `Soma desta página (sem estornos)` adds up `real_value` for the rows on the current page **excluding reversed billings** (`reversal=true`). A reversal is an in-place `UPDATE` on the billing record — the API returns its `real_value` as a **positive** number and there is no offsetting entry, so summing it would inflate the total and subtracting it would double-count (the reversed work can later be re-billed under a new `billing_id`). The product convention (internal report and native screen) is to **filter, not subtract**. When the page contains reversals, a note lists how many were excluded and their summed value. Note: `type: "paid"` does **not** exclude reversals (it filters by financial-integration status only) — use `type: "billed"` for a set with no reversals. The endpoint returns no monetary total for the filter, only the record count via the `X-Total-Items` header.

**Example:**
```json
{
  "billing_start_date": "2024-10-01",
  "billing_end_date": "2024-10-31",
  "type": "billed"
}
```

**Example response:**
```
**Faturamentos (1)**

| ID | Cliente | Data faturamento | Vencimento | NFe | Situação | Valor | Contratos |
|---|---|---|---|---|---|---|---|
| 2 | Zemlak-Cremin | 2024-10-10 | 2024-10-15 | 4310034 | Faturado | R$ 755,90 | #8 Contrato de horas acumuladas |

**Soma desta página (sem estornos):** R$ 755,90
```

---

### list_billing_cycles
Lists the installments (cycles) of contracts and contract groups: billing date, due date, contract (or group), rider (`#contract_rider_id`), whether it closes the cycle, whether it charges only the surplus, and the status (`Faturada #billing_id` or `Pendente`) with the contract value and surplus. Ordered by billing date. Use it to answer "which installments does this contract have and which were already charged". It does not return the rider number or the reference month, only the rider ID. For the effect of changing due date or automatic billing on future installments, use `preview_contract_billing`.

**Permissions:** Requires "Faturar serviços avulsos e contratos" + Tickets license (`403` code `40301` without the permission, `40304` without the license — the messages are distinct).

**Slow report (v2.83.0):** single attempt of up to 50 s, no retry. On timeout (`**Código:** TIMEOUT`) the message asks for a smaller cut: filter by `contract_id`, `contract_group_id` or client, a shorter `billing_start_date`/`billing_end_date` period, or a smaller `limit` (e.g. 50). With `client_name`, the client lookup gets a single attempt of up to 10 s; if it does not answer, the message asks for `client_id`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `contract_id` | number | no | — | Contract ID. Cannot be combined with `contract_group_id`. A **member** of a contract group has no installments of its own (they belong to the group): use `contract_group_id`. |
| `contract_group_id` | number | no | — | Contract group ID. Cannot be combined with `contract_id`. |
| `client_id` | number | no | — | Client ID. Takes precedence over `client_name`. |
| `client_name` | string | no | — | Client name (partial or exact) for fuzzy auto-resolution. |
| `billing_start_date` | string | no (pair) | — | Start of the installments' billing period (`YYYY-MM-DD`). Must be used with `billing_end_date`. |
| `billing_end_date` | string | no (pair) | — | End of the period (`YYYY-MM-DD`, ≥ start). Must be used with `billing_start_date`. |
| `type` | string | no | — | `billed` = already charged; `pending` = no billing yet (includes automatic-billing contracts). Sent to the API as `_type`. |
| `offset` | number | no | 1 | Page number. |
| `limit` | number | no | 20 | Results per page (max 200). |

**Returns:** `rich` table — ID, Faturamento, Vencimento, Contrato (`#id name`, ` · grupo` for a group), Aditivo, Fechamento (Sim/Não), Só excedente, Situação, Valor do contrato, Excedente — and pagination footer. `compact` (`id|fat|venc|contrato|sit|valor|exc`, contract as `#51` / `#9g`) is applied automatically above 50 rows. Over ~40k characters the list is cut at a row boundary with the exact `offset`/`limit` to continue.

> **Values exist only after billing:** `Valor do contrato` and `Excedente` are recorded when the installment is billed. A pending installment shows `—` (it is not zero); for the expected value use `list_pending_billings`. An empty list is not proof the contract does not exist: a member of a group, or a contract of another organization, returns empty (not 404); the message points to `contract_group_id`. A page past the end is reported with the last page number.

**Example:**
```json
{ "contract_group_id": 4, "type": "pending", "billing_start_date": "2026-01-01", "billing_end_date": "2026-03-31" }
```

**Example response:**
```
**Ciclos de faturamento (2)**

| ID | Faturamento | Vencimento | Contrato | Aditivo | Fechamento | Só excedente | Situação | Valor do contrato | Excedente |
|---|---|---|---|---|---|---|---|---|---|
| 2313 | 2026-02-01 | 2026-02-10 | #51 Contrato faturado A | #77 | Não | — | Faturada #3 | R$ 5.000,00 | R$ 0,00 |
| 2314 | 2026-03-01 | 2026-03-10 | #51 Contrato faturado A | #77 | Não | — | Pendente | — | — |

_Valor do contrato e excedente só existem depois de faturar: parcela pendente mostra — (não é zero). Para o valor previsto, use list_pending_billings._
```

---

### list_pending_billings
Lists the contract and contract-group installments not yet billed, with the calculated value. **This is not the organization's total to bill:** it does **not** include one-off values, extras and travel shifts ("deslocamentos"), contracts with automatic billing, clients in a batch billing running right now, or the own installments of a contract that is a group member (they belong to the group). The portal's "Faturamentos pendentes" report includes one-off values by default and only matches this list when you select just "Mostrar: Contratos"; it also hides zero-value rows by default, which appear here as `R$ 0,00` (the tool follows the API). Every response (rich, compact, empty or cut) opens with a fixed block, **"O que este relatório considera"**, saying exactly this, before the table. For all installments without a billing (automatic ones included) use `list_billing_cycles` with `type: pending`; for the extras of a ticket, `list_ticket_extra_values`.

**Permissions:** Requires "Faturar serviços avulsos e contratos" + Tickets license (`40301` × `40304` distinct). Values are never masked in this report.

**Slow report (v2.83.0):** single attempt of up to 50 s, no retry (on billing days a 200-row page can take 15–20 s). On timeout (`**Código:** TIMEOUT`) the message asks for a smaller cut: a smaller `limit` (e.g. 50), a filter by client, `contract_id` or `contract_group_id`, or an earlier `date` (the list brings installments up to `date`, so an earlier date brings fewer). With `client_name`, the client lookup gets a single attempt of up to 10 s; if it does not answer, the message asks for `client_id`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `date` | string | no | today | Base date (`YYYY-MM-DD`): installments pending up to it. A malformed date goes to the API and comes back as `422` with the field. |
| `date_type` | string | no | `base` | `base` = compares the billing date (an anticipated rider's installment enters when its billing date is up to **1 month after** `date`, so a future-dated row is expected); `due` = compares the due date. Switching `base` ↔ `due` can make rows disappear (not an error). Validated locally. |
| `client_id` | number | no | — | Client ID. Takes precedence over `client_name`. With consolidated billing, the child's or the parent's ID matches the same installments. |
| `client_name` | string | no | — | Client name (partial or exact) for fuzzy auto-resolution. |
| `contract_id` | number | no | — | Contract ID. Cannot be combined with `contract_group_id` (local error: the API would silently return `[]`). A group member returns empty. |
| `contract_group_id` | number | no | — | Contract group ID. Cannot be combined with `contract_id`. |
| `offset` | number | no | 1 | Page number. |
| `limit` | number | no | 20 | Results per page (max 200). |

**Returns:** the scope block, then a `rich` table — Cliente, Contrato (`#id name`, ` · grupo`), Modalidade, Ciclo, Faturamento, Vencimento, Fechamento, Só excedente, Valor do contrato, **Valor fixo mensal**, Excedente, Desconto (`R$` or `%`; a percentage arrives as a fraction, `0.1` → `10%`; a value above 1 is shown as an already-formed percentage, `15` → `15%`) and Valor total (after discount) — and the footer **`Soma desta página: R$ X (parcelas A–B de M; página P de N)`**. That sum covers **only the rows of the page** (it is not the pending total; when there are more pages the footer says `não é o total pendente; há mais N−P página(s)`, and when the API sends no valid item count on a full page or a page after the first it says `não é o total pendente; total de páginas desconhecido`), and ordering is not global (contracts first, then groups). When the client is in consolidated billing, the row shows the client that receives the charge (the parent). `compact` is applied automatically above 50 rows; over ~40k characters the list is cut at a row boundary (the sum then covers only the rows shown, and the scope block is never cut).

**Example:**
```json
{ "date": "2026-06-30", "date_type": "base", "client_id": 23 }
```

---

## Services Catalogs Tools

Manage the three-level catalog hierarchy: **catalog → area → item**. Catalogs and areas are containers; items are the SLA-bearing leaves that can be selected when creating tickets. All write operations require the **`service_catalogs_manage`** role ("Gerenciar catálogos de serviço").

> **No `get_*` shortcut exists.** The API does not expose `GET /services-catalogs/{id}`, `GET /services-catalogs-areas/{id}`, or `GET /services-catalogs-areas/{id}/items/{id}`. To retrieve details of a specific catalog, area, or item, use the corresponding `list_*` tool with the `name` filter.

> **Smart name resolution:** `services_catalog_name` and `area_name` are resolved server-side (API `ilike` filter, no fuzzy fallback). See [Smart Name Resolution](#smart-name-resolution).

### list_services_catalogs
List all service catalogs in the organization (org-wide configuration view). Use the `name` filter to locate a specific catalog.

**Different from** `list_desk_services_catalogs` (catalogs linked to one desk) and `search_catalog_item` (items selectable in tickets of a desk).

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | string | no | — | Filter by name (partial, case/accent-insensitive, server-side) |
| `offset` | number | no | 1 | Page number |
| `limit` | number | no | 20 | Results per page (max 200) |

**Returns:** List of catalogs with `id` and `name`. Header `X-Total-Items` for total count.

**Example:**
```json
{ "name": "Infra" }
```

### create_services_catalog
Create a new service catalog. The name must be unique across the organization (uniqueness validated only on create).

**Permissions:** Requires `service_catalogs_manage`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `name` | string | yes | — | Catalog name (unique org-wide) |

**Returns:** Created catalog with `id` and `name`.

**Example:**
```json
{ "name": "Infraestrutura" }
```

### update_services_catalog
Update the name of an existing service catalog.

**Permissions:** Requires `service_catalogs_manage`. Note: uniqueness is validated only on create — the update accepts duplicate names without error (API v2 behavior).

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `id` | number | yes | — | Catalog ID |
| `name` | string | yes | — | New catalog name |

**Example:**
```json
{ "id": 5, "name": "Infraestrutura TI" }
```

### delete_services_catalog
Remove (soft delete) a service catalog and **all** its areas and items in cascade.

**Permissions:** Requires `service_catalogs_manage`.

**Warning:** The deletion cascade silently deactivates all areas, items, and recurring activities that reference those items — including items currently in use by tickets. The pre-flight count is **informational only, not a gate**: it runs before the DELETE (afterwards the records are already inactive and no longer countable) and its result is only appended to the success message. There is no `confirm` / `dry_run` parameter — the DELETE always proceeds, even if the pre-flight fails.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `id` | number | yes | — | Catalog ID to delete |

**Example:**
```json
{ "id": 5 }
```

### list_services_catalog_areas
List active areas belonging to a service catalog. Use `services_catalog_id` (direct) or `services_catalog_name` (auto-resolved). Use the `name` filter to locate a specific area.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalog_id` | number | one of | — | Catalog ID (takes precedence over `services_catalog_name`) |
| `services_catalog_name` | string | one of | — | Catalog name for auto-resolution |
| `name` | string | no | — | Filter areas by name (partial, server-side) |
| `offset` | number | no | 1 | Page number |
| `limit` | number | no | 20 | Results per page (max 200) |

**Returns:** List of areas with `id`, `name`, and parent catalog name.

**Example:**
```json
{ "services_catalog_name": "Infraestrutura", "name": "Redes" }
```

### create_services_catalog_area
Create a new area inside a service catalog.

**Permissions:** Requires `service_catalogs_manage`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalog_id` | number | one of | — | Catalog ID (takes precedence over `services_catalog_name`) |
| `services_catalog_name` | string | one of | — | Catalog name for auto-resolution |
| `name` | string | yes | — | Area name (unique per catalog) |

**Example:**
```json
{ "services_catalog_name": "Infraestrutura", "name": "Servidores" }
```

### update_services_catalog_area
Update the name of an area inside a service catalog.

**Permissions:** Requires `service_catalogs_manage`.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalog_id` | number | one of | — | Catalog ID (takes precedence over `services_catalog_name`) |
| `services_catalog_name` | string | one of | — | Catalog name for auto-resolution |
| `id` | number | yes | — | Area ID |
| `name` | string | yes | — | New area name |

**Example:**
```json
{ "services_catalog_id": 1, "id": 10, "name": "Servidores Linux" }
```

### delete_services_catalog_area
Remove (soft delete) an area and **all** its items in cascade.

**Permissions:** Requires `service_catalogs_manage`.

**Warning:** All items in the area are deactivated. The pre-flight count is **informational only, not a gate** — it runs before the DELETE just to report the number of affected items; there is no confirmation step and the DELETE always proceeds.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalog_id` | number | one of | — | Catalog ID (takes precedence over `services_catalog_name`) |
| `services_catalog_name` | string | one of | — | Catalog name for auto-resolution |
| `id` | number | yes | — | Area ID to delete |

**Example:**
```json
{ "services_catalog_id": 1, "id": 10 }
```

### list_services_catalog_items
List active items in a service catalog area. Use `services_catalogs_area_id` (direct) or the combination `area_name` + `services_catalog_id`/`services_catalog_name`.

**Different from** `search_catalog_item` which is desk-scoped (items selectable in tickets of a specific desk).

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalogs_area_id` | number | one of | — | Area ID (takes precedence over `area_name`) |
| `area_name` | string | one of | — | Area name for auto-resolution (requires catalog id or name) |
| `services_catalog_id` | number | — | — | Catalog ID (used in area resolution; takes precedence over `services_catalog_name`) |
| `services_catalog_name` | string | — | — | Catalog name for auto-resolution |
| `name` | string | no | — | Filter items by name (partial, server-side) |
| `offset` | number | no | 1 | Page number |
| `limit` | number | no | 20 | Results per page (max 200) |

**Returns:** List of items with `id`, `name`, parent area/catalog names, `start_time` (SLA atendimento), `end_time` (SLA solução).

**Example:**
```json
{ "area_name": "Redes", "services_catalog_name": "Infraestrutura" }
```

### create_services_catalog_item
Create a new item in a service catalog area.

**Permissions:** Requires `service_catalogs_manage`.

**SLA fields:** `start_time` = attendance deadline (SLA de atendimento); `end_time` = solution deadline (SLA de solução). Format `"HH:MM"` with hours 0–999 (e.g. `"120:30"` = 120 h 30 min). `end_time` must be >= `start_time`. Both fields are required by the API (the Swagger declares `required: []` but the model enforces them).

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalogs_area_id` | number | one of | — | Area ID (takes precedence over `area_name`) |
| `area_name` | string | one of | — | Area name for auto-resolution |
| `services_catalog_id` | number | — | — | Catalog ID (used in area resolution) |
| `services_catalog_name` | string | — | — | Catalog name for auto-resolution |
| `name` | string | yes | — | Item name |
| `start_time` | string | yes | — | SLA de atendimento (`HH:MM`, hours 0-999) |
| `end_time` | string | yes | — | SLA de solução (`HH:MM`, hours 0-999, >= `start_time`) |

**Example:**
```json
{
  "services_catalogs_area_id": 10,
  "name": "Troca de Switch",
  "start_time": "08:00",
  "end_time": "24:00"
}
```

### update_services_catalog_item
Update an item in a service catalog area (partial update — only provided fields are sent).

**Permissions:** Requires `service_catalogs_manage`.

At least one of `name`, `start_time`, or `end_time` must be provided. SLA format and `end_time >= start_time` constraint apply when both time fields are supplied.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalogs_area_id` | number | one of | — | Area ID (takes precedence over `area_name`) |
| `area_name` | string | one of | — | Area name for auto-resolution |
| `services_catalog_id` | number | — | — | Catalog ID (used in area resolution) |
| `services_catalog_name` | string | — | — | Catalog name for auto-resolution |
| `id` | number | yes | — | Item ID |
| `name` | string | no | — | New item name |
| `start_time` | string | no | — | New SLA de atendimento (`HH:MM`) |
| `end_time` | string | no | — | New SLA de solução (`HH:MM`, >= `start_time`) |

**Example:**
```json
{ "services_catalogs_area_id": 10, "id": 50, "end_time": "48:00" }
```

### delete_services_catalog_item
Remove (soft delete) a service catalog item. No cascade — items are leaf nodes.

**Permissions:** Requires `service_catalogs_manage`.

**Warning:** An item in use by tickets is silently deactivated (no blocking, no confirmation prompt). There is no pre-flight count for items.

**Parameters:**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `services_catalogs_area_id` | number | one of | — | Area ID (takes precedence over `area_name`) |
| `area_name` | string | one of | — | Area name for auto-resolution |
| `services_catalog_id` | number | — | — | Catalog ID (used in area resolution) |
| `services_catalog_name` | string | — | — | Catalog name for auto-resolution |
| `id` | number | yes | — | Item ID to delete |

**Example:**
```json
{ "services_catalogs_area_id": 10, "id": 50 }
```

## Organization Groups Tools

Read-only tools for inspecting the organization's structure: attendant groups (technical groups — SLA expedients, linked desks/clients/users) and permission groups (role groups — which permissions they grant, their members, and which attendant groups they're linked to). Use `list_technical_groups`/`list_role_groups` to discover IDs — the API does not support filtering these endpoints by name — then drill down with the `get_*`/`list_*_*` tools below. The `technical_group_id` discovered here also feeds `technical_group_id`/`technical_group_name` in `create_user`/`update_user` and `technical_group_ids` in `create_knowledge`/`update_knowledge`.

### list_technical_groups
List the organization's attendant groups (technical groups): ID and name. The API does **not** accept a name/search filter on this endpoint — only pagination (`offset`/`limit`); to find a specific group, paginate (up to `limit: 200`) and look for the name in the response. Requires the "Gerenciar mesas de serviços" permission.

**Parameters:**
- `offset` (number, optional): Page number (default: 1)
- `limit` (number, optional): Results per page (default: 20, max: 200)

**Returns:** Markdown list with `id` and `name` per group.

**Example:**
```json
{ "limit": 50 }
```

### get_technical_group
Get the detail of an attendant group by ID: name, description, whether it has an attendance compromise (`has_compromise`), periodic appointment-hours email setting, and expedients (start/end time, weekdays, holiday flag). Pass `show_departments: true` to also include the linked departments (id, name) — off by default. `technical_group_id` must come from a `list_technical_groups` row (the API does not accept name search on either endpoint).

**Parameters:**
- `technical_group_id` (number, required): Attendant group ID (from `list_technical_groups`)
- `show_departments` (boolean, optional): Include linked departments. Default: `false`

**Returns:** Markdown with description (truncated at 800 chars), compromise flag, periodic-hours setting, expedients list and, when requested, the departments list.

**Example:**
```json
{ "technical_group_id": 219, "show_departments": true }
```

### list_technical_group_desks
List the desks (service queues) linked to an attendant group. Requires the "Gerenciar mesas de serviços" permission.

**Parameters:**
- `technical_group_id` (number, required): Attendant group ID (from `list_technical_groups`)
- `offset` / `limit` (number, optional): Pagination (default 20, max 200)

**Returns:** Markdown list with `id`, internal name, display name, active status and appointment type per desk.

**Example:**
```json
{ "technical_group_id": 10 }
```

### list_technical_group_clients
List the clients linked to an attendant group. Requires the "Gerenciar mesas de serviços" permission.

**Parameters:**
- `technical_group_id` (number, required): Attendant group ID (from `list_technical_groups`)
- `offset` / `limit` (number, optional): Pagination (default 20, max 200)

**Returns:** Markdown list with `id`, name, corporate name (`social`), CNPJ (`social_revenue`) and active status per client.

**Example:**
```json
{ "technical_group_id": 10 }
```

### list_technical_group_users
List the users/attendants that belong to an attendant group. This endpoint was already used internally by `search_user`'s non-admin fallback, but had no dedicated tool until now. Requires the "Gerenciar mesas de serviços" permission.

**Parameters:**
- `technical_group_id` (number, required): Attendant group ID (from `list_technical_groups`)
- `offset` / `limit` (number, optional): Pagination (default 20, max 200)

**Returns:** Markdown list with name, e-mail, type (Cliente/Atendente/Administrador), active status, last login (`Nunca` when `null`) and 2FA status per user.

**Example:**
```json
{ "technical_group_id": 10 }
```

### list_role_groups
List the organization's permission groups (role groups): ID, name and whether the group can be deleted (`deletable` — default organization groups, such as "Administrador" and "Clientes", cannot). The API does **not** accept a name/search filter — only pagination. Requires the "Gerenciar grupos de permissão" permission.

**Parameters:**
- `offset` / `limit` (number, optional): Pagination (default 20, max 200)

**Returns:** Markdown list with `id`, name and whether the group is deletable.

**Example:**
```json
{ "limit": 50 }
```

### get_role_group
Get the detail of a permission group by ID: name, description, whether it's deletable, and the `roles[]` it grants (id, name, description of each permission). `role_group_id` must come from a `list_role_groups` row.

**Parameters:**
- `role_group_id` (number, required): Permission group ID (from `list_role_groups`)

**Returns:** Markdown with description, deletable flag and the list of granted permissions (description truncated at 200 chars; omitted entirely in compact verbosity).

**Example:**
```json
{ "role_group_id": 116 }
```

### list_role_group_users
List the users that belong to a permission group. Optional `email` filter (up to 255 chars). **Note:** the Swagger incorrectly documents the item's `id` as "ID do grupo de permissões" — it is actually the **user**'s ID, as the endpoint's own example shows. Requires the "Gerenciar grupos de permissão" permission.

**Parameters:**
- `role_group_id` (number, required): Permission group ID (from `list_role_groups`)
- `email` (string, optional, max 255 chars): Filter users by e-mail
- `offset` / `limit` (number, optional): Pagination (default 20, max 200)

**Returns:** Markdown list with name, e-mail, type (Cliente/Atendente/Administrador), active status, last login, 2FA status and the user's attendant group (`technical_group_id`).

**Example:**
```json
{ "role_group_id": 116, "email": "ana@example.com" }
```

### list_role_group_technical_groups
List the attendant groups (technical groups) linked to a permission group.

**Parameters:**
- `role_group_id` (number, required): Permission group ID (from `list_role_groups`)
- `offset` / `limit` (number, optional): Pagination (default 20, max 200)

**Returns:** Markdown list with `id` and `name` per attendant group.

**Example:**
```json
{ "role_group_id": 116 }
```

## API Endpoints Used

The MCP server integrates with the following Tiflux API v2 endpoints:

- `GET /tickets` - List tickets (filters incl. `search`, `update_start_datetime`/`update_end_datetime`, `sla_expiring_before`, `group_by` — by period, desk, responsible, stage, client, status, creation channel (`origin`, v2.96.0) and period × responsible; each item carries `sla_info` with the SLA deadlines and, since the API release of 2026-12-16, `created_by { id, name }` (`null` when created without a user), shown as `Criado por` by `list_tickets` (v2.98.0); also read in pages of 200, up to 10, by the catalog, SLA and requestor `group_by` of `list_tickets`)
- `GET /tickets/{id}` - Retrieve ticket details (`created_by { id, name }` gives the `Criado por` name and `chats [...]` the `Chats vinculados` line of `get_ticket`, v2.96.0; only with an older API without `created_by` does `get_ticket` fall back to `GET /users/{created_by_id}`; also read by `get_tickets_conversations` for each ticket of the batch, v2.89.0)
- `POST /tickets` - Create new tickets (supports multipart with file attachments via `files_base64`; `requestor_id` body field links existing requestor; `requestor_ramal`, `equipment_id` and `equipment_group_id` sent by `create_ticket` since v2.89.0; `pre_ticket_id` converts a pre-ticket since v2.93.0 — not yet in the public Swagger as of 2026-12-15, live in production; since the API release of 2026-12-16 the 422 `detail` lists **all** missing required fields at once)
- `PUT /tickets/{id}` - Update existing tickets (supports `requestor_id` to change the ticket's requestor; `followers` replaces the full list; `stopped`/`stop_answer` pause or resume the SLA; `ticket_reference_number` sets the parent ticket; `client_id` is never sent — the API rejects it)
- `PUT /tickets/{id}/entities` - Update ticket custom fields (`200`, or `207` with `error_code` 20701 and one error per rejected item — shown as a partial update)
- `PUT /tickets/{ticket_number}/cancel` - Cancel specific ticket
- `PUT /tickets/{ticket_number}/close` - Close specific ticket (since the API release of 2026-12-16 the 422 `42206` lists all missing required fields in `detail`)
- `PUT /tickets/{ticket_number}/reopen` - Reopen closed or canceled ticket (supports optional `disapproval_reason`)
- `POST /tickets/{ticket_number}/answers` - Create ticket answer (client communication)
- `GET /tickets/{ticket_number}/answers` - List ticket answers (client communications), paginated (also read by `get_tickets_conversations` with `limit=200`, v2.89.0)
- `GET /tickets/{ticket_number}/answers/{id}` - Get specific ticket answer with attached files
- `DELETE /tickets/{ticket_number}/answers/{id}` - Remove a ticket answer (`delete_ticket_answer`)
- `POST /tickets/{ticket_number}/client-answers` - Create an answer on behalf of the client (`create_client_answer`). Multipart: `name`, `author_name`, `files[]` (up to 10, 25MB each). Administrators only.
- `DELETE /ticket_answers/{ticket_answer_id}/files/{id}` - Remove a file from a ticket answer (`delete_ticket_answer_file`)
- `GET /tickets/{ticket_number}/histories` - Get ticket event history (timeline) with optional filters
- `GET /tickets` - List tickets with filters (supports `requestor_ids`, `requestor_email`, `services_catalogs_item_ids`, `priority_ids` query params; every `*_ids` filter accepts at most 15 IDs without duplicates — the MCP dedups and cuts with a warning; `requestor_email` is compared exactly, so the MCP sends it in lowercase; response includes `services_catalog` and `priority` per ticket). Also supports `group_by` for aggregated counts — 12 exact values: `day`, `week`, `month`, `desk`, `responsible`, `stage`, `client`, `status`, `origin` (creation channel, v2.96.0 — `{ period: <channel label>, count }`), `day,responsible`, `week,responsible`, `month,responsible` — and returns `{ group_by, date_type, total, buckets: [...] }` instead of a ticket list. Buckets are `{period, count}` for `day`/`week`/`month`/`desk`; the dimension buckets also carry the ID (`responsible_id`, `client_id`, `stage_id`, `status_id`), `stage`/`status` carry the `desk` too, and period × responsible carries `responsible` + `responsible_id` (see "`group_by` by dimension and by period × responsible" under `list_tickets`). **Note:** `group_by` and the aggregated response shape are not documented in the public Swagger as of 2026-11-23; the feature was added in api_rails ticket #96694 and is live in production for `day`/`week`/`month`/`desk`; the dimension and period × responsible values require the API release that accepts them (an older API answers `422`). Used internally by `get_tickets_comparison` (2 calls per invocation, which still accepts only `day`/`week`/`month`/`desk`) and `list_tickets` (with `group_by` param). A documentation request has been registered with the API team. Each list item's `sla_info.attend_sla`/`attend_sla_solution` (verdict on closed tickets), `created_at`/`sla_info.solved_in_time` (duration) and `last_answer_type` are shown by `list_tickets` in both modes (v2.81.0). The catalog values of `list_tickets` `group_by` (`catalog`, `catalog_area`, `catalog_item`, v2.89.0) and the SLA/requestor values (`sla`, `responsible,sla`, `desk,sla`, `requestor`, v2.90.0) are **not** sent to the API: the MCP pages the slice (`limit=200`, `offset` 1..N, up to 10 pages) and counts by each ticket's `services_catalog`, `sla_info.attend_sla_solution`/`attend_sla` or `requestor`.
- `GET /clients` - Search/list clients (`search_client`, `list_clients`, and `client_name` auto-resolve in `list_tickets` and `create_ticket`); `X-Total-Items` → `list_clients` header `N de TOTAL` (v2.81.0)
- `GET /clients/{id}` - Get client details (`get_client`)
- `POST /clients` - Create a new client (`create_client`)
- `PUT /clients/{id}` - Update client fields (`update_client`)
- `PUT /clients/{id}/entities` - Update client custom fields (`update_client_entities`)
- `GET /clients/{id}/desks` - List desks associated with a client (`get_client_desks`)
- `GET /clients/{id}/technical-groups` - List technical groups associated with a client (`get_client_technical_groups`)
- `POST /clients/{id}/users` - Create a portal user for a client (`create_client_user`)
- `POST /clients/{id}/email_tickets_permissions` - Add authorized email/domain for a client (`add_client_email_permission`)
- `GET /clients/{client_id}/addresses` - List addresses of a client (`list_client_addresses`)
- `POST /clients/{client_id}/addresses` - Create an address for a client (`create_client_address`)
- `GET /clients/{client_id}/addresses/{id}` - Get a specific address of a client (`get_client_address`)
- `PUT /clients/{client_id}/addresses/{id}` - Update an address of a client (`update_client_address`)
- `DELETE /clients/{client_id}/addresses/{id}` - Remove an address from a client (`delete_client_address`)
- `GET /clients/{client_id}/files` - List files attached to a client, with X-Total-Items (`list_client_files`)
- `GET /clients/{client_id}/files/{id}` - Get a client file with temporary download link (`get_client_file`)
- `GET /clients/{client_id}/contacts` - List contacts of a client (`list_client_contacts`)
- `POST /clients/{client_id}/contacts` - Create a contact for a client (`create_client_contact`)
- `GET /clients/{client_id}/contacts/{id}` - Get a specific contact of a client (`get_client_contact`)
- `PUT /clients/{client_id}/contacts/{id}` - Update a contact of a client (`update_client_contact`)
- `DELETE /clients/{client_id}/contacts/{id}` - Remove a contact from a client (`delete_client_contact`)
- `GET /requestors` - Search requestors with server-side filtering (`search_requestor`, and `requestor_name`/`requestor_email` auto-resolve in `create_ticket` and `update_ticket`). Used as fallback when the client-scoped route returns 403 or when no `client_id` is available.
- `GET /clients/{client_id}/requestors` - Client-scoped requestor listing/search. Powers `list_requestors`. **Primary route** for `requestor_name`/`requestor_email` auto-resolve in `create_ticket` and `update_ticket` when `client_id` is known (scoped-first since v2.37.0, eliminates ticket #98515 class of bug). Falls back to global `GET /requestors` on 403. `X-Total-Items` → `list_requestors` header `N de TOTAL` (v2.81.0).
- `GET /clients/{client_id}/requestors/{id}` - Get a single requestor of a client (`get_requestor`; `include_entity_fields` for custom fields).
- `POST /clients/{client_id}/requestors` - Create a requestor in a client (`create_requestor`). Required: `name`; `email` only when the organization enforces e-mail on requestor registration.
- `PUT /clients/{client_id}/requestors/{id}` - Update a requestor (`update_requestor`, partial).
- `PUT /clients/{client_id}/requestors/{id}/entities` - Update a requestor's custom fields (`update_requestor_entities`).
- `DELETE /clients/{client_id}/requestors/{id}` - Delete a requestor of a client (`delete_requestor`). Irreversible. Requires "Gerenciar clientes e grupos de recursos".
- `POST /users` - Create a new user/agent (`create_user`). Admin-only — returns 403 for non-admin keys.
- `GET /users/{id}` - Get user details (`get_user`; `get_ticket` only falls back to it for the `Criado por` name when the API does not return `created_by`). Admin-only.
- `PUT /users/{id}` - Update user fields (`update_user`, partial). Admin-only.
- `PUT /users/profile` - Update the authenticated user's own profile: `name`, `extension` (integer), `telephone`, `country_code` (`update_my_profile`). The API also accepts `email`, but the MCP blocks e-mail changes.
- `GET /users` - Search users (used by `search_user`, `responsible_name` auto-resolve, and as level 3 of the `search_requestor` fallback chain — the matched user's email becomes `requestor_email`). Returns 403 for non-admin users — handled automatically by the fallback below.
- `GET /users/me` - Current authenticated user (used as the final level of the `search_requestor` chain — suggests opening the ticket as yourself via `requestor_email`).
- `GET /technical-users` - Search technical attendants with server-side filtering by name, email, desk_id, client_id (`search_technical_user`). **Does not require user management permission** — works for admin and non-admin. **Primary path** for `responsible_name` auto-resolve in `create_ticket`, `update_ticket`, `list_tickets`. Note: absent from the public swagger.json as of 2026-06-18 but live in production.
- `GET /technical-groups` - List attendant groups: `id`, `name` (`list_technical_groups`; also used by `search_user` non-admin fallback and as fallback for `responsible_name` resolution when `/technical-users` returns 404/403; and by `get_knowledge` for the names of the groups with access, only when the article has groups). No name/search filter — pagination only. Header `X-Total-Items`. Requires "Gerenciar mesas de serviços" permission.
- `GET /technical-groups/{id}` - Get the detail of an attendant group: description, compromise flag, periodic-hours setting, expedients and, with `show_departments=true`, linked departments (`get_technical_group`). No formal schema in the Swagger (only `example`). Requires "Gerenciar mesas de serviços" permission.
- `GET /technical-groups/{id}/desks` - List desks linked to an attendant group (`list_technical_group_desks`). Header `X-Total-Items`. Requires "Gerenciar mesas de serviços" permission.
- `GET /technical-groups/{id}/clients` - List clients linked to an attendant group (`list_technical_group_clients`). Header `X-Total-Items`. Requires "Gerenciar mesas de serviços" permission.
- `GET /technical-groups/{id}/users` - List users in an attendant group (`list_technical_group_users`; also the non-admin fallback for `search_user` — deduplicated, fuzzy-matched). Header `X-Total-Items`. Requires "Gerenciar mesas de serviços" permission.
- `GET /role-groups` - List the organization's permission groups: `id`, `name`, `deletable` (`list_role_groups`). No name/search filter — pagination only. Header `X-Total-Items`. Requires "Gerenciar grupos de permissão" permission.
- `GET /role-groups/{id}` - Get the detail of a permission group, including the `roles[]` it grants (`get_role_group`). Requires "Gerenciar grupos de permissão" permission.
- `GET /role-groups/{id}/users` - List users of a permission group, with optional `email` filter (`list_role_group_users`). **Note:** the Swagger's item schema mislabels `id` as the permission group's ID — it's actually the user's ID. Header `X-Total-Items`. Requires "Gerenciar grupos de permissão" permission.
- `GET /role-groups/{id}/technical-groups` - List attendant groups linked to a permission group (`list_role_group_technical_groups`). Header `X-Total-Items`. Requires "Gerenciar grupos de permissão" permission.
- `GET /departments` - List organization departments with optional name search (`list_departments`). Admin: all active; non-admin: only linked to attendant group
- `GET /desks` - Search/list desks (used by Smart Name Resolution and `list_desks`)
- `GET /desks/{id}` - Get full desk configuration (`get_desk`)
- `POST /desks` - Create a service desk (`create_desk`). Required: `name`, `display_name`, `description`. 201 has the same shape as `GET /desks/{id}`. Requires "Gerenciar mesas de serviços" + Tickets License. No `DELETE /desks` exists in API v2.
- `GET /desks/{id}/priorities` - Get desk priorities (`list_desk_priorities`, `update_ticket` priority_name resolution, `list_tickets` priority_name resolution)
- `GET /desks/{id}/services-catalogs` - Get desk service catalogs (`list_desk_services_catalogs`)
- `GET /desks/{id}/stages` - Get desk stages (`list_tickets`/`update_ticket` request `limit=200` when resolving `stage_name`)
- `GET /desks/{id}/services-catalogs-items` - Get service catalog items (without filters lists all the desk's items, total in `X-Total-Items`; supports `?name` for server-side search by catalog/area/item name; used by `search_catalog_item` and the `list_tickets` `catalog_query` resolver)
- `POST /tickets/{ticket_number}/internal_communications` - Create internal communication
- `GET /tickets/{ticket_number}/internal_communications` - List internal communications (`X-Total-Items` → header `N de TOTAL`, v2.81.0; also read by `get_tickets_conversations` with `include_internal_communications`, v2.89.0)
- `GET /tickets/{ticket_number}/internal_communications/{id}` - Get specific internal communication
- `PUT /tickets/{ticket_number}/internal_communications/{id}` - Update internal communication text (`update_internal_communication`)
- `DELETE /tickets/{ticket_number}/internal_communications/{id}` - Remove an internal communication (`delete_internal_communication`)
- `GET /tickets/{ticket_number}/files` - Get ticket attached files (`file_name`, `content_type`, `size`, `url`; paginated via `offset`/`limit`, API default 20 — the MCP asks for 200; header `X-Total-Items`)
- `POST /tickets/{ticket_number}/files` - Upload files to an existing ticket (`upload_ticket_files`)
- `DELETE /tickets/{ticket_number}/files/{id}` - Remove a file attached to a ticket (`delete_ticket_file`)
- `GET /tickets/{ticket_number}/stages-slas` - Get ticket stages history with SLA outcomes
- `GET /tickets/{ticket_number}/service-types` - List service types available for valorization of a ticket appointment (contract riders and loose services). Used by `get_ticket_service_types` and by `create_appointment` for `loose_service_name`/`contract_name` resolution.
- `GET /tickets/{ticket_number}/shifts` - List displacements available for valorization of a ticket appointment (travel/visit costs, filterable by contract_id). Used by `get_ticket_shifts` and by `create_appointment` for `shift_name` resolution.
- `GET /tickets/{ticket_number}/checklists` - List checklists (forms) of a ticket with all fields and fill state (`get_ticket_checklists`; paginated via `offset`/`limit`; header `X-Total-Items` for total count)
- `GET /tickets/{ticket_number}/extra-values` - List extra values (charged to the client) of a ticket (`list_ticket_extra_values`; paginated via `offset`/`limit`; header `X-Total-Items`)
- `GET /tickets/{ticket_number}/internal-costs` - List internal costs (not charged to the client) of a ticket (`list_ticket_internal_costs`; paginated via `offset`/`limit`; header `X-Total-Items`)
- `GET /tickets/{ticket_number}/shift-entries` - List the displacements and rides entered on a ticket, one item per appointment (`list_ticket_shift_entries`; paginated via `offset`/`limit`; headers `X-Total-Items`, `X-Total-Loose-Value`, `X-Total-Contract-Value`)
- `POST /tickets/{ticket_number}/merge` - Merge a ticket into another; the merged ticket is cancelled, irreversible (`merge_ticket`)
- `PUT /tickets/{ticket_number}/checklists/{id}/items/{index}` - Fill or clear a single checklist field (`update_ticket_checklist_item`; payload: `{ value }` for text/textarea/value/radio or `{ options: [{id, checked}] }` for checkbox; `{ value: null }` clears any field)
- `POST /tickets/{ticket_number}/appointments` - Create a ticket appointment. Supports 9 valorization fields: `attendance` (1/2/3), `attendance_kind` (1/2), `contract_rider_id`, `loose_service_id`, `shift_id`, `shift_owner_ticket_number`, `guarantee`, `value`, `external_user_name`. Plus 3 name-resolution params: `shift_name`, `loose_service_name`, `contract_name`.
- `DELETE /tickets/{ticket_number}/appointments/{id}` - Delete a ticket appointment (204, no body; the ticket duration is recalculated). Used by `delete_appointment`, without retry, after reading `GET /tickets/{ticket_number}/appointments` to confirm the ID.
- `PUT /tickets/{ticket_number}/appointments/{id}` - Partial edit of a ticket appointment (accepts PATCH too); returns the full appointment (same view as the list). Used by `update_appointment`, which reads `GET /tickets/{ticket_number}/appointments` first for the before/after.
- `GET /appointments` - List global appointments across all tickets with server-side filters (user_ids, desk_ids, client_ids, contract_ids, contract_group_ids, start_date, end_date, include_valorization); returns X-Total-Items header. Response includes `external_user_name`, `valorization.shift_owner_ticket`, and `contract` at the item top level (view :global). Used by `list_appointments_global` and `list_appointments_report`.
- `GET /tickets/{ticket_number}/appointments` - List ticket appointments with filters; returns X-Total-Items header. Response includes `external_user_name` and `valorization.shift_owner_ticket`. Used by `list_appointments` and by `update_appointment`/`delete_appointment` ("before" read).
- `GET /tickets/{ticket_number}/pre-appointments` - List open (in-progress) time records for a ticket; returns X-Total-Items header. Requires "Criar e editar apontamentos" permission and Tickets license. Used by `list_pre_appointments`.
- `POST /tickets/{ticket_number}/pre-appointments?_action=play|stop` - Start or pause the authenticated user's stopwatch on a ticket (`control_pre_appointment`)
- `GET /chats/{id}` - Retrieve chat details. `origin` is an object `{ integration_id, _type, fields }`; displayed as `_type`. `assumed_at` synthesized for legacy chats (may differ from listing). `department.selected_at` shown as "Entrou na fila em" (v2.81.0)
- `GET /chats/inbox` - List inbox chats. `origin` object → `_type`; `assumed_at` always null (unassumed chats)
- `GET /chats/mine` - List chats assigned to the authenticated user. `origin` object → `_type`; `assumed_at` raw column
- `GET /chats/in_attendance` - List chats currently in attendance. `origin` object → `_type`; `assumed_at` raw column
- `GET /chats/archived` - List archived (finished or canceled) chats. `origin` object → `_type`; `assumed_at` raw column. `X-Total-Items` → header `N de TOTAL`; `department.selected_at` → "Entrou na fila em"; `created_at_*`/`finished_at_*` are applied before the total (v2.81.0); `order_by` (`updated_at`/`finished_at`/`created_at`, descending) is sent with the field of the date filter
- `GET /chats/{id}/messages` - List messages of a chat in chronological order (`list_chat_messages`). Optional `include_image_transcription=true` returns the AI image descriptions (`media.transcription`)
- `PUT /chats/{id}` - Update a chat (transfer attendant/department, link ticket)
- `POST /chats/send_message` - Send a WhatsApp message (free text or HSM template); reuses an open chat with the number on the same integration, otherwise creates one; optional `chat_flux_id` puts the chat on a chatbot step
- `PUT /chats/{id}/archive` - Finish (archive) a chat
- `PUT /chats/{id}/cancel` - Cancel (discard) a chat, no body; 202 with `job_id`, processed asynchronously (`cancel_chat`)
- `GET /entities` - List custom field groups (`list_entities`)
- `GET /entities/{id}` - Custom field group details, including `desk_ids` (`get_entity`; also read by `update_entity` before `add_desk_ids`/`remove_desk_ids`)
- `GET /entities/{entity_id}/fields` - List custom subfields of an entity (`list_entity_fields`)
- `GET /entity_fields/{entity_field_id}/options` - List options of a single_select/checkbox field (`list_entity_field_options`)
- `POST /entities` - Create a custom field group, optionally linked to a services catalog/area/item, desks or an equipment type (`create_entity`). Requires `manage_entities` role; catalog/ticket/equipment `applied_in` also requires a Tickets license
- `PUT /entities/{id}` - Partially update a custom field group: rename, change description/desks/equipment type/menu_item, activate/inactivate (`update_entity`). `desk_ids` replaces the whole list (`[]` = all desks); `add_desk_ids`/`remove_desk_ids` are merged by the MCP before the PUT. `applied_in` and the catalog link are immutable (400 if sent)
- `POST /entities/{entity_id}/fields` - Create a subfield (entity_field); accepts inline `options[]` for single_select/checkbox (`create_entity_field`). Omitting `options` on those types auto-creates a "Padrão" placeholder option
- `GET /entities/{entity_id}/fields/{id}` - Get one subfield (`get_entity_field`; for single_select/checkbox also reads `GET /entity_fields/{id}/options`)
- `PUT /entities/{entity_id}/fields/{id}` - Partially update a subfield: rename, change `required` (`update_entity_field`). `field_type` is immutable (400 if sent)
- `POST /entity_fields/{entity_field_id}/options` - Add an option to a single_select/checkbox subfield (`create_entity_field_option`)
- `PUT /entity_fields/{entity_field_id}/options/{id}` - Rename an option of a single_select/checkbox subfield (`update_entity_field_option`). **Note:** there is no DELETE for entity, entity_field or entity_field_option in the API v2 at any level — corrections go through these `update_*` tools or the portal; the reversible way to "undo" a group is `update_entity { active: false }`
- `GET /knowledges` - List knowledge base articles with optional search/folder filter (`list_knowledges`). Without "Gerenciar base de conhecimento" permission: public + attendant group only; with permission: all
- `GET /knowledges/{id}` - Fetch full detail of a knowledge article by ID (`get_knowledge`). Returns `description` converted from HTML to Markdown. Also read by `update_knowledge` before the `PUT` (`expected_updated_at` check, "Versão anterior" and the `add_*`/`remove_*` merge). Returns `client_ids`, `technical_group_ids` and `services_catalogs_item_ids` (shown by `get_knowledge`), but not `knowledge_folder_ids`
- `POST /knowledges` - Create a new knowledge base article (`create_knowledge`). Accepts Markdown in `description` (converted to HTML before sending). Requires "Gerenciar conhecimento" permission
- `PUT /knowledges/{id}` - Partially update an existing knowledge base article (`update_knowledge`). Only fields provided are sent. Sending `description` creates a new version. Requires "Gerenciar conhecimento" permission. **Note:** was absent from the public Swagger snapshot as of 2026-09-01 — the contract (verb, field names, partial-update and validation semantics) was confirmed empirically against the live API on 2026-09-01. The 2026-09-23 snapshot documents the endpoint, confirming the 8 accepted fields match `update_knowledge`'s contract exactly
- `DELETE /knowledges/{id}` - Archive (soft-delete) a knowledge base article (`delete_knowledge`). Sets `archived: true` (content and versions kept) and unlinks from all folders. Irreversible via API (restorable in the TiFlux app). Requires "Gerenciar conhecimento" permission
- `GET /knowledge-folders/{id}` - Fetch full detail of a knowledge folder by ID (`get_knowledge_folder`). Returns title, description, icon, tags, total article count, and list of visible articles. Also read by `create_knowledge` (one call per folder) to refuse a same-title article and show the folder names
- `PUT /knowledge-folders/{id}` - Partially update an existing knowledge folder: title, description, icon, tags (`update_knowledge_folder`). Only fields provided are sent. `icon: null` explicitly clears the folder's icon (distinct from omitting the field, which preserves it). Does not alter the folder's articles. Requires "Gerenciar conhecimento" permission
- `GET /knowledge-folders` - List knowledge base folders (`list_knowledge_folders`; a `search` with `>` or `/` matches the last level's exact title). Also called once per request by `list_knowledges` (`limit=200`) for the folder names
- `POST /knowledge-folders` - Create a new knowledge base folder (`create_knowledge_folder`). Required: `title`. Optional: `description`, `icon`, `tags`. The new folder always starts empty (`qty_knowledges: 0`). Requires "Gerenciar conhecimento" permission
- `GET /contracts` - List the organization's contracts (`list_contracts`). Returns 14 fields per contract plus `kind` (`"contract"` | `"contract_group"`); secondary fields (IDs, `rider_value`/`rider_tax`, durations) exposed via `include_details: true`. Header `X-Total-Items` for total count. Monetary fields require "Visualizar valores dos tickets" permission (otherwise `"--"`). Inactive records never appear, regardless of `status`. `status` accepts `actives`, `scheduled`, `readjust`, `expired`; without it the API uses `actives,scheduled` (since 2026-12-16), and each row's `status` can be `scheduled`. `GET /contracts/{id}` also returns `start_scheduled` (boolean).
- `GET /contracts/{id}` - Get the detail of an individual (non-Shared) contract, including its last rider (`get_contract`). A contract that is a member of a contract group returns `404` here (member contracts are queried through `get_contract_group` instead). Monetary fields of the rider require "Visualizar valores dos tickets" permission (otherwise `"--"`). Requires "Visualizar contratos" permission + Tickets License.
- `PUT /contracts/{id}` - Edit an individual Horas/Crédito contract (`update_contract`): registration fields (`allow_appointment`, `permit_appointments_readjustment`, `automatic_renewal`, `name`, `technical_observations`), billing fields (`automatic_billing`, `billing_days_before`, `billing_in_batch`) and the current rider (`rider.due_day`, `description`, `value`, `discount_value`, `qtd_hours`, `surplus_hour_value`; Crédito `tax`). Contract IDs only (no `PUT` for groups; independent numbering). Each changed field writes an `[API]` line in the contract history. When `rider` or a billing field is sent, a best-effort `GET /contracts/{id}` runs first to echo the previous values. Shared group members answer `422`. Requires "Gerenciar contratos" + Tickets License.
- `PUT /contracts/{id}/full` - Full edit of a Crédito, Horas, Horas cumulativas or SaaS/Produto contract with a single rider, no billing/appointments (`update_contract_full`; with `rider.items`, reads `GET /contracts/{id}` first).
- `POST /contracts` - Create a Horas contract with rider 1.0 (`create_contract`).
- `POST /contracts/{id}/cancel` - Cancel a Horas contract at `cancel_date` (`cancel_contract`).
- `DELETE /contracts/{id}` - Delete a Horas/Horas cumulativas contract, riders and installments (`delete_contract`, with a `GET /contracts/{id}` pre-check).
- `POST /contracts/{id}/billing-preview` - Preview, without saving, of the due date/billing change impact (`preview_contract_billing`).
- `POST /contracts/readjustments` - Batch readjustment, up to 200 contracts (`readjust_contracts`). Requires "Faturar serviços avulsos e contratos" or "Gerenciar contratos".
- `GET /contracts/{contract_id}/riders`, `GET /contracts/{contract_id}/riders/{id}` - Riders of a Horas/Horas cumulativas contract (`list_contract_riders`, `get_contract_rider`). Plain array, no pagination.
- `GET /contracts/{contract_id}/riders/{id}/pdf` - Rider PDF, binary `application/pdf`, returned as an MCP EmbeddedResource (`get_contract_rider_pdf`).
- `POST /contracts/{contract_id}/riders`, `PUT /contracts/{contract_id}/riders/{id}`, `DELETE /contracts/{contract_id}/riders/{id}` - Create a rider, edit the last rider, delete the most recent rider by ID (`create_contract_rider`, `update_contract_rider`, `delete_contract_rider`; `update_contract_rider` with `items` reads `GET /contracts/{contract_id}/riders/{id}` first).
- `GET /contracts/{contract_id}/files`, `GET /contracts/{contract_id}/files/{id}`, `DELETE /contracts/{contract_id}/files/{id}` - Contract files, signed URL valid for 72 h (`list_contract_files`, `get_contract_file`, `delete_contract_file`). Upload (`POST`) is not supported by the MCP.
- `POST /contracts/{contract_id}/notifications`, `PUT /contracts/{contract_id}/notifications/{id}`, `DELETE /contracts/{contract_id}/notifications/{id}` - Expiration/readjustment e-mail notices (`create_contract_notification`, `update_contract_notification`, `delete_contract_notification`).
- `POST /contracts/{contract_id}/shifts`, `PUT /contracts/{contract_id}/shifts/{id}`, `DELETE /contracts/{contract_id}/shifts/{id}` - Contract shifts; update/delete require "Gerenciar deslocamentos" (`create_contract_shift`, `update_contract_shift`, `delete_contract_shift`).
- `POST /contract-groups` - Create a contract group (Compartilhado) with rider 1.0 and subcontracts (`create_contract` with `subcontracts`; body `contracts[]`). Start always on day 1.
- `PUT /contract-groups/{id}` - Edit a group (`update_contract` with `contract_group_id`): group fields and `rider{due_day, description}`.
- `PUT /contract-groups/{id}/full` - Full edit of a group; `contracts[]` is the complete list and an active subcontract left out is deleted (`update_contract_full` with `contract_group_id`, guarded by `remove_subcontract_ids` after a `GET /contract-groups/{id}`).
- `POST /contract-groups/{id}/cancel` - Cancel a group and every subcontract of its current rider (`cancel_contract` with `contract_group_id`).
- `DELETE /contract-groups/{id}` - Delete a group (`delete_contract` with `contract_group_id`, after a `GET /contract-groups/{id}`).
- `POST /contract-groups/{id}/billing-preview` - Billing preview of a group (`preview_contract_billing` with `contract_group_id`).
- `POST /contract-groups/readjustments` - Batch readjustment of groups, up to 200, every active subcontract required (`readjust_contracts` with `contract_groups`, after `GET /contract-groups/{id}/riders/{rider_id}` per group).
- `GET /contract-groups/{contract_group_id}/riders`, `GET /contract-groups/{contract_group_id}/riders/{id}`, `GET /contract-groups/{contract_group_id}/riders/{id}/pdf` - Group riders, rider detail with subcontracts (`rider_detail`) and PDF (`list_contract_riders`, `get_contract_rider`, `get_contract_rider_pdf` with `contract_group_id`).
- `POST /contract-groups/{contract_group_id}/riders`, `PUT /contract-groups/{contract_group_id}/riders/{id}` - Create and edit a group rider (`create_contract_rider`, `update_contract_rider` with `contract_group_id`; the edit sends every subcontract of the rider). `DELETE /contract-groups/{contract_group_id}/riders/last` is **not used**: it takes no rider ID, so `delete_contract_rider` refuses group riders.
- `POST /contract-groups/{contract_group_id}/contracts`, `PUT /contract-groups/{contract_group_id}/contracts/{id}`, `DELETE /contract-groups/{contract_group_id}/contracts/{id}` - Add a subcontract, toggle its "Permitir apontar" and remove it (cancelled with today's date) (`create_contract_subcontract`, `update_contract_subcontract`, `delete_contract_subcontract`).
- `GET /contract-groups/{contract_group_id}/files`, `GET /contract-groups/{contract_group_id}/files/{id}`, `DELETE /contract-groups/{contract_group_id}/files/{id}` - Group files (`list_contract_files`, `get_contract_file`, `delete_contract_file` with `contract_group_id`). `POST …/files` (upload) is not used by the MCP.
- `POST /contract-groups/{contract_group_id}/notifications`, `PUT …/notifications/{id}`, `DELETE …/notifications/{id}` - Group expiration/readjustment notices (`create`/`update`/`delete_contract_notification` with `contract_group_id`).
- `POST /contract-groups/{contract_group_id}/shifts`, `PUT …/shifts/{id}`, `DELETE …/shifts/{id}` - Group shifts (`create`/`update`/`delete_contract_shift` with `contract_group_id`).
- `GET /contracts/{contract_id}/consumption-reminders`, `GET /contract-groups/{contract_group_id}/consumption-reminders` - List consumption reminders (`list_consumption_reminders`). Plain array, no pagination, max 10. Requires "Visualizar contratos".
- `POST /contracts/{contract_id}/consumption-reminders`, `POST /contract-groups/{contract_group_id}/consumption-reminders` - Create a consumption reminder (`create_consumption_reminder`). Flat body `percentages`/`emails`/`alert_scope` (unknown keys → `400`). Requires "Gerenciar contratos".
- `PUT /contracts/{contract_id}/consumption-reminders/{id}`, `PUT /contract-groups/{contract_group_id}/consumption-reminders/{id}` - Update a consumption reminder (`update_consumption_reminder`); lists replace the current ones. No DELETE in the API. Requires "Gerenciar contratos".
- `GET /contract-groups/{id}` - Get the detail of a contract group (modality Shared), including its member contracts (`get_contract_group`). Status (Ativo/Inativo/Expirado/Cancelado) is derived from the expiration date and the record; `billed` (boolean) adds `(faturado)`. Monetary values are masked (`"--"`) without the "Visualizar valores dos tickets" permission, same as `list_contracts`/`get_contract`. Requires "Visualizar contratos" permission + Tickets License.
- `GET /contract-types` - List the contract types registered in the organization: ID, name, modality (`list_contract_types`). No search parameter, only pagination. Header `X-Total-Items` for total count. The IDs returned are the ones accepted by the `contract_type_ids` filter of `GET /contracts`. Requires "Visualizar contratos" permission.
- `GET /contracts/{id}/histories` - Rider event history of an individual contract (`get_contract_history`, new 2026-10-22). Paginated (`offset`/`limit` ≤ 200, `X-Total-Items`); the tool reads up to 5 pages. Event status: 0 rider created, 1 rider changed, 2 rider deleted, 3 contract created, 4 rider edited (via API). A group member returns `404`. Values `"--"` without "Visualizar valores dos tickets". Requires "Visualizar contratos" (or "Visualizar contrato" for client users) + Tickets License. Also read by `get_contract` (one call, `limit=200`) to compute the `Início do contrato` line when the last rider is not rider 1.
- `GET /contract-groups/{id}/histories` - Same history for a contract group (`get_contract_history` with `contract_group_id`). Same shape, pagination and permissions.
- `GET /contracts/readjustments` - Readjustment board: contracts and groups whose current rider ends by the end of the month of `date` (required, `YYYY-MM-DD`), with the rider's values (`list_contract_readjustments`, new 2026-10-22). Filters `client_ids` (CSV) and `contract_type_id`; `offset`/`limit` ≤ 200; `X-Total-Items`. Requires **"Faturar serviços avulsos e contratos"** (role billing, organization-wide) + Tickets License.
- `GET /contracts/{id}/usage` - Consumption and balance per billing cycle of an individual contract (`get_contract_usage`, new 2026-10-06). Up to 3 cycles, most recent first, up to an optional `base_date`. Per cycle (Horas, Horas cumulativas, Por atendimento): `used_shifts`, `included_shifts` and `shifts[] {id, name, included, used, active}` (the last two are not in the Swagger yet). No group-level equivalent in the API v2. Requires "Visualizar contratos" (atendente) or "Visualizar contrato" (usuário-cliente) permission + Tickets License.
- `GET /reports/feedbacks/chats` - Chats satisfaction/feedback report (`get_chats_feedback_report`). Days cut in the organization's time zone; `503` (`error_code` 50302) when the summary cannot be computed (v2.96.0). Returns `summary` (rating_average, chats_evaluated, chats_finished, clients_evaluated, answers_percentage); optional `chats_list` with `chats_list=true`. Requires administrator/reports permission (403 for non-admin). `responsible_ids` with several IDs returns one summed summary (no per-person grouping): `group_by` (v2.97.0) reads the list (`chats_list=true`, `limit=200`, up to 5 pages) and groups in the MCP. Also used by `get_chats_attended_by_attendant` (one summary call per attendant, `chats_finished` = handled).
- `GET /reports/clients/health` - Portfolio health report (`get_clients_health_report`). Params: `start_date`, `end_date` (default 90 days, max 365), `client_ids`, `sort` (`risk`|`revenue_per_hour`|`hours`|`csat`), `compare`, `offset`, `limit` (default 50, max 50). Returns `period`, `previous_period` (with `compare`), `values_visible`, `consumption_scope: "page"`, `criteria`, `totals` (with `worsened` for the whole portfolio when `compare`), `pagination` and `clients[]` with `band`, `previous_band`/`comparable_band`/`trend` (with `compare`), `signals` (`csat_tickets`, `csat_chats`, `sla_now`, `consumption`, `revenue_per_hour`, each with `status` and `reason` when `no_data`), `volume`, `hours`, `internal_costs`. Requires `administrative_reports` + tickets license (403 `40301`/`40304`). `client_ids` outside the user's scope → 403 `40302` (`Found not permitted clients: [ids]`); the tool retries once with only the allowed IDs (MCP sends up to 50).
- `GET /reports/feedbacks/tickets` - Tickets satisfaction/feedback report (`get_tickets_feedback_report`). Same structure as chats; list items use `tickets_list=true`, `rating` (integer), `revised_in_time` (timestamp), `comments` (plural, may be `""`), `desk_id`/`desk_name`, `ticket_number`/`ticket_title` (the item `id` is the evaluation id, not the ticket number). Filters: `client_ids`, `responsible_ids`, `desk_ids` (`department_ids` → 400; desk without access → 403 `40302`). Requires administrator/reports permission (403 for non-admin). `responsible_ids` with several IDs returns one summed summary (no per-person grouping): `group_by` (v2.97.0) reads the list (`tickets_list=true`, `limit=200`, up to 5 pages) and groups in the MCP.
- `GET /reports/billings/history` - Billing history report (`get_billings_history`). Returns paginated array of billing records with `billing_id`, `billing_date`, `client_id`, `client_name`, `due_date`, `nfe_number`, `paid`, `real_value`, `reversal`, `contracts[]` (`id`, `name`, `kind`). Filters: `billing_start_date`/`billing_end_date` (pair), `due_start_date`/`due_end_date` (pair), `client_id`, `nfe_number`, `ticket_number`, `contract_id`, `contract_group_id`, `_type` (billed|reversed|paid). Header `X-Total-Items` for total count. Requires "Faturar serviços avulsos e contratos" permission + Tickets license (403 code `40301` without permission, `40304` without license).
- `GET /reports/billings/cycles` - Installments (cycles) of contracts and groups (`list_billing_cycles`). Paginated array with `id`, `billing_date`, `due_date`, `billing_id` (null = pending), `closing_cicle`, `only_surplus`, `contract` (`id`, `name`, `kind`), `contract_rider_id`, `contract_value`/`surplus_value` (null until billed). Filters: `contract_id`, `contract_group_id`, `client_id`, `billing_start_date`/`billing_end_date` (pair), `_type` (billed|pending). Header `X-Total-Items`. Same permission and license as the history (`40301`/`40304`).
- `GET /reports/billings/pending` - Installments not yet billed, with calculated value (`list_pending_billings`). Paginated array with `kind`, `id` (contract or group), `name`, `client`, `modality` (int), `period` (months), `billing_date`, `due_date`, `closing_cicle`, `only_surplus`, `discount_type`/`discount_value` (percentage as a fraction), `contract_value`, `tax` ("valor fixo mensal"), `surplus_value`, `value`, `value_with_discount`. Filters: `date`, `date_type` (base|due), `client_id`, `contract_id`, `contract_group_id`. Excludes one-off values, extras, travel shifts, automatic-billing contracts and clients in a running batch billing. Header `X-Total-Items`. Same permission and license (`40301`/`40304`).
- `GET /equipments` - List equipment/resources with optional filters (`list_equipments`). Supports `client_id`, `include_manufacturer`, `include_system`, `include_technical_info` (hardware inventory: processor, memory with `speed`/`slots`/`memories[]`, disks, antivirus, windows_update, etc. — summarized to one line per resource) flags, pagination. Requires "Visualizar recursos" + Tickets License.
- `GET /equipments/{id}` - Get full details of a single equipment/resource (`get_equipment`). Returns hardware inventory (incl. memory `speed`, `slots` and `memories[]` modules), OS, manufacturer, network, custom fields (optional). Requires "Visualizar recursos" + Tickets License.
- `POST /equipments` - Create a new equipment/resource (`create_equipment`). Required: `name`, `client_id`, `equipment_type_id`. Optional: `equipment_group_id` (auto-assigned if omitted), `acquisition_date`, `warranty_date`.
- `PUT /equipments/{id}` - Update an existing equipment/resource (`update_equipment`). Partial update — only provided fields are sent.
- `GET /equipments/{id}/softwares` - List installed software on a resource (`list_equipment_softwares`). No pagination params — endpoint returns all at once.
- `GET /equipment-groups` - List equipment groups with optional `client_id` filter (`list_equipment_groups`). Paginated with `X-Total-Items`.
- `GET /equipment-types` - List equipment types with optional `name` filter (partial, case-insensitive) (`list_equipment_types`). Paginated with `X-Total-Items`.
- `GET /pre-tickets` - List pre-tickets (service requests in pre-triage) with optional filters (`list_pre_tickets`). Supports `archived`, `client_id`, `created_after`, `created_before`, `include_description`, pagination and, since v2.93.0, `pre_tickets_box_id`, `requestor_email`, `title` (response with `pre_tickets_box {id,name}`; filters and field not yet in the public Swagger as of 2026-12-15, live in production). Header `X-Total-Items` for total count. Requires Tickets license + "Gerenciar pré-tickets" permission.
- `POST /pre-tickets` - Create a new pre-ticket (`create_pre_ticket`). `multipart/form-data`. Required: `title`, `description`, `requestor_name`, `requestor_telephone`. Optional: `requestor_email` (required only when the organization enforces e-mail on requestor registration), `requestor_id`, `requestor_ramal`, `requestor_country`, `client_id`, `files[]` (max 10, 25MB each).
- `GET /integrations` - List the account's integrations (`list_integrations`); filters `active`, `_type`, `offset`, `limit`; X-Total-Items
- `GET /recurrent-activities` - List scheduled activities (`list_recurrent_activities`); filters `active`, `desk_id`, `client_id`, `search`, `offset`, `limit`; X-Total-Items
- `GET /templates/gupshup` - List HSM templates from the Gupshup integration (`list_gupshup_templates`). Filters: `integration_id`, `offset`, `limit`. Header `X-Total-Items` for total count. Requires "Gerenciar Modelos" permission.
- `GET /templates/whatsapp_cloud` - List templates from the WhatsApp Cloud (Meta) integration (`list_whatsapp_cloud_templates`). Filters: `integration_id`, `status` (enum: APPROVED/MISSING_VARS/REJECTED/PENDING), `offset`, `limit`. Header `X-Total-Items` for total count. Requires "Gerenciar Modelos" permission.
- `GET /services-catalogs` - List org-wide service catalogs (`list_services_catalogs`). Filter by `name` (ilike). Header `X-Total-Items`. Requires `service_catalogs_manage` role for write operations (read is unrestricted).
- `POST /services-catalogs` - Create a service catalog (`create_services_catalog`). Body `{ services_catalog: { name } }`. Name must be unique. Requires `service_catalogs_manage`.
- `PUT /services-catalogs/{id}` - Update a service catalog name (`update_services_catalog`). Body `{ services_catalog: { name } }`. Requires `service_catalogs_manage`.
- `DELETE /services-catalogs/{id}` - Soft-delete a service catalog and cascade-deactivate its areas and items (`delete_services_catalog`). Returns 204. Requires `service_catalogs_manage`.
- `GET /services-catalogs/{id}/areas` - List areas of a catalog (`list_services_catalog_areas`). Filter by `name`. Header `X-Total-Items`.
- `POST /services-catalogs/{id}/areas` - Create an area in a catalog (`create_services_catalog_area`). Body `{ area: { name } }`. Requires `service_catalogs_manage`.
- `PUT /services-catalogs/{catalog_id}/areas/{id}` - Update an area name (`update_services_catalog_area`). Body `{ area: { name } }`. Requires `service_catalogs_manage`.
- `DELETE /services-catalogs/{catalog_id}/areas/{id}` - Soft-delete an area and cascade-deactivate its items (`delete_services_catalog_area`). Returns 204. Requires `service_catalogs_manage`.
- `GET /services-catalogs-areas/{id}/items` - List items of an area (`list_services_catalog_items`). Filter by `name`. Header `X-Total-Items`.
- `POST /services-catalogs-areas/{id}/items` - Create an item in an area (`create_services_catalog_item`). Body `{ item: { name, start_time, end_time } }`. `start_time`/`end_time` in `HH:MM` format (hours 0-999). Requires `service_catalogs_manage`.
- `PUT /services-catalogs-areas/{area_id}/items/{id}` - Partial update of an item (`update_services_catalog_item`). Body `{ item: { name?, start_time?, end_time? } }`. Requires `service_catalogs_manage`.
- `DELETE /services-catalogs-areas/{area_id}/items/{id}` - Soft-delete an item (`delete_services_catalog_item`). Returns 204. Requires `service_catalogs_manage`.

## Avançado: execução local (SDK via npx)

> [!NOTE]
> Recomendamos o **servidor hospedado** (`https://mcp.tiflux.com` — veja [Como conectar](#como-conectar)): sempre atualizado, sem instalação e com mais controle e segurança. A execução local existe para cenários específicos (desenvolvimento, restrições de rede, ambientes offline).

Requisitos: Node.js >= 22. Recomendamos Node >= 22.23.4 (ou >= 24.22.1) — patch de segurança do Node.js de 21/10/2026.

> [!NOTE]
> **v2.77.0:** o pacote passou a usar o SDK MCP v2 (`@modelcontextprotocol/server`) no lugar de `@modelcontextprotocol/sdk` 1.x. Nada muda para quem usa: mesmas tools, mesmo handshake (protocolo até `2025-11-25`) e mesma configuração. Único detalhe observável no servidor hospedado: `tools/call` com `params` malformados (`name` ausente ou não-string, `arguments` não-objeto) passou a responder `-32602` (InvalidParams) em vez de `-32603`, igual ao modo local.

> [!WARNING]
> **Mudança de compatibilidade (v2.58.0):** o suporte a Node 18 e 20 (fim de vida, sem patches de segurança) foi removido; o `engines` agora exige Node >= 22.

Execute diretamente via `npx`:

```bash
npx @tiflux/mcp@latest
```

Ou instale globalmente:

```bash
npm install -g @tiflux/mcp
```

Configuração no cliente MCP (stdio):

```json
{
  "tiflux": {
    "command": "npx",
    "args": ["@tiflux/mcp@latest"]
  }
}
```

A chave de API é lida da variável de ambiente `TIFLUX_API_KEY`. Crie um arquivo `.env` (ou exporte as variáveis) com suas credenciais:

```bash
# Tiflux API Configuration
TIFLUX_API_KEY=your_api_key_here

# Default values for ticket creation
TIFLUX_DEFAULT_CLIENT_ID=1
TIFLUX_DEFAULT_DESK_ID=1
TIFLUX_DEFAULT_PRIORITY_ID=1
TIFLUX_DEFAULT_CATALOG_ITEM_ID=1
```

## Licença

MIT

## Suporte

Para suporte, entre em contato com o time Tiflux ou abra uma issue no [repositório público](https://github.com/tiflux/tiflux-mcp/issues).