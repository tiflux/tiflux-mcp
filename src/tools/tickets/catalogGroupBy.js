/**
 * catalogGroupBy.js — contagem de tickets por catalogo / area de catalogo / item de catalogo,
 * EXATA no periodo (spec 2026-12-14-conversas-em-lote-contagem-por-catalogo-ramal-recurso-ticket,
 * S2, decisao 3 revista em 2026-12-14).
 *
 * Modulo interno da entidade tickets (so `list_tickets` consome). A API nao tem `group_by`
 * de catalogo (pedido #104890), entao, ate ela entregar, o MCP LE OS TICKETS DO RECORTE em
 * paginas (GET /tickets com os mesmos filtros do pedido, limit=200, offset 1..N) e agrupa pelo
 * catalogo gravado em cada ticket (`services_catalog`: catalog_name, area_name, item_name, id).
 * O ticket carrega o catalogo dele, entao item inativo/removido da mesa conta na area e no
 * catalogo certos; ticket sem catalogo sai na linha "(sem catálogo)". A soma das linhas e o
 * total do recorte.
 *
 * Teto: MAX_TICKETS (2.000 = 10 paginas de 200) dentro do prazo de 40 s (mapWithDeadline,
 * concorrencia 4). A 1a pagina traz o total (X-Total-Items): acima do teto, NADA e contado
 * (erro pedindo para encurtar o periodo ou afunilar). Pagina que falha, prazo estourado ou 429
 * (o HttpClient ja retentou; o MCP para de consultar para nao esgotar a cota da organizacao)
 * no meio da leitura: a contagem sai PARCIAL com aviso de quantos tickets foram lidos.
 *
 * Recorte por catalogo:
 *   - services_catalogs_item_ids sozinho (ate MAX_FILTER_IDS): vai a API como filtro.
 *   - catalog_query: filtra os tickets lidos cujo catalogo, area ou item contem o termo (sem
 *     caixa/acento) — a mesma regra do filtro `name` de GET /desks/{id}/services-catalogs-items.
 *   - catalog_query + services_catalogs_item_ids: UNIAO (casa o termo OU o item e um dos IDs),
 *     a mesma semantica da listagem sem group_by. Nesse caso (ou com mais de MAX_FILTER_IDS IDs)
 *     os IDs sao conferidos nos tickets lidos, nao mandados a API.
 */

const { errorResponse, apiFailureResponse, isTicketsLicenseError, ticketsLicenseErrorResponse } = require('../_shared/errors');
const { mapWithDeadline, DEFAULT_DEADLINE_MS } = require('../_shared/boundedFanOut');
const { normalizeText } = require('../_shared/fuzzyMatch');
const { MAX_FILTER_IDS } = require('./ticketListFilters');

const PAGE_SIZE = 200;
const MAX_PAGES = 10;
const MAX_TICKETS = PAGE_SIZE * MAX_PAGES; // 2.000 tickets lidos no maximo por chamada
const CONCURRENCY = 4;
const RATE_LIMIT_STATUS = 429;
const NO_CATALOG_LABEL = '(sem catálogo)';
const SEP = ' › ';
const LABELS = { catalog: 'catálogo', catalog_area: 'área de catálogo', catalog_item: 'item de catálogo' };

const fmt = (n) => n.toLocaleString('pt-BR');
const clean = (value) => String(value || '').trim();

/** Ticket sem catalogo: sem services_catalog ou sem item/area/catalogo gravado. */
function hasCatalog(sc) {
  return Boolean(sc && (sc.id || clean(sc.item_name) || clean(sc.area_name) || clean(sc.catalog_name)));
}

/** Grupo do ticket na dimensao pedida: `{ key, period, services_catalogs_item_id? }`. */
function groupOf(ticket, groupBy) {
  const sc = ticket?.services_catalog;
  if (!hasCatalog(sc)) return { key: NO_CATALOG_LABEL, period: NO_CATALOG_LABEL };
  const catalog = clean(sc.catalog_name) || NO_CATALOG_LABEL;
  if (groupBy === 'catalog') return { key: catalog, period: catalog };
  const area = `${catalog}${SEP}${clean(sc.area_name) || '(sem área)'}`;
  if (groupBy === 'catalog_area') return { key: area, period: area };
  const label = `${area}${SEP}${clean(sc.item_name) || 'Item ' + sc.id}`;
  // Por item, a chave e o ID: itens homonimos ficam em linhas separadas.
  return { key: sc.id ? `#${sc.id}` : label, period: label, services_catalogs_item_id: sc.id || undefined };
}

/** Filtro local do recorte por catalogo (catalog_query e/ou IDs conferidos no ticket). */
function catalogMatcher(catalogQuery, localIds) {
  const term = normalizeText(catalogQuery);
  if (!term && !localIds) return null;
  return (ticket) => {
    const sc = ticket?.services_catalog;
    if (!hasCatalog(sc)) return false;
    if (localIds && sc.id && localIds.has(String(sc.id))) return true;
    return Boolean(term) && [sc.catalog_name, sc.area_name, sc.item_name].some(name => normalizeText(name).includes(term));
  };
}

function parseIds(raw) {
  return raw ? [...new Set(String(raw).split(',').map(s => s.trim()).filter(Boolean))] : [];
}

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

function tooManyTicketsResponse(total, groupBy, catalogQuery) {
  const afterRead = catalogQuery ? ` O catalog_query filtra os tickets depois da leitura: não reduz esse total.` : '';
  return errorResponse(
    `**❌ Recorte grande demais para contar por ${LABELS[groupBy]}**\n\n` +
    `**Mensagem:** O recorte tem ${fmt(total)} tickets. A contagem por catálogo lê os tickets do recorte e vai até ${fmt(MAX_TICKETS)} por chamada; acima disso nada é contado (sem contagem parcial).${afterRead}\n\n` +
    `**Como resolver:** encurte o período (start_datetime/end_datetime, ex.: um mês por vez) ou afunile o recorte (filter_by, services_catalogs_item_ids, responsável, cliente, estágio) e chame de novo, um recorte por vez.`
  );
}

function partialWarning(read, total, rateLimited) {
  const why = rateLimited
    ? 'limite de requisições da API (429): o MCP parou de ler para não esgotar a cota da organização'
    : 'tempo/erro ao ler páginas do recorte';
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

/** Le ticket repetido entre paginas (o recorte mudou durante a leitura) uma vez so. */
function dedupe(tickets) {
  const seen = new Set();
  return tickets.filter(t => {
    const id = t?.ticket_number ?? t?.id;
    if (id === undefined || id === null) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Total do recorte: X-Total-Items; sem header, so da para confiar numa 1a pagina incompleta. */
function recorteTotal(response, firstPage) {
  if (typeof response.total === 'number') return response.total;
  return firstPage.length < PAGE_SIZE ? firstPage.length : null;
}

function countByGroup(tickets, groupBy) {
  const groups = new Map();
  for (const ticket of tickets) {
    const { key, ...bucket } = groupOf(ticket, groupBy);
    const entry = groups.get(key) || { ...bucket, count: 0 };
    entry.count += 1;
    groups.set(key, entry);
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.period.localeCompare(b.period));
}

/**
 * Conta os tickets do recorte por catalogo/area/item.
 *
 * @param {object} p
 * @param {object} p.api
 * @param {object} p.filters - filtros do pedido JA no formato da API (sem group_by)
 * @param {string} p.groupBy - 'catalog' | 'catalog_area' | 'catalog_item'
 * @param {string} [p.catalogQuery]
 * @param {string} [p.explicitItemIds] - services_catalogs_item_ids informado ("11,12")
 * @param {number} [p.deadlineMs]
 * @returns {Promise<{ error: true, response: object } | { error: false, buckets: object[], agg: number, warnings: string[], incomplete: boolean }>}
 *   buckets no shape de renderDimension (`{ period, services_catalogs_item_id?, count }`), da maior
 *   contagem para a menor; `incomplete` = leitura parcial (vazio com incomplete nao e "nenhum ticket")
 */
async function countTicketsByCatalog({ api, filters, groupBy, catalogQuery, explicitItemIds, deadlineMs = DEFAULT_DEADLINE_MS }) {
  const startedAt = Date.now();
  const base = { ...filters };
  delete base.group_by;
  delete base.offset;
  delete base.limit;
  delete base.services_catalogs_item_ids;

  const ids = parseIds(explicitItemIds);
  const idsToApi = ids.length > 0 && ids.length <= MAX_FILTER_IDS && !catalogQuery;
  if (idsToApi) base.services_catalogs_item_ids = ids.join(',');
  const matches = catalogMatcher(catalogQuery, ids.length > 0 && !idsToApi ? new Set(ids) : null);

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
  if (total > MAX_TICKETS) return { error: true, response: tooManyTicketsResponse(total, groupBy, catalogQuery) };

  const pages = Math.ceil(total / PAGE_SIZE);
  const rest = await readRemainingPages({ api, base, pages, deadlineMs, startedAt });
  const read = dedupe([...firstPage, ...rest.tickets]);
  const counted = matches ? read.filter(matches) : read;
  const buckets = countByGroup(counted, groupBy);
  const agg = counted.length;

  const warnings = [];
  const incomplete = rest.incomplete;
  if (incomplete) warnings.push(partialWarning(read.length, total, rest.rateLimited));
  return { error: false, buckets, agg, warnings, incomplete };
}

module.exports = { countTicketsByCatalog, MAX_TICKETS, PAGE_SIZE, NO_CATALOG_LABEL };
