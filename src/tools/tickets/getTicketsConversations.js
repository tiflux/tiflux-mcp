/**
 * Slice: get_tickets_conversations — conversa de varios tickets numa chamada, resumida,
 * para analise em lote (spec 2026-12-14-conversas-em-lote-contagem-por-catalogo-ramal-recurso-ticket, S1).
 *
 * Por ticket (concorrencia 4, prazo de 40 s via mapWithDeadline):
 *   GET /tickets/{n}                              → cabecalho e descricao (api.fetchTicket)
 *   GET /tickets/{n}/answers?limit=200            → respostas (api.listTicketAnswers; API devolve answer_time desc)
 *   GET /tickets/{n}/internal_communications      → so com include_internal_communications
 *
 * Contrato com o digest do Prisma: cada bloco comeca por `**<i>. Ticket #N**` e traz
 * `**Título:**`/`**Estágio:**`/`**Responsável:**`, um campo por linha (TICKET_FIELD le ate o fim da linha); a saida nunca comeca por `**Ticket #`
 * e nenhuma linha comeca por `#<digitos> ` (texto livre sai numa linha so, `#` inicial escapado e
 * cada `*` escapado, para texto de terceiro nao forjar `**Campo:**`).
 *
 * 429 (ja retentado pelo HttpClient): o lote para de disparar; o que nao comecou vai para "Não lidos".
 *
 * Papel de quem respondeu: `user_id` > 0 e atendente; o resto e cliente (e-mail recebido,
 * portal do cliente e resposta em nome do cliente gravam 0 ou vazio).
 */

const { textResponse } = require('../_shared/response');
const { toolErrorResponse, withValidationResponse, isTicketsLicenseError, ticketsLicenseErrorResponse, ticketsLicenseMessage } = require('../_shared/errors');
const { ValidationError, normalizeTicketNumber } = require('../_shared/validators');
const { htmlToMarkdown } = require('../_shared/htmlToMarkdown');
const { footer, dateTime, renderWithinBudget, RESPONSE_ITEM_BUDGET } = require('../_shared/format');
const { mapWithDeadline, DEFAULT_DEADLINE_MS } = require('../_shared/boundedFanOut');
const { answerOriginLabel } = require('./listTicketAnswers');

const MAX_TICKETS = 20;
const CONCURRENCY = 4;
const ANSWERS_LIMIT = 200;
const RATE_LIMIT_STATUS = 429;
const MIN_TICKET_BUDGET = 1800;
// Reserva, dentro do teto, para titulo, falhas e rodape.
const FRAME_RESERVE = 2500;
const TITLE_MAX = 200;
const CUTS = {
  compact: { description: 300, entry: 200 },
  rich: { description: 800, entry: 600 }
};

const BATCH_HINT =
  'Para mais de 20 tickets: pegue os números com list_tickets (compact, limit 200) e chame em lotes de 20, um de cada vez, nunca em paralelo. Anote a conclusão de cada lote antes do próximo.';

const schema = {
  name: 'get_tickets_conversations',
  description:
    'Lê a conversa de VÁRIOS tickets numa chamada só (até 20), já resumida, para analisar, comparar ou resumir conversas em lote: motivos de reclamação, tom, quem demorou, o que o cliente pediu.\n\n' +
    '**Quando usar:** análise das conversas de vários tickets. **Quando NÃO usar:** um ticket só (use get_ticket + list_ticket_answers); contar tickets (use list_tickets com group_by).\n\n' +
    '**Como chamar:** máximo de 20 números por chamada; UMA chamada por vez, nunca em paralelo (limite de 120 requisições/min da API). Para mais de 20 tickets, pegue os números com list_tickets (compact, limit 200) e chame em lotes de 20, em sequência, anotando a conclusão de cada lote antes do próximo.\n\n' +
    '**Saída:** por ticket, título, cliente, mesa, estágio, responsável, status, datas, descrição e as respostas em ordem cronológica, cada uma com data, autor, papel (atendente ou cliente) e origem. O texto vem CORTADO (imagens saem como [imagem] e links só com o texto); o inteiro de uma resposta sai em get_ticket_answer. Ticket com muitas respostas mostra a 1ª e as últimas, com a linha "… N respostas do meio omitidas". O rodapé diz "Lidos: X de Y" e, quando o tempo acabar, "Não lidos: #a, #b" com a chamada pronta para continuar.',
  inputSchema: {
    type: 'object',
    properties: {
      ticket_numbers: {
        oneOf: [
          { type: 'string' },
          { type: 'array', items: { type: 'integer' } }
        ],
        description: 'Números dos tickets: lista ou texto separado por vírgula, de 1 a 20 (ex: "123,456,#789" ou [123, 456]). Aceita "#123"; repetidos são removidos.'
      },
      include_internal_communications: {
        type: 'boolean',
        description: 'Incluir as comunicações internas (entre atendentes) na linha do tempo de cada ticket (padrão: false).'
      }
    },
    required: ['ticket_numbers']
  }
};

/** Lista de numeros (array ou "1, #2,1") → strings so-digitos, sem repetidos, 1..20. */
function parseTicketNumbers(value) {
  let raw;
  if (Array.isArray(value)) raw = value;
  else if (typeof value === 'number') raw = [value];
  else if (typeof value === 'string') raw = value.split(/[,;\s]+/).filter(Boolean);
  else raw = [];

  const hint = 'Informe ticket_numbers como "123,456" (ou lista), de 1 a 20 números.';
  const numbers = [];
  for (const entry of raw) {
    const normalized = normalizeTicketNumber(typeof entry === 'number' ? entry : String(entry));
    if (!normalized) throw new ValidationError(`ticket_numbers tem um valor inválido: "${entry}"`, { hint });
    if (!numbers.includes(normalized)) numbers.push(normalized);
  }
  if (numbers.length === 0) throw new ValidationError('ticket_numbers é obrigatório (de 1 a 20 números de ticket)', { hint });
  if (numbers.length > MAX_TICKETS) {
    throw new ValidationError(
      `ticket_numbers aceita no máximo ${MAX_TICKETS} tickets por chamada (recebeu ${numbers.length})`,
      { hint: 'Chame em lotes de 20, um de cada vez, nunca em paralelo.' }
    );
  }
  return numbers;
}

// Texto livre numa linha so, sem `#` no inicio (nenhuma linha pode casar `^#\d+ `).
// `*` sem escape vira `\*`: texto de terceiro (e-mail, portal) com `<b>Responsável:</b>` nao pode
// virar `**Responsável:**` e forjar um campo do bloco no TICKET_FIELD do Prisma.
function oneLine(text) {
  return String(text ?? '')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .replace(/^#/, String.raw`\#`)
    .replaceAll(/(?<!\\)\*/g, String.raw`\*`);
}

function cut(text, max) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// Imagem vira `[imagem]` e link vira so o texto ANTES do corte: URL (ex.: S3 pre-assinada,
// ~400 car.) nao pode comer o espaco da resposta. Link sem texto vira `[link]`.
function stripMedia(markdown) {
  return markdown
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/g, '[imagem]')
    .replaceAll(/\[\[imagem\]\]\([^)]*\)/g, '[imagem]')
    .replaceAll(/\[([^\][]*)\]\([^()]*\)/g, (_, label) => label.trim() || '[link]');
}

function htmlExcerpt(html, max) {
  if (html === null || html === undefined || html === '') return '';
  return cut(oneLine(stripMedia(htmlToMarkdown(String(html)))), max);
}

// `2026-12-01 09:30` (horario de Brasilia); valor invalido sai como veio.
function shortDateTime(value) {
  const iso = dateTime(value, 'compact');
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(iso) ? iso.slice(0, 16).replace('T', ' ') : iso;
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function answerEntry(answer, max) {
  const role = Number(answer.user_id) > 0 ? 'atendente' : 'cliente';
  const files = answer.files_count > 0 ? ` 📎 ${answer.files_count}` : '';
  return {
    time: answer.answer_time,
    line: `- ${shortDateTime(answer.answer_time)} · ${oneLine(answer.author || 'Autor não informado')} (${role} · ${answerOriginLabel(answer.answer_origin)}): ${htmlExcerpt(answer.name, max) || '(sem texto)'}${files}`
  };
}

function communicationEntry(comm, max) {
  return {
    time: comm.created_at,
    line: `- ${shortDateTime(comm.created_at)} · ${oneLine(comm.user?.name || 'Autor não informado')} (comunicação interna): ${htmlExcerpt(comm.text, max) || '(sem texto)'}`
  };
}

function timeOf(value) {
  const t = new Date(value).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function ticketHeader(index, number, ticket, answersTotal, v) {
  const d = CUTS[v].description;
  const closedAt = ticket.sla_info?.solved_in_time;
  const statusParts = [
    oneLine(ticket.status?.name || '—'),
    `criado ${shortDateTime(ticket.created_at)}`,
    closedAt ? `fechado ${shortDateTime(closedAt)}` : null,
    plural(answersTotal, 'resposta', 'respostas')
  ].filter(Boolean);
  const desk = ticket.desk?.display_name || ticket.desk?.name || '—';
  return [
    `**${index}. Ticket #${number}**`,
    `**Título:** ${cut(oneLine(ticket.title || '—'), TITLE_MAX)}`,
    // Um campo por linha: o TICKET_FIELD do Prisma le ate o fim da linha.
    `**Cliente:** ${oneLine(ticket.client?.name || '—')}`,
    `**Mesa:** ${oneLine(desk)}`,
    `**Estágio:** ${oneLine(ticket.stage?.name || '—')}`,
    `**Responsável:** ${oneLine(ticket.responsible?.name || 'sem responsável')}`,
    `**Status:** ${statusParts.join(' | ')}`,
    `**Descrição:** ${htmlExcerpt(ticket.description, d) || 'Sem descrição'}`
  ].join('\n');
}

/**
 * Linhas da linha do tempo dentro do orcamento: tudo se cabe; senao a 1ª + as ultimas
 * que couberem, com a linha de omissao no meio.
 */
function fitTimeline(lines, budget, number) {
  const total = lines.reduce((s, l) => s + l.length + 1, 0);
  if (total <= budget || lines.length <= 2) return lines;
  const omission = (n) => `- … ${plural(n, 'resposta do meio omitida', 'respostas do meio omitidas')} (veja list_ticket_answers #${number})`;
  let used = lines[0].length + 1 + omission(lines.length).length + 1;
  const tail = [];
  for (let i = lines.length - 1; i > 0; i--) {
    if (used + lines[i].length + 1 > budget && tail.length > 0) break;
    used += lines[i].length + 1;
    tail.unshift(lines[i]);
  }
  const omitted = lines.length - 1 - tail.length;
  return omitted > 0 ? [lines[0], omission(omitted), ...tail] : [lines[0], ...tail];
}

function renderTicketBlock({ index, number, data, budget, v }) {
  const { ticket, answers, answersTotal, answersError, comms, commsError } = data;
  const max = CUTS[v].entry;
  const header = ticketHeader(index, number, ticket, answersTotal, v);
  const extra = [];
  if (answersError) extra.push(`- (não foi possível ler as respostas: erro ${answersError}; veja list_ticket_answers #${number})`);
  if (commsError) extra.push(`- (não foi possível ler as comunicações internas: erro ${commsError})`);
  const notFetched = answersTotal - answers.length;
  if (notFetched > 0) extra.push(`- (${plural(notFetched, 'resposta mais antiga não lida', 'respostas mais antigas não lidas')}; veja list_ticket_answers #${number})`);

  const entries = [...answers.map(a => answerEntry(a, max)), ...comms.map(c => communicationEntry(c, max))]
    .map((e, i) => ({ ...e, i }))
    .sort((a, b) => timeOf(a.time) - timeOf(b.time) || a.i - b.i)
    .map(e => e.line);

  const fixed = header.length + extra.reduce((s, l) => s + l.length + 1, 0) + 4;
  const timeline = fitTimeline(entries, Math.max(0, budget - fixed), number);
  const lines = [header, ...extra, ...timeline];
  return `${lines.join('\n')}\n\n`;
}

// 429 (o HttpClient ja retentou): para de disparar o lote; o que nao comecou vai para "Não lidos".
function markRateLimit(guard, response) {
  if (response?.error && Number(response.status) === RATE_LIMIT_STATUS) guard.rateLimited = true;
}

async function readTicket(api, number, includeComms, guard = { rateLimited: false }) {
  const ticketResponse = await api.fetchTicket(number);
  markRateLimit(guard, ticketResponse);
  if (ticketResponse.error) return { failure: ticketResponse };

  const [answersResponse, commsResponse] = await Promise.all([
    api.listTicketAnswers(number, 1, ANSWERS_LIMIT),
    includeComms ? api.listInternalCommunications(number, 1, ANSWERS_LIMIT) : Promise.resolve(null)
  ]);
  markRateLimit(guard, answersResponse);
  markRateLimit(guard, commsResponse);

  const answers = answersResponse.error ? [] : (answersResponse.data || []);
  const comms = !commsResponse || commsResponse.error ? [] : (commsResponse.data || []);
  return {
    ticket: ticketResponse.data || {},
    answers,
    answersTotal: answersResponse.error ? 0 : (answersResponse.total ?? answers.length),
    answersError: answersResponse.error ? answersResponse.status : null,
    comms,
    commsError: commsResponse?.error ? commsResponse.status : null
  };
}

function failureLine(number, failure) {
  if (failure.status === 404) return `- Ticket #${number}: não encontrado`;
  if (isTicketsLicenseError(failure)) return `- Ticket #${number}: ${ticketsLicenseMessage()}`;
  return `- Ticket #${number}: erro ${failure.status ?? 'desconhecido'}`;
}

// 404 e licenca nao adiantam repetir; o resto (5xx, tempo, excecao) entra em "Não lidos".
function isRetriable(failure) {
  return failure.status !== 404 && !isTicketsLicenseError(failure);
}

function formatConversations({ numbers, outcomes, pending, v, rateLimited = false }) {
  const okCount = outcomes.filter(o => o.data).length;
  const perTicket = Math.max(MIN_TICKET_BUDGET, Math.floor((RESPONSE_ITEM_BUDGET - FRAME_RESERVE) / numbers.length));

  let index = 0;
  const parts = outcomes
    .filter(o => o.data)
    .map(o => renderTicketBlock({ index: ++index, number: o.number, data: o.data, budget: perTicket, v }));

  const failures = outcomes.filter(o => o.failure);
  const retry = [...failures.filter(o => isRetriable(o.failure)).map(o => o.number), ...pending];
  const failureTitle = v === 'compact' ? 'Não foi possível ler:' : '**⚠️ Não foi possível ler:**';
  const failureBlock = failures.length
    ? [failureTitle, ...failures.map(o => failureLine(o.number, o.failure))].join('\n') + '\n\n'
    : '';

  const footLines = [`Lidos: ${okCount} de ${numbers.length}.`];
  if (rateLimited) footLines.push('A API respondeu 429 (limite de 120 requisições/min da organização): o MCP parou de consultar para não esgotar a cota. Aguarde cerca de 1 minuto antes de chamar de novo.');
  if (retry.length) {
    const retryList = retry.map(n => '#' + n).join(', ');
    footLines.push(`Não lidos: ${retryList} → chame de novo com ticket_numbers="${retry.join(',')}".`);
  }
  footLines.push(BATCH_HINT);
  const footerStr = footer(v);
  const footerBlock = footerStr ? '\n\n' + footerStr : '';
  const tail = `${failureBlock}${footLines.join('\n')}${footerBlock}`;

  const head = v === 'compact'
    ? `Conversas de ${plural(numbers.length, 'ticket', 'tickets')} (texto cortado; inteiro em get_ticket_answer)\n\n`
    : `**💬 Conversas de ${plural(numbers.length, 'ticket', 'tickets')}** (texto cortado; o inteiro sai em get_ticket_answer)\n\n`;

  return renderWithinBudget({ head, parts, tail, unit: 'tickets', verbosity: v });
}

async function execute(args, { api, verbosity, deadlineMs = DEFAULT_DEADLINE_MS }) {
  const v = verbosity === 'compact' ? 'compact' : 'rich';
  const numbers = parseTicketNumbers(args.ticket_numbers);
  const includeComms = args.include_internal_communications === true;

  try {
    const guard = { rateLimited: false };
    const { results, pending } = await mapWithDeadline(
      numbers,
      (number) => readTicket(api, number, includeComms, guard),
      { concurrency: CONCURRENCY, deadlineMs, shouldStop: () => guard.rateLimited }
    );

    const outcomes = results.map(r => {
      if (!r.ok) return { number: r.item, failure: { status: 'INTERNAL_ERROR', error: r.error?.message } };
      if (r.value.failure) return { number: r.item, failure: r.value.failure };
      return { number: r.item, data: r.value };
    });

    // Todos recusados pela licenca: o mesmo erro das outras tools de ticket.
    if (outcomes.length > 0 && pending.length === 0 && outcomes.every(o => o.failure && isTicketsLicenseError(o.failure))) {
      return ticketsLicenseErrorResponse();
    }

    return textResponse(formatConversations({ numbers, outcomes, pending, v, rateLimited: guard.rateLimited }));
  } catch (error) {
    return toolErrorResponse('Erro ao ler as conversas dos tickets', error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao ler as conversas dos tickets', execute),
  parseTicketNumbers,
  MAX_TICKETS
};
