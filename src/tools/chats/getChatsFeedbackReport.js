/**
 * Slice: get_chats_feedback_report — relatório de avaliações de atendimento (chats)
 * com comparação de período embutida.
 *
 * Resolve análise de satisfação em 1 chamada MCP: internamente 2 chamadas
 * sequenciais a GET /reports/feedbacks/chats (período principal + período de
 * comparação), cálculo de Δ/Δ% sobre o summary, e lista opcional de chats
 * avaliados (include_list=true).
 *
 * O fluxo comum (validação, período de comparação, 2 chamadas, tabela de
 * métricas, lista) vive em `_shared/feedbackReport.js`; aqui ficam apenas as
 * diferenças de chats: schema, métricas do summary e render da tabela de itens.
 *
 * Nome deliberado: o orquestrador do Assistente IA filtra tools por prefixo
 * de leitura (list_, get_, search_) — get_ passa; report_ seria filtrado fora.
 *
 * Período de comparação default: imediatamente anterior de mesma duração
 * (compare_end = start − 1s; duração idêntica). Sem snapping de calendário.
 *
 * Endpoint: GET /reports/feedbacks/chats (2 chamadas por invocação).
 *
 * Nota: a rota requer permissão de administrador/relatórios na API v2.
 * Chaves não-admin recebem 403 com error_code 40301.
 */

const { runFeedbackReport, withTitle, compactListRenderer, groupByHint } = require('../_shared/feedbackReport');
const { originLabel } = require('../_shared/chatFields');
const { feedbackReportSchemaProperties, FEEDBACK_FILTER_KEYS } = require('../_shared/schemaProps');
const { row, renderWithinBudget } = require('../_shared/format');
const { withValidationResponse } = require('../_shared/errors');

const schema = {
  name: 'get_chats_feedback_report',
  description: `Relatório de AVALIAÇÕES DE ATENDIMENTO de chats com comparação automática de período. Use quando o usuário pedir "avaliações de chats", "satisfação dos chats", "CSAT de chats", "como estão as notas dos chats?" ou qualquer análise de satisfação de atendimento por período.

**Quando usar vs outras tools:**
- **Avaliações/satisfação de CHATS** → get_chats_feedback_report (este)
- **Avaliações/satisfação de TICKETS** → get_tickets_feedback_report
- **Contagem/comparação de tickets** → get_tickets_comparison

**Período de comparação padrão:** se compare_start_date/compare_end_date não forem informados, o período de comparação é o imediatamente anterior de mesma duração (compare_end = start_date − 1s; mesma duração). Forneça apenas start_date e end_date e o período de comparação é calculado automaticamente.

**Relatório de um dia só:** start_date == end_date é aceito (ex.: "como foi a satisfação de chats ontem?"). O período de comparação padrão nesse caso é o dia anterior.

**Datas são dias inteiros no fuso da organização** (o mesmo do relatório web; hora é ignorada). **Recorte:** entram os chats FINALIZADOS entre start_date e end_date (dias inteiros no fuso da organização), não pela data da avaliação; a saída repete esse critério na linha "Recorte". start_date no futuro é recusado.

**Falha temporária (Código 503):** quando o TiFlux não consegue calcular a satisfação dos chats, a resposta é um erro com Código 503, não um resumo zerado. Nesse caso NÃO diga que as avaliações caíram para zero: avise que foi uma falha temporária e sugira tentar de novo em alguns minutos ou com um período menor. **Zero que vem sem erro é zero real:** não houve chats finalizados ou avaliados no período (vale para o período atual e para o de comparação).

**Sem avaliações no período:** quando nenhum chat foi avaliado, a média e a taxa de resposta aparecem como "—" (não "0.0") — não houve avaliação, não houve nota zero.

**Filtro por nota não existe na API** — para filtrar por nota (rating), use include_list=true e filtre a lista retornada por rating client-side (ex: "mostre só os chats com nota < 3").

${groupByHint('chats')}

**Fluxo de enriquecimento de um chat avaliado:**
1. Rode com include_list=true para obter a lista de chats avaliados do período (com rating, rating_time, cliente, responsável, ticket vinculado).
2. Para detalhes completos de um chat (requestor, departamento, catálogo de serviços, origem completa, timestamps) → use get_chat com o id retornado.
3. Comentário da avaliação (comments) não está disponível no relatório de chats — apenas no relatório de tickets.

Exemplos de uso:
- "Como estão as avaliações de chats desta semana?" → start_date/end_date da semana
- "Compare satisfação de chats este mês vs mês passado" → start_date/end_date do mês atual, compare automático
- "Quais chats tiveram nota 1 ou 2 esta semana?" → include_list=true + filtrar rating client-side
- "Média de avaliação de cada atendente no mês" → group_by="responsible" (uma chamada só)
- "Clientes com pior CSAT de chats" → group_by="client"; "CSAT por canal (WhatsApp, widget...)" → group_by="origin"`,
  inputSchema: {
    type: 'object',
    properties: feedbackReportSchemaProperties(
      'Se true, inclui a lista paginada de chats avaliados no período principal. Útil para ver itens individuais e filtrar por nota client-side. Default: false.',
      'chats'
    ),
    required: ['start_date', 'end_date']
  }
};

// group_by (spec 2026-12-16): campos da lista da API (ChatFeedbackListBlueprint). Canal usa o vocabulário de originLabel.
const GROUP_BY = {
  responsible: { title: 'Por atendente', column: 'Atendente', nullLabel: 'Sem atendente', key: c => ({ id: c.responsible_id, name: c.responsible_name }) },
  client: { title: 'Por cliente', column: 'Cliente', nullLabel: 'Sem cliente', key: c => ({ id: c.client_id, name: c.client_name }) },
  origin: { title: 'Por canal', column: 'Canal', nullLabel: 'Sem canal', showId: false, key: c => { const o = originLabel(c.origin, null); return { id: o, name: o }; } }
};

const METRICS = [
  { key: 'rating_average', label: 'Média de avaliação', isFloat: true },
  { key: 'chats_evaluated', label: 'Chats avaliados' },
  { key: 'chats_finished', label: 'Chats finalizados' },
  { key: 'clients_evaluated', label: 'Clientes avaliadores' },
  { key: 'answers_percentage', label: 'Taxa de resposta (%)', isPercent: true }
];

function richRow(chat) {
  const ratingTime = chat.rating_time ? chat.rating_time.substring(0, 10) : '—';
  const client = chat.client_name || '—';
  const responsible = chat.responsible_name || '—';
  const rating = chat.rating ?? '—';
  const ticket = chat.ticket_number ? `#${chat.ticket_number}` : '—';
  return `| ${chat.id} | ${client} | ${responsible} | ${rating} | ${ratingTime} | ${ticket} |\n`;
}

/**
 * Render da tabela de chats avaliados (colunas/mapeamento específicos de chat).
 * Teto por item (F3): `maxChars` limita a tabela; quando corta, a linha de corte
 * substitui o "Há mais itens — offset N+1" (que pularia os itens não mostrados).
 */
function renderList(list, { effectiveLimit, effectiveOffset, maxChars, title = '', truncatedTitle }) {
  const tableHead = `| ID | Cliente | Responsável | Nota | Última msg do cliente (≈ avaliação) | Ticket |\n` +
    `|----|---------|-------------|------|--------------------------------------|--------|\n`;
  const middle = `\n*Para detalhes completos de um chat: use \`get_chat\` com o id retornado.*\n` +
    `*Para filtrar por nota: filtre a coluna "Nota" da lista acima client-side (não há filtro por nota na API).*\n`;

  // Paginação (sem header X-Total-Items neste endpoint)
  const more = list.length === effectiveLimit
    ? `\n*Há mais itens — use \`offset: ${effectiveOffset + 1}\` para ver a próxima página. Total disponível: use \`chats_evaluated\` do summary acima.*\n`
    : '';
  return renderWithinBudget({
    head: title + tableHead, truncatedHead: withTitle(truncatedTitle, tableHead),
    parts: list.map(richRow), middle, pagination: more,
    maxChars, offset: effectiveOffset, limit: effectiveLimit, unit: 'chats', verbosity: 'rich'
  });
}

function compactRow(chat) {
  return `${row([
    chat.id,
    chat.client_name,
    chat.responsible_name,
    chat.rating,
    chat.rating_time,
    chat.ticket_number
  ])}\n`;
}

const renderListCompact = compactListRenderer('id|cliente|responsavel|nota|ultima_msg_cliente(aprox_avaliacao)|ticket\n', compactRow);

async function execute(args, ctx) {
  return runFeedbackReport(args, ctx, {
    entityLabel: 'Chats',
    entitySingular: 'chat',
    apiMethod: (api, filters, ...requestOptions) => api.getChatsFeedbackReport(filters, ...requestOptions),
    filterKeys: FEEDBACK_FILTER_KEYS.chats,
    listParamKey: 'chats_list',
    listDataKey: 'chats_list',
    evaluatedKey: 'chats_evaluated',
    finishedKey: 'chats_finished',
    periodCriterion: (start, end) => `Recorte: chats finalizados entre ${start} e ${end} (dias inteiros no fuso da organização), não pela data da avaliação.`,
    unavailableHint: '*O TiFlux não conseguiu calcular a satisfação dos chats agora (falha temporária, não é zero). Não diga que as avaliações caíram. Tente de novo em alguns minutos ou com um período menor.*',
    metrics: METRICS,
    groupBy: GROUP_BY,
    renderList,
    renderListCompact
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao gerar relatório de avaliações de chats', execute) };
