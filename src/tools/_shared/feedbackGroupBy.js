/**
 * `group_by` dos relatórios de avaliação (spec 2026-12-16): CSAT por atendente, cliente,
 * canal (chats) ou mesa (tickets) numa chamada MCP só.
 *
 * A API devolve UM resumo somado; o agrupamento exige ler a lista de avaliações (paginada,
 * 200 por página) e agrupar aqui. O modelo barato errava paginando sozinho. Este módulo:
 *  - valida `group_by` contra o enum da entidade (`cfg.groupBy`);
 *  - lê as páginas 2..N (página 1 vem da chamada principal do motor), com teto de páginas,
 *    concorrência e prazo contado do início do execute;
 *  - agrega por ID (avaliações, média, notas 1-2) e ordena (pior primeiro, poucos no fim);
 *  - renderiza a tabela (igual em rich e compact) com a linha de cobertura e o corte no teto.
 *
 * Chamado por `_shared/feedbackReport.js` (motor). `deadlineRequestOptions` também serve a
 * get_chats_attended_by_attendant (mesmo prazo e mesmo timeout por chamada).
 */

const { errorResponse } = require('./errors');
const { escapeCell } = require('./markdown');
const { RESPONSE_ITEM_BUDGET } = require('./format');
const { mapWithDeadline } = require('./boundedFanOut');

const GROUP_PAGE_LIMIT = 200;
const MAX_GROUP_PAGES = 5;
const GROUP_CONCURRENCY = 2;
const GROUP_TIME_BUDGET_MS = 40000;
// Cada chamada /reports/* tem 1 tentativa de até 50 s (HEAVY_REPORT_REQUEST); dentro do prazo,
// o timeout é min(50 s, restante). Abaixo de 5 s a chamada não sai (não daria tempo de responder).
const CALL_MAX_TIMEOUT_MS = 50000;
const CALL_MIN_TIMEOUT_MS = 5000;
const FEW_RATINGS = 3;
const PARTIAL_STATUSES = new Set(['TIMEOUT', 'CONNECTION_ERROR']);

// Relógio injetável (testes trocam `clock.now`).
const clock = { now: () => Date.now() };

/**
 * Opções HTTP de uma chamada dentro do prazo: `{ timeout }` = min(50 s, restante), ou `null`
 * quando o restante é menor que 5 s (a chamada não sai).
 * @param {number} startedAt - clock.now() do início do execute
 * @param {number} [budgetMs=GROUP_TIME_BUDGET_MS]
 * @returns {{timeout:number}|null}
 */
function deadlineRequestOptions(startedAt, budgetMs = GROUP_TIME_BUDGET_MS) {
  const remaining = startedAt + budgetMs - clock.now();
  if (remaining < CALL_MIN_TIMEOUT_MS) return null;
  return { timeout: Math.min(CALL_MAX_TIMEOUT_MS, remaining) };
}

/** Inteiro com separador de milhar pt-BR (1340 → "1.340"). */
function intBR(n) {
  const digits = String(Math.trunc(Number(n) || 0));
  const sign = digits.startsWith('-') ? '-' : '';
  const abs = sign ? digits.slice(1) : digits;
  const groups = [];
  for (let end = abs.length; end > 0; end -= 3) groups.unshift(abs.slice(Math.max(0, end - 3), end));
  return sign + groups.join('.');
}

/** Decimal pt-BR com `digits` casas (3.9 → "3,90"). */
function decimalBR(value, digits) {
  return Number(value).toFixed(digits).replace('.', ',');
}

/** Percentual pt-BR com 1 casa, sem ",0" (12.5 → "12,5%"; 0 → "0%"). */
function percentBR(value) {
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? String(rounded) : decimalBR(rounded, 1)}%`;
}

function hasGroupBy(args) {
  return args.group_by != null && args.group_by !== '';
}

/**
 * Erro local (sem chamar a API) quando `group_by` está fora do enum da entidade.
 * @returns {object|null} errorResponse ou null (válido / ausente)
 */
function validateGroupBy(args, cfg) {
  if (!hasGroupBy(args)) return null;
  const accepted = Object.keys(cfg.groupBy || {});
  if (accepted.includes(args.group_by)) return null;
  // Valor cru não é ecoado inteiro (entrada livre do modelo): no máximo 40 caracteres.
  const shown = String(args.group_by).slice(0, 40);
  return errorResponse(
    `**Problema:** group_by "${shown}" não existe no relatório de avaliações de ${cfg.entityLabel.toLowerCase()}.\n\n` +
    `**Como resolver:** use um destes valores: ${accepted.join(', ')}. Ou omita group_by para o resumo total.`
  );
}

/** Filtros da chamada principal com group_by: lista na página 1, 200 por página. */
function groupMainFilters(cfg) {
  return { [cfg.listParamKey]: true, offset: 1, limit: GROUP_PAGE_LIMIT };
}

/**
 * Classifica o resultado de uma página > 1: itens, parcial (motivo) ou erro de API.
 * Exceção lançada na chamada (`slot.ok === false`) vira parcial "falha", mas vai ao log:
 * o makeRequest devolve `{error,status}` sem lançar, então isso é bug, não rede.
 */
function classifyPage(slot, logger) {
  if (!slot.ok) {
    logger?.warn?.('group_by: exceção ao ler página do relatório de avaliações', { page: slot.item, message: slot.error?.message });
    return { partial: 'failure' };
  }
  const value = slot.value;
  if (value?.skipped) return { partial: 'time' };
  if (value?.error) {
    return PARTIAL_STATUSES.has(value.status) ? { partial: 'failure' } : { error: value };
  }
  return { page: value };
}

/** Erro de API que derruba o relatório (não parcial): 429, 403, 422, 5xx após o retry. */
function isFatalPageError(value) {
  return Boolean(value?.error) && !PARTIAL_STATUSES.has(value.status);
}

/**
 * Junta os itens de uma página sem repetir avaliação já lida (mesmo `id`): as páginas saem em
 * momentos diferentes e uma avaliação nova no período pode deslocar a paginação.
 */
function pushUnique(items, seen, pageItems) {
  for (const item of pageItems) {
    const id = item?.id;
    if (id !== null && id !== undefined) {
      if (seen.has(String(id))) continue;
      seen.add(String(id));
    }
    items.push(item);
  }
}

/**
 * Lê as páginas 2..N da lista de avaliações.
 * @param {object} p
 * @param {object} p.api
 * @param {object} p.cfg - cfg do motor (apiMethod, listDataKey)
 * @param {object} p.filters - filtros da chamada principal (com lista)
 * @param {Array} p.firstList - lista da página 1
 * @param {number} p.total - avaliados do resumo principal
 * @param {number} p.startedAt - clock.now() do início do execute
 * @param {object} [p.logger] - recebe o warn de exceção numa página
 * @returns {Promise<{items:Array, total:number, pagesRead:number, reasons:Set<string>, error?:object, page?:number}>}
 */
async function readGroupPages({ api, cfg, filters, firstList, total, startedAt, logger }) {
  const items = [];
  const seen = new Set();
  pushUnique(items, seen, firstList);
  const reasons = new Set();
  const totalPages = Math.max(1, Math.ceil(total / GROUP_PAGE_LIMIT));
  const planned = Math.min(totalPages, MAX_GROUP_PAGES);
  if (planned < totalPages) reasons.add('cap');

  const pages = [];
  // Página 1 curta (menos que o limite): não há mais o que ler, mesmo que o resumo conte mais.
  if (firstList.length >= GROUP_PAGE_LIMIT) {
    for (let p = 2; p <= planned; p += 1) pages.push(p);
  }

  // Erro que derruba o relatório (ex.: 429) para o lote: as páginas que não saíram não gastam cota.
  let stop = false;
  const { results, pending } = await mapWithDeadline(pages, async (page) => {
    const options = deadlineRequestOptions(startedAt);
    if (!options) return { skipped: true };
    const value = await cfg.apiMethod(api, { ...filters, offset: page }, options);
    if (isFatalPageError(value)) stop = true;
    return value;
  }, { concurrency: GROUP_CONCURRENCY, deadlineMs: GROUP_TIME_BUDGET_MS, startedAt, now: clock.now, shouldStop: () => stop });

  if (pending.length > 0) reasons.add('time');
  let pagesRead = 1;
  for (const slot of results) {
    const outcome = classifyPage(slot, logger);
    if (outcome.error) return { error: outcome.error, page: slot.item };
    if (outcome.partial) {
      reasons.add(outcome.partial);
      continue;
    }
    pagesRead += 1;
    pushUnique(items, seen, (outcome.page.data || {})[cfg.listDataKey] || []);
  }
  return { items, total, pagesRead, reasons };
}

function groupKey(dim, item) {
  const { id, name } = dim.key(item);
  const hasId = id !== null && id !== undefined && id !== '';
  if (!hasId) return { key: '∅', label: dim.nullLabel };
  if (dim.showId === false) return { key: String(id), label: escapeCell(String(name ?? id)) };
  const shownId = escapeCell(String(id));
  const label = name ? `${escapeCell(String(name))} (#${shownId})` : `#${shownId}`;
  return { key: String(id), label };
}

/**
 * Agrega as avaliações por grupo. Avaliação sem nota numérica válida (> 0) fica fora.
 * @returns {Array<{label:string, count:number, average:number, low:number}>} ordenados
 */
function aggregateGroups(items, dim) {
  const groups = new Map();
  for (const item of items) {
    const rating = Number(item?.rating);
    if (!Number.isFinite(rating) || rating <= 0) continue;
    const { key, label } = groupKey(dim, item);
    const group = groups.get(key) || { label, count: 0, sum: 0, low: 0 };
    group.count += 1;
    group.sum += rating;
    if (rating <= 2) group.low += 1;
    groups.set(key, group);
  }
  const list = [...groups.values()].map(g => ({ label: g.label, count: g.count, average: g.sum / g.count, low: g.low }));
  const byRank = (a, b) => (a.average - b.average) || (b.count - a.count);
  const enough = list.filter(g => g.count >= FEW_RATINGS).sort(byRank);
  const few = list.filter(g => g.count < FEW_RATINGS).sort(byRank);
  return [...enough, ...few];
}

function groupRow(group) {
  const lowPct = percentBR((group.low / group.count) * 100);
  const few = group.count < FEW_RATINGS ? ' · poucas avaliações' : '';
  return `| ${group.label} | ${group.count} | ${decimalBR(group.average, 2)} | ${group.low} (${lowPct})${few} |\n`;
}

const REASON_TEXT = {
  cap: `teto de ${MAX_GROUP_PAGES} páginas (${intBR(MAX_GROUP_PAGES * GROUP_PAGE_LIMIT)} avaliações)`,
  time: `tempo esgotado (${GROUP_TIME_BUDGET_MS / 1000} s)`,
  failure: 'uma página não respondeu (timeout ou falha de rede)'
};

function coverageLine(read, cfg) {
  const { items, total, pagesRead, reasons } = read;
  const count = items.length;
  if (total <= 0 && count === 0) return 'Cobertura: nenhuma avaliação no período.';
  if (reasons.size === 0 && count >= total) return `Cobertura: todas as ${intBR(Math.max(total, count))} avaliações do período.`;
  const why = [...reasons].map(r => REASON_TEXT[r]).join(' e ');
  const filters = (cfg.filterKeys || ['responsible_ids']).join(', ');
  return `Cobertura: ${intBR(count)} de ${intBR(total)} avaliações lidas (${pagesRead} ${pagesRead === 1 ? 'página' : 'páginas'}); grupos calculados sobre o lido.` +
    (why ? ` Motivo: ${why}.` : '') +
    ` Para cobrir tudo, use um período menor ou filtre por ${filters}.`;
}

/**
 * Seção "Por <dimensão>" (tabela por grupo), dentro do orçamento `maxChars`.
 * O corte é no fim de uma linha; a linha de corte diz quantos grupos ficaram de fora.
 */
function renderGroupSection(read, cfg, dimName, maxChars = RESPONSE_ITEM_BUDGET) {
  const dim = cfg.groupBy[dimName];
  const groups = aggregateGroups(read.items, dim);
  let head = `**${dim.title}** (período principal; comparação só no total)\n${coverageLine(read, cfg)}\n`;
  if (groups.length === 0) return `${head}Nenhuma avaliação para agrupar.\n`;
  head += `| ${dim.column} | Avaliações | Média | Notas 1-2 |\n|---|---|---|---|\n`;

  const rows = groups.map(groupRow);
  const cutLine = (out) => `\n✂️ ${out} ${out === 1 ? 'grupo ficou' : 'grupos ficaram'} de fora (resposta limitada a ~${RESPONSE_ITEM_BUDGET / 1000}k caracteres): os de média mais alta e os de poucas avaliações. Para ver todos, reduza o recorte.\n`;
  const full = head + rows.join('');
  if (full.length <= maxChars) return full;

  let text = head;
  let shown = 0;
  const reserve = cutLine(rows.length).length;
  while (shown < rows.length && text.length + rows[shown].length + reserve <= maxChars) {
    text += rows[shown];
    shown += 1;
  }
  return text + cutLine(rows.length - shown);
}

module.exports = {
  GROUP_PAGE_LIMIT, MAX_GROUP_PAGES, GROUP_CONCURRENCY, GROUP_TIME_BUDGET_MS, CALL_MAX_TIMEOUT_MS, CALL_MIN_TIMEOUT_MS,
  clock, deadlineRequestOptions, intBR, decimalBR, percentBR,
  hasGroupBy, validateGroupBy, groupMainFilters, readGroupPages, aggregateGroups, renderGroupSection
};
