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
 * A leitura paginada (teto MAX_TICKETS = 2.000, prazo de 40 s, parada no 429, dedupe, aviso
 * de contagem PARCIAL) vive em recorteReader.js, compartilhada com slaGroupBy.js e
 * requestorGroupBy.js.
 *
 * Recorte por catalogo:
 *   - services_catalogs_item_ids sozinho (ate MAX_FILTER_IDS): vai a API como filtro.
 *   - catalog_query: filtra os tickets lidos cujo catalogo, area ou item contem o termo (sem
 *     caixa/acento) — a mesma regra do filtro `name` de GET /desks/{id}/services-catalogs-items.
 *   - catalog_query + services_catalogs_item_ids: UNIAO (casa o termo OU o item e um dos IDs),
 *     a mesma semantica da listagem sem group_by. Nesse caso (ou com mais de MAX_FILTER_IDS IDs)
 *     os IDs sao conferidos nos tickets lidos, nao mandados a API.
 */

const { DEFAULT_DEADLINE_MS } = require('../_shared/boundedFanOut');
const { normalizeText } = require('../_shared/fuzzyMatch');
const { MAX_FILTER_IDS } = require('./ticketListFilters');
const { readRecorte, MAX_TICKETS, PAGE_SIZE } = require('./recorteReader');

const NO_CATALOG_LABEL = '(sem catálogo)';
const SEP = ' › ';
const LABELS = { catalog: 'catálogo', catalog_area: 'área de catálogo', catalog_item: 'item de catálogo' };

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

/** Textos do erro de recorte grande demais (recorteReader), na dimensao de catalogo. */
function tooManyTexts(groupBy, catalogQuery) {
  return {
    purpose: `contar por ${LABELS[groupBy]}`,
    reader: 'A contagem por catálogo',
    extra: catalogQuery ? ` O catalog_query filtra os tickets depois da leitura: não reduz esse total.` : '',
    narrow: 'filter_by, services_catalogs_item_ids, responsável, cliente, estágio'
  };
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
  const base = { ...filters };
  delete base.group_by;
  delete base.offset;
  delete base.limit;
  delete base.services_catalogs_item_ids;

  const ids = parseIds(explicitItemIds);
  const idsToApi = ids.length > 0 && ids.length <= MAX_FILTER_IDS && !catalogQuery;
  if (idsToApi) base.services_catalogs_item_ids = ids.join(',');
  const matches = catalogMatcher(catalogQuery, ids.length > 0 && !idsToApi ? new Set(ids) : null);

  const recorte = await readRecorte({ api, filters: base, tooMany: tooManyTexts(groupBy, catalogQuery), deadlineMs });
  if (recorte.error) return recorte;
  const counted = matches ? recorte.tickets.filter(matches) : recorte.tickets;
  const buckets = countByGroup(counted, groupBy);
  return { error: false, buckets, agg: counted.length, warnings: recorte.warnings, incomplete: recorte.incomplete };
}

module.exports = { countTicketsByCatalog, MAX_TICKETS, PAGE_SIZE, NO_CATALOG_LABEL };
