/**
 * recorteReader.js — leitura paginada dos tickets de um recorte de `list_tickets`, para as
 * contagens feitas pelo MCP (a API nao agrupa por catalogo, por SLA nem por solicitante).
 *
 * Extraido de catalogGroupBy.js (spec 2026-12-14-cumprimento-sla-por-responsavel-e-solicitantes)
 * para os tres consumidores usarem o mesmo leitor: catalogGroupBy.js, slaGroupBy.js e
 * requestorGroupBy.js. Modulo interno da entidade tickets (nao e `_shared/`).
 *
 * Regras:
 *   - GET /tickets com os filtros do pedido (sem group_by/offset/limit), limit=200, offset 1..N.
 *   - A 1a pagina traz o total (X-Total-Items). Sem o header, so da para confiar numa 1a pagina
 *     incompleta; pagina cheia sem total = erro (nada e contado).
 *   - Teto: MAX_TICKETS (2.000 = 10 paginas de 200). Acima, NADA e contado: erro pedindo para
 *     encurtar o periodo ou afunilar (mensagem parametrizada pela dimensao).
 *   - Paginas 2..N com mapWithDeadline (concorrencia 4, prazo de 40 s). Pagina que falha, prazo
 *     estourado ou 429 (o HttpClient ja retentou; o MCP para para nao esgotar a cota da
 *     organizacao): leitura PARCIAL com aviso de quantos tickets foram lidos.
 *   - Ticket repetido entre paginas (o recorte mudou durante a leitura) conta uma vez. A paginacao
 *     e por offset: repetido entre paginas (ou menos tickets lidos que o total) = algum ticket
 *     pode ter sido pulado → leitura PARCIAL com aviso (nunca contagem "exata" em silencio).
 */

const { errorResponse, apiFailureResponse, isTicketsLicenseError, ticketsLicenseErrorResponse } = require('../_shared/errors');
const { mapWithDeadline, DEFAULT_DEADLINE_MS } = require('../_shared/boundedFanOut');

const PAGE_SIZE = 200;
const MAX_PAGES = 10;
const MAX_TICKETS = PAGE_SIZE * MAX_PAGES; // 2.000 tickets lidos no maximo por chamada
const CONCURRENCY = 4;
const RATE_LIMIT_STATUS = 429;

const fmt = (n) => n.toLocaleString('pt-BR');

class PageError extends Error {
  constructor(response) {
    super(response.error || 'página sem lista');
    this.response = response;
  }
}

function readPage(api, base, offset, guard) {
  return api.listTickets({ ...base, limit: PAGE_SIZE, offset }).then(response => {
    if (response.error && Number(response.status) === RATE_LIMIT_STATUS) guard.rateLimited = true;
    if (response.error || !Array.isArray(response.data)) throw new PageError(response.error ? response : { error: 'página sem lista', status: 'NO_DATA' });
    return response.data;
  });
}

/**
 * Erro de recorte acima do teto.
 * @param {number} total
 * @param {object} tooMany - { purpose, reader, extra?, narrow }
 *   purpose: "contar por área de catálogo" (titulo); reader: "A contagem por catálogo";
 *   extra: frase apos a explicacao (opcional); narrow: lista entre parenteses de como afunilar.
 */
function tooManyTicketsResponse(total, { purpose, reader, extra = '', narrow }) {
  return errorResponse(
    `**❌ Recorte grande demais para ${purpose}**\n\n` +
    `**Mensagem:** O recorte tem ${fmt(total)} tickets. ${reader} lê os tickets do recorte e vai até ${fmt(MAX_TICKETS)} por chamada; acima disso nada é contado (sem contagem parcial).${extra}\n\n` +
    `**Como resolver:** encurte o período (start_datetime/end_datetime, ex.: um mês por vez) ou afunile o recorte (${narrow}) e chame de novo, um recorte por vez.`
  );
}

function partialWarning(read, total, rateLimited, shifted = false) {
  let why = 'tempo/erro ao ler páginas do recorte';
  if (rateLimited) why = 'limite de requisições da API (429): o MCP parou de ler para não esgotar a cota da organização';
  else if (shifted) why = 'o recorte mudou durante a leitura (ticket fechado, reaberto ou editado entre as páginas) e algum ticket pode ter ficado de fora';
  return `Contagem PARCIAL: lidos ${fmt(read)} de ${fmt(total)} tickets do recorte (${why}). Os números abaixo contam só os tickets lidos. Chame de novo em instantes ou encurte o período.`;
}

/**
 * Le as paginas 2..N do recorte (a 1a ja veio). Para no prazo e no 429.
 * @returns {Promise<{ tickets: object[], incomplete: boolean, rateLimited: boolean }>}
 */
async function readRemainingPages({ api, base, pages, deadlineMs, startedAt }) {
  if (pages <= 1) return { tickets: [], incomplete: false, rateLimited: false };
  const guard = { rateLimited: false };
  const offsets = Array.from({ length: pages - 1 }, (_, i) => i + 2);
  const { results, pending } = await mapWithDeadline(offsets, (offset) => readPage(api, base, offset, guard), {
    concurrency: CONCURRENCY, deadlineMs, startedAt, shouldStop: () => guard.rateLimited
  });
  return {
    tickets: results.filter(r => r.ok).flatMap(r => r.value),
    incomplete: pending.length > 0 || results.some(r => !r.ok),
    rateLimited: guard.rateLimited
  };
}

/**
 * Le ticket repetido entre paginas (o recorte mudou durante a leitura) uma vez so.
 * @returns {{ tickets: object[], duplicates: number }}
 */
function dedupe(tickets) {
  const seen = new Set();
  const unique = tickets.filter(t => {
    const id = t?.ticket_number ?? t?.id;
    if (id === undefined || id === null) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  return { tickets: unique, duplicates: tickets.length - unique.length };
}

/** Total do recorte: X-Total-Items; sem header, so da para confiar numa 1a pagina incompleta. */
function recorteTotal(response, firstPage) {
  if (typeof response.total === 'number') return response.total;
  return firstPage.length < PAGE_SIZE ? firstPage.length : null;
}

/**
 * Le os tickets do recorte.
 *
 * @param {object} p
 * @param {object} p.api
 * @param {object} p.filters - filtros do pedido JA no formato da API (group_by/offset/limit sao descartados)
 * @param {object} p.tooMany - textos do erro de recorte grande demais (ver tooManyTicketsResponse)
 * @param {number} [p.deadlineMs]
 * @returns {Promise<{ error: true, response: object } | { error: false, tickets: object[], total: number, incomplete: boolean, rateLimited: boolean, warnings: string[] }>}
 *   `incomplete` = leitura parcial (vazio com incomplete nao e "nenhum ticket")
 */
async function readRecorte({ api, filters, tooMany, deadlineMs = DEFAULT_DEADLINE_MS }) {
  const startedAt = Date.now();
  const base = { ...filters };
  delete base.group_by;
  delete base.offset;
  delete base.limit;

  const first = await api.listTickets({ ...base, limit: PAGE_SIZE, offset: 1 });
  if (first.error) {
    if (isTicketsLicenseError(first)) return { error: true, response: ticketsLicenseErrorResponse() };
    return { error: true, response: apiFailureResponse('**❌ Erro ao ler os tickets do recorte**', first, '*Verifique os filtros e tente de novo.*') };
  }
  const firstPage = Array.isArray(first.data) ? first.data : [];
  const total = recorteTotal(first, firstPage);
  if (total === null) {
    return { error: true, response: apiFailureResponse('**❌ Erro ao ler os tickets do recorte**', { status: 'NO_TOTAL', error: 'a API não informou o total do recorte (X-Total-Items)' }, '*Tente de novo em instantes.*') };
  }
  if (total > MAX_TICKETS) return { error: true, response: tooManyTicketsResponse(total, tooMany) };

  const pages = Math.ceil(total / PAGE_SIZE);
  const rest = await readRemainingPages({ api, base, pages, deadlineMs, startedAt });
  const { tickets, duplicates } = dedupe([...firstPage, ...rest.tickets]);
  // Offset deslocou (repetido entre paginas ou faltou ticket): algum pode ter sido pulado.
  const shifted = !rest.incomplete && (duplicates > 0 || tickets.length < total);
  const incomplete = rest.incomplete || shifted;
  const warnings = incomplete ? [partialWarning(tickets.length, total, rest.rateLimited, shifted)] : [];
  return { error: false, tickets, total, incomplete, rateLimited: rest.rateLimited, warnings };
}

module.exports = { readRecorte, MAX_TICKETS, PAGE_SIZE };
