/**
 * Slice: get_tickets_feedback_report — relatório de avaliações de atendimento (tickets)
 * com comparação de período embutida.
 *
 * Resolve análise de satisfação em 1 chamada MCP: internamente 2 chamadas
 * sequenciais a GET /reports/feedbacks/tickets (período principal + período de
 * comparação), cálculo de Δ/Δ% sobre o summary, e lista opcional de tickets
 * avaliados (include_list=true).
 *
 * O fluxo comum (validação, período de comparação, 2 chamadas, tabela de
 * métricas, lista) vive em `_shared/feedbackReport.js`; aqui ficam apenas as
 * diferenças de tickets: schema, métricas do summary e render da tabela de itens.
 *
 * Contrato real verificado em produção (2026-07-16): o item da lista de tickets
 * diverge da Swagger em vários campos:
 *  - `rating`: integer (não string como na Swagger)
 *  - `revised_in_time`: timestamp da avaliação (não existe `rating_time`)
 *  - `comments`: plural, string vazia "" quando não há comentário
 *  - `desk_id` + `desk_name`: presentes (não constam na Swagger)
 *  - `origin`: não existe em tickets (existe apenas em chats)
 *  - `id` é o id da AVALIAÇÃO; o número do ticket vem em `ticket_number` (com
 *    `ticket_title`). A coluna `#` usa `ticket_number` (H3).
 *  - Filtros aceitos: client_ids, responsible_ids, desk_ids. department_ids dá 400
 *    e mesa sem acesso dá 403 (40302) — H4.
 *
 * Nome deliberado: o orquestrador do Assistente IA filtra tools por prefixo
 * de leitura (list_, get_, search_) — get_ passa; report_ seria filtrado fora.
 *
 * Endpoint: GET /reports/feedbacks/tickets (2 chamadas por invocação).
 *
 * Nota: a rota requer permissão de administrador/relatórios na API v2.
 * Chaves não-admin recebem 403 com error_code 40301.
 */

const { runFeedbackReport, withTitle, compactListRenderer, groupByHint } = require('../_shared/feedbackReport');
const { feedbackReportSchemaProperties, FEEDBACK_FILTER_KEYS } = require('../_shared/schemaProps');
const { row, truncate, renderWithinBudget } = require('../_shared/format');

const schema = {
  name: 'get_tickets_feedback_report',
  description: `Relatório de AVALIAÇÕES DE ATENDIMENTO de tickets com comparação automática de período. Use quando o usuário pedir "avaliações de tickets", "satisfação dos tickets", "CSAT de tickets", "como estão as notas dos tickets?", "comentários das avaliações" ou qualquer análise de satisfação de atendimento via ticket por período.

**Quando usar vs outras tools:**
- **Avaliações/satisfação de TICKETS** → get_tickets_feedback_report (este)
- **Avaliações/satisfação de CHATS** → get_chats_feedback_report
- **Contagem/comparação de tickets** → get_tickets_comparison

**Período de comparação padrão:** se compare_start_date/compare_end_date não forem informados, o período de comparação é o imediatamente anterior de mesma duração (compare_end = start_date − 1s; mesma duração). Forneça apenas start_date e end_date e o período de comparação é calculado automaticamente.

**Relatório de um dia só:** start_date == end_date é aceito (ex.: "como foi a satisfação de tickets ontem?"). O período de comparação padrão nesse caso é o dia anterior.

**Datas são dias inteiros em UTC** — hora e fuso são ignorados pela API.

**Sem avaliações no período:** quando nenhum ticket foi avaliado, a média e a taxa de resposta aparecem como "—" (não "0.0") — não houve avaliação, não houve nota zero.

**Filtro por nota não existe na API** — para filtrar por nota (rating), use include_list=true e filtre a lista retornada por rating client-side (ex: "mostre só os tickets com nota < 3").

**Campo comments:** só existe no relatório de tickets (não em chats). String vazia "" quando o cliente não deixou comentário.

**Filtros:** desk_ids (mesas), client_ids (clientes) e responsible_ids (até 15 cada). Departamento e grupo técnico não existem neste relatório (são de chats): department_ids/technical_group_ids enviados dão erro local, sem chamar a API. Mesa sem acesso para a sua chave → erro 403 da API citando a mesa.

${groupByHint('tickets')}

**Coluna #:** é o NÚMERO do ticket (ticket_number), o mesmo usado em get_ticket — não o id interno da avaliação.

**Fluxo de enriquecimento de um ticket avaliado:**
1. Rode com include_list=true para obter a lista de tickets avaliados do período (com rating, revised_in_time, cliente, responsável, mesa, comentário da avaliação).
2. Para detalhes completos de um ticket (histórico, respostas, SLA) → use get_ticket com o número da coluna # ou list_ticket_answers.
3. Comentário da avaliação (comments) já está disponível na lista — não é necessário enriquecer para obtê-lo.

Exemplos de uso:
- "Como estão as avaliações de tickets desta semana?" → start_date/end_date da semana
- "Compare satisfação de tickets este mês vs mês passado" → start_date/end_date do mês atual, compare automático
- "Quais tickets receberam nota baixa com comentário?" → include_list=true + filtrar client-side
- "Média de avaliação de cada atendente no mês" → group_by="responsible" (uma chamada só)
- "Clientes com pior CSAT de tickets" → group_by="client"; "CSAT por mesa" → group_by="desk"`,
  inputSchema: {
    type: 'object',
    properties: feedbackReportSchemaProperties(
      'Se true, inclui a lista paginada de tickets avaliados no período principal (com comments, rating, mesa, responsável). Útil para ver itens individuais e filtrar por nota client-side. Default: false.',
      'tickets'
    ),
    required: ['start_date', 'end_date']
  }
};

// group_by (spec 2026-12-16): a API expõe os campos `feedback_*` do TicketFeedbackListBlueprint
// como responsible_*/client_*/desk_* na lista.
const GROUP_BY = {
  responsible: { title: 'Por atendente', column: 'Atendente', nullLabel: 'Sem atendente', key: t => ({ id: t.responsible_id, name: t.responsible_name }) },
  client: { title: 'Por cliente', column: 'Cliente', nullLabel: 'Sem cliente', key: t => ({ id: t.client_id, name: t.client_name }) },
  desk: { title: 'Por mesa', column: 'Mesa', nullLabel: 'Sem mesa', key: t => ({ id: t.desk_id, name: t.desk_name }) }
};

const METRICS = [
  { key: 'rating_average', label: 'Média de avaliação', isFloat: true },
  { key: 'tickets_evaluated', label: 'Tickets avaliados' },
  { key: 'tickets_finished', label: 'Tickets finalizados' },
  { key: 'clients_evaluated', label: 'Clientes avaliadores' },
  { key: 'answers_percentage', label: 'Taxa de resposta (%)', isPercent: true }
];

function richRow(ticket) {
  const revisedTime = ticket.revised_in_time ? ticket.revised_in_time.substring(0, 10) : '—';
  const client = ticket.client_name || '—';
  const responsible = ticket.responsible_name || '—';
  const desk = ticket.desk_name || '—';
  const rating = ticket.rating ?? '—';
  // comments é plural e pode ser string vazia "" — contrato real verificado
  const comments = ticket.comments?.trim() ? ticket.comments.trim().substring(0, 80) : '—';
  const ticketNum = ticket.ticket_number ? `#${ticket.ticket_number}` : '—';
  const title = ticket.ticket_title ? truncate(String(ticket.ticket_title).trim(), 60) : '—';
  return `| ${ticketNum} | ${title} | ${client} | ${responsible} | ${desk} | ${rating} | ${revisedTime} | ${comments} |\n`;
}

/**
 * Render da tabela de tickets avaliados (colunas/mapeamento específicos de ticket).
 * Teto por item (F3): `maxChars` limita a tabela; quando corta, a linha de corte
 * substitui o "Há mais itens — offset N+1" (que pularia os itens não mostrados).
 */
function renderList(list, { effectiveLimit, effectiveOffset, evaluatedTotal, maxChars, title = '', truncatedTitle }) {
  const tableHead = `| # | Título | Cliente | Responsável | Mesa | Nota | Data avaliação | Comentário |\n` +
    `|---|--------|---------|-------------|------|------|----------------|------------|\n`;
  const middle = `\n*Para detalhes completos: use \`get_ticket\` com o número do ticket ou \`list_ticket_answers\` para ver as respostas.*\n` +
    `*Para filtrar por nota: filtre a coluna "Nota" da lista acima client-side (não há filtro por nota na API).*\n`;

  // Paginação (sem header X-Total-Items neste endpoint — usar tickets_evaluated do summary)
  const more = list.length === effectiveLimit
    ? `\n*Há mais itens — use \`offset: ${effectiveOffset + 1}\` para ver a próxima página. Total avaliados: ${evaluatedTotal} (do summary acima).*\n`
    : '';
  return renderWithinBudget({
    head: title + tableHead, truncatedHead: withTitle(truncatedTitle, tableHead),
    parts: list.map(richRow), middle, pagination: more,
    maxChars, offset: effectiveOffset, limit: effectiveLimit, unit: 'tickets', verbosity: 'rich'
  });
}

function compactRow(ticket) {
  return `${row([
    ticket.ticket_number,
    ticket.client_name,
    ticket.responsible_name,
    ticket.desk_name,
    ticket.rating,
    ticket.revised_in_time,
    // Política única de truncamento no compact (F2): 200 caracteres — antes
    // os comentários de feedback não eram cortados (achado da revisão do #90).
    ticket.comments?.trim() ? truncate(ticket.comments.trim(), 200) : null
  ])}\n`;
}

const renderListCompact = compactListRenderer('ticket|cliente|responsavel|mesa|nota|data|comentario\n', compactRow);

async function execute(args, ctx) {
  return runFeedbackReport(args, ctx, {
    entityLabel: 'Tickets',
    entitySingular: 'ticket',
    apiMethod: (api, filters, ...requestOptions) => api.getTicketsFeedbackReport(filters, ...requestOptions),
    filterKeys: FEEDBACK_FILTER_KEYS.tickets,
    // Cliente com schema antigo em cache ainda pode mandar estes filtros: recusa
    // local em vez de ignorar e devolver a org inteira (H4).
    unsupportedFilters: {
      keys: ['department_ids', 'technical_group_ids'],
      hint: 'Departamento e grupo técnico não existem no relatório de avaliações de tickets (são filtros de get_chats_feedback_report). Para recortar tickets, use desk_ids (mesas), client_ids (clientes) ou responsible_ids.'
    },
    listParamKey: 'tickets_list',
    listDataKey: 'tickets_list',
    evaluatedKey: 'tickets_evaluated',
    finishedKey: 'tickets_finished',
    metrics: METRICS,
    groupBy: GROUP_BY,
    renderList,
    renderListCompact
  });
}

module.exports = { name: schema.name, schema, execute };
