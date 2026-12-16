/**
 * Motor compartilhado dos relatórios de avaliação de atendimento (feedback).
 *
 * get_chats_feedback_report e get_tickets_feedback_report têm fluxo idêntico
 * (validação de período, resolução do período de comparação, 2 chamadas
 * sequenciais à API, cálculo de Δ/Δ% sobre o summary, tabela de métricas e
 * lista opcional de itens). Antes, os 2 slices duplicavam ~90% do execute
 * (Sonar: 53.1% de duplicação em new code). Este motor concentra o fluxo comum
 * e recebe, via `cfg`, apenas o que diverge por entidade:
 *  - método da API (getChatsFeedbackReport vs getTicketsFeedbackReport)
 *  - chaves do payload (lista + métrica de "avaliados")
 *  - métricas do summary e o render da tabela de itens (colunas/mapeamento)
 *
 * CLAUDE.md autoriza extrair para `_shared/` quando há duplicação real (≥3
 * slices contando get_tickets_comparison, que compartilha reportMath).
 */

const { textResponse } = require('./response');
const { errorResponse, extractApiErrorCode } = require('./errors');
const { footer, listVerbosity, cutCountLabel, renderWithinBudget, RESPONSE_ITEM_BUDGET } = require('./format');
const { previousPeriod, validatePeriod } = require('./periodMath');
const { capIds, calcDelta, formatDeltaStr } = require('./reportMath');
const { clock, hasGroupBy, validateGroupBy, groupMainFilters, readGroupPages, renderGroupSection } = require('./feedbackGroupBy');

// H25: relatório de UM DIA (start_date === end_date, ambas data pura YYYY-MM-DD)
// é um pedido válido ("como foi a satisfação de ontem?") — sem isso,
// validatePeriod rejeita (end > start é exigido) porque duração zero também
// serve a get_tickets_comparison, que não deve mudar (periodMath.validatePeriod
// continua intocado; o desvio fica aqui, específico dos relatórios de feedback).
const PURE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isSameDayReport(start, end) {
  return typeof start === 'string' && typeof end === 'string' &&
    PURE_DATE_PATTERN.test(start) && start === end;
}

/**
 * Valida um período de relatório de feedback, aceitando o caso especial de um
 * dia só (H25) antes de cair no `validatePeriod` genérico.
 */
function validateReportPeriod(start, end) {
  if (isSameDayReport(start, end)) return { valid: true };
  return validatePeriod(start, end);
}

/**
 * Início do período depois de hoje (dia UTC; a API de chats corta no fuso da organização): não há
 * dado a buscar — erro de validação sem chamar a API (spec 2026-12-14, L5).
 */
function isFutureStart(start, now = new Date()) {
  if (typeof start !== 'string') return false;
  const day = start.substring(0, 10);
  return PURE_DATE_PATTERN.test(day) && day > now.toISOString().substring(0, 10);
}

/**
 * Notas do relatório: o critério do recorte (cfg.periodCriterion). Falha de
 * agregação da API de chats chega como 503 (periodErrorResponse), não como
 * resumo zerado: zero com 200 é zero real (v2.96.1, BL-054: a API corrigiu a corrida que zerava o resumo).
 */
function reportNotes(cfg, { start_date, end_date }) {
  const notes = [];
  if (typeof cfg.periodCriterion === 'function') notes.push(cfg.periodCriterion(start_date, end_date));
  return notes;
}

// H27: chaves de métrica que a API zera por default quando não há avaliação
// no período (sem isso, "0.0" aparenta ser uma média real de nota zero).
const ZERO_HIDDEN_METRIC_KEYS = ['rating_average', 'answers_percentage'];

/**
 * Remove as métricas de "0.0 falso" de um summary quando o período não teve
 * NENHUMA avaliação (evaluatedCount === 0). Retorna o summary como está quando
 * há pelo menos 1 avaliado — não mascara uma média real de 0.
 */
function hideZeroEvaluatedMetrics(summary, evaluatedCount) {
  if (evaluatedCount !== 0) return summary;
  const view = { ...summary };
  for (const key of ZERO_HIDDEN_METRIC_KEYS) delete view[key];
  return view;
}

// Paginacao efetiva da lista (mesmo clamp enviado a API: offset >= 1, limit 1..200).
function effectivePage(offset, limit) {
  return {
    effectiveLimit: Math.min(Math.max(1, Number.parseInt(limit, 10) || 20), 200),
    effectiveOffset: Math.max(1, Number.parseInt(offset, 10) || 1)
  };
}

/**
 * Lista de itens no modo compact. include_list e pedido explicito do usuario: o
 * payload ja foi cobrado na API (listParamKey vai na request), entao suprimi-lo
 * era perda de dado. Teto por item (F3): a lista desconta o texto que a precede.
 */
function compactListLines(report, cfg, prefixLength) {
  const { args: { offset, limit }, mainData, evaluated } = report;
  const list = mainData[cfg.listDataKey] || [];
  const { effectiveLimit, effectiveOffset } = effectivePage(offset, limit);

  if (list.length === 0) {
    return [`Avaliados (0/${evaluated}): nenhum item no período com os filtros aplicados.`];
  }
  if (typeof cfg.renderListCompact !== 'function') {
    // Caller nao forneceu renderListCompact — degrada para o render rich
    // (cfg.renderList) em vez de lancar TypeError. Achado de revisao do #90.
    const title = `Avaliados (${list.length}/${evaluated}) — formato completo (sem renderer compact):`;
    const maxChars = RESPONSE_ITEM_BUDGET - prefixLength - title.length - 1;
    return [title, cfg.renderList(list, { effectiveLimit, effectiveOffset, evaluatedTotal: evaluated, maxChars }).trimEnd()];
  }
  // O titulo (com a contagem) vai no cabecalho do render: quando o teto corta,
  // passa a contar os itens mostrados (`truncatedTitle`).
  const title = `Avaliados (${list.length}/${evaluated})\n`;
  const truncatedTitle = (shown) => `Avaliados (${cutCountLabel(shown, evaluated, list.length)})\n`;
  const moreLine = list.length === effectiveLimit ? `→ offset: ${effectiveOffset + 1} p/ mais` : '';
  const maxChars = RESPONSE_ITEM_BUDGET - prefixLength;
  return [cfg.renderListCompact(list, { effectiveLimit, effectiveOffset, moreLine, maxChars, title, truncatedTitle }).trimEnd()];
}

// Valor numerico de verdade: null (H27), '' ou texto nao numerico viram "—" (nunca 0).
function isMetricValue(v) {
  return v != null && String(v).trim() !== '' && Number.isFinite(Number(v));
}

// Linha "anterior → atual" do compact. A variacao so sai com os dois periodos avaliados (H27);
// em taxa (%) o Δ absoluto e em pontos percentuais (p.p.) e o entre parenteses e relativo.
function comparedMetric(label, curr, prev, unit = '') {
  const hasPrev = isMetricValue(prev);
  const hasCurr = isMetricValue(curr);
  const prevStr = hasPrev ? prev + unit : '—';
  const currStr = hasCurr ? curr + unit : '—';
  const pair = `${label} ${prevStr} → ${currStr}`;
  if (!hasPrev || !hasCurr) return pair;
  const { delta, deltaPercent } = calcDelta(curr, prev);
  const deltaStr = formatDeltaStr(delta, deltaPercent);
  return `${pair}, Δ ${unit === '%' ? deltaStr.replace(' (', ' p.p. (') : deltaStr}`;
}

function renderCompactReport(report, cfg) {
  const { args: { start_date, end_date, include_list }, compareStart, compareEnd, mainSummary, compareSummary, evaluated, prevEvaluated } = report;
  const { delta, deltaPercent } = calcDelta(evaluated, prevEvaluated);
  const ratingAvg = mainSummary.rating_average ?? '—';
  const deltaStr = formatDeltaStr(delta, deltaPercent);

  let metricsLine = `Comparação: ${compareStart} a ${compareEnd} | respondidos ${mainSummary.answers_percentage ?? '—'}%`;
  if (cfg.finishedKey && mainSummary[cfg.finishedKey] != null) {
    metricsLine += ` | finalizados ${mainSummary[cfg.finishedKey]}`;
  }
  if (mainSummary.clients_evaluated != null) {
    metricsLine += ` | clientes ${mainSummary.clients_evaluated}`;
  }

  const lines = [
    `Avaliações de ${cfg.entityLabel.toLowerCase()} (${start_date} a ${end_date}): média ${ratingAvg} | avaliados ${evaluated} vs ${prevEvaluated} → Δ ${deltaStr}`,
    metricsLine,
    `Variação (comparação → atual): ${comparedMetric('média', mainSummary.rating_average, compareSummary.rating_average)} | ${comparedMetric('respondidos', mainSummary.answers_percentage, compareSummary.answers_percentage, '%')}`,
    ...report.notes
  ];

  if (include_list) {
    const prefixLength = lines.join('\n').length + 1 + report.autoCompactNotice.length;
    lines.push(...compactListLines(report, cfg, prefixLength));
  }
  if (report.group) {
    const prefixLength = lines.join('\n').length + 1;
    lines.push(renderGroupSection(report.group.read, cfg, report.group.dim, RESPONSE_ITEM_BUDGET - prefixLength).trimEnd());
  }

  return lines.join('\n') + report.autoCompactNotice;
}

function renderRichReport(report, cfg) {
  const { args: { start_date, end_date, include_list, offset, limit }, compareStart, compareEnd, mainData, mainSummary, compareSummary, evaluated } = report;
  const label = cfg.entityLabel;

  let out = `**📊 Relatório de avaliações de atendimento — ${label}**\n\n`;
  out += `**Período principal:** ${start_date} a ${end_date}\n`;
  out += `**Período de comparação:** ${compareStart} a ${compareEnd}\n\n`;
  if (report.notes.length > 0) out += `${report.notes.join('\n\n')}\n\n`;

  out += `| Métrica | Período atual | Período anterior | Δ |\n`;
  out += `|---------|--------------|-----------------|---|\n`;

  for (const metric of cfg.metrics) {
    out += metricRow(metric, mainSummary[metric.key], compareSummary[metric.key]);
  }

  const footerStr = footer('rich');

  // group_by: tabela por grupo no lugar da lista (include_list e ignorado)
  if (report.group) {
    const maxChars = RESPONSE_ITEM_BUDGET - out.length - footerStr.length - 2;
    out += `\n${renderGroupSection(report.group.read, cfg, report.group.dim, maxChars)}`;
  }

  // Lista de itens (se solicitada)
  if (include_list) {
    const list = mainData[cfg.listDataKey] || [];
    const listTitle = (count) => `\n**📋 ${label} avaliados no período (${count}):**\n\n`;
    const title = listTitle(`${list.length} itens`);

    if (list.length === 0) {
      out += `${title}*Nenhum ${cfg.entitySingular} avaliado encontrado no período com os filtros aplicados.*\n`;
    } else {
      const { effectiveLimit, effectiveOffset } = effectivePage(offset, limit);
      // Teto por item (F3): a lista desconta o texto que a precede e o rodape.
      // O titulo vai no cabecalho do render: quando o teto corta, conta os itens mostrados.
      const maxChars = RESPONSE_ITEM_BUDGET - out.length - footerStr.length - 1;
      const truncatedTitle = (shown) => listTitle(cutCountLabel(shown, evaluated, list.length, 'itens'));
      out += cfg.renderList(list, { effectiveLimit, effectiveOffset, evaluatedTotal: evaluated, maxChars, title, truncatedTitle });
    }
  }

  return footerStr ? `${out}\n${footerStr}` : out;
}

// Dica do erro do período principal. 403 com `desk_ids` no corpo (40302): a chave
// não tem acesso a uma das mesas filtradas — não é falta de permissão de relatório.
function mainErrorHint(response, baseFilters) {
  if (response.status !== 403) return '*Verifique os filtros e o intervalo de datas.*';
  if (baseFilters.desk_ids && String(response.error).includes('desk_ids')) {
    return `*Sua API key não tem acesso a uma ou mais mesas de desk_ids (${baseFilters.desk_ids}). Remova a mesa recusada (ver mensagem acima) ou use uma chave com acesso a ela.*`;
  }
  return '*Este relatório requer permissão de administrador/relatórios. Verifique as permissões da sua API key.*';
}

// Dica do TIMEOUT (uma tentativa de até 50s, sem retry): timeout é custo do cálculo
// para o recorte, não falha transitória — pede um recorte menor com os filtros da
// própria entidade (cfg.filterKeys), nunca "tente novamente em instantes". O custo é o
// resumo agregado do período filtrado (api_rails): só período e filtros o reduzem —
// a lista (include_list/limit) é paginada e não muda o custo, por isso não entra aqui.
function timeoutHint(cfg) {
  const filters = (cfg.filterKeys || ['responsible_ids']).map((key) => `\`${key}\``).join(', ');
  return '*Repetir o mesmo pedido não ajuda. Diminua o recorte: use um período mais curto ' +
    `(ex.: 30 dias) ou filtre por ${filters}.*`;
}

// 503 do cálculo do relatório (ReportUnavailable da API v2). Outro error_code no corpo
// (ex.: 503 de outra origem) não recebe a dica de "falha temporária, não é zero".
const REPORT_UNAVAILABLE_ERROR_CODE = 50302;

function isReportUnavailable(response) {
  if (response.status !== 503) return false;
  const code = extractApiErrorCode(response);
  return code === undefined || code === REPORT_UNAVAILABLE_ERROR_CODE;
}

function errorHint(response, hint, cfg) {
  if (response.status === 'TIMEOUT') return timeoutHint(cfg);
  if (cfg.unavailableHint && isReportUnavailable(response)) return cfg.unavailableHint;
  return hint;
}

// Erro de uma das 2 chamadas do relatório (período principal ou de comparação).
// Mantém `**Código:**` e `**Mensagem:**`: o Assistente IA detecta erro de servidor por `Código: 5xx`.
function periodErrorResponse(response, periodLabel, labelLower, hint, cfg) {
  const isTimeout = response.status === 'TIMEOUT';
  const title = isTimeout
    ? `**❌ O relatório de avaliações de ${labelLower} demorou demais (${periodLabel})**`
    : `**❌ Erro ao buscar relatório de avaliações de ${labelLower} (${periodLabel})**`;
  return errorResponse(
    `${title}\n\n` +
    `**Código:** ${response.status}\n` +
    `**Mensagem:** ${response.error}\n\n` +
    `${errorHint(response, hint, cfg)}`
  );
}

function metricRow(metric, curr, prev) {
  const currDisplay = curr ?? '—';
  const prevDisplay = prev ?? '—';

  if (curr != null && prev != null) {
    const { delta, deltaPercent } = calcDelta(curr, prev);
    const deltaStr = formatDeltaStr(delta, deltaPercent);
    return `| ${metric.label} | **${currDisplay}** | ${prevDisplay} | ${deltaStr} |\n`;
  }
  return `| ${metric.label} | ${currDisplay} | ${prevDisplay} | — |\n`;
}

/**
 * Executa um relatório de avaliação com comparação de período.
 *
 * @param {object} args - argumentos MCP (start_date, end_date, compare_*, include_list, offset, limit, *_ids)
 * @param {object} ctx - { api, verbosity, logger }
 * @param {object} cfg - configuração por entidade:
 *   @param {string} cfg.entityLabel - rótulo capitalizado plural ('Chats' | 'Tickets')
 *   @param {string} cfg.entitySingular - singular minúsculo ('chat' | 'ticket')
 *   @param {(api:object, filters:object)=>Promise} cfg.apiMethod - chamada à API
 *   @param {string[]} cfg.filterKeys - chaves *_ids repassadas à API (FEEDBACK_FILTER_KEYS da entidade)
 *   @param {{keys:string[],hint:string}} [cfg.unsupportedFilters] - filtros que a entidade não suporta:
 *     se vierem preenchidos (ex.: cliente com schema antigo em cache), erro local sem chamar a API
 *   @param {string} cfg.listParamKey - flag de lista enviada à API ('chats_list' | 'tickets_list')
 *   @param {string} cfg.listDataKey - chave da lista no payload ('chats_list' | 'tickets_list')
 *   @param {string} cfg.evaluatedKey - métrica de avaliados ('chats_evaluated' | 'tickets_evaluated')
 *   @param {string} [cfg.finishedKey] - métrica de "finalizados" do summary (ex: 'chats_finished' | 'tickets_finished'),
 *     exibida na 2ª linha do modo `compact` quando presente. Opcional — sem ela, a linha de métricas
 *     do `compact` simplesmente omite o dado de finalizados.
 *   @param {(start:string, end:string)=>string} [cfg.periodCriterion] - linha "Recorte: ..." exibida nos 2 modos
 *   @param {string} [cfg.unavailableHint] - dica do erro 503 (relatório temporariamente indisponível; vale para os 2 períodos)
 *   @param {Object<string,{title:string,column:string,nullLabel:string,key:function,showId?:boolean}>} [cfg.groupBy] - dimensões
 *     aceitas em `group_by` (ver `_shared/feedbackGroupBy.js`): com group_by, a chamada principal lê a lista e o MCP agrupa
 *   @param {Array<{key:string,label:string}>} cfg.metrics - métricas do summary para a tabela (modo `rich`)
 *   @param {(list:Array, o:{effectiveLimit:number,effectiveOffset:number,evaluatedTotal:number,maxChars:number,title?:string,truncatedTitle?:function})=>string} cfg.renderList - render da tabela de itens (modo `rich`).
 *     `title` (com a contagem) abre o cabecalho do render; `truncatedTitle(shown)` o substitui quando o teto corta (ver `withTitle`).
 *   @param {(list:Array, o:object)=>string} [cfg.renderListCompact] - render da lista em 1 linha por item (modo `compact`; mesmo contrato de `title`/`truncatedTitle`).
 *     Opcional: se `include_list` for pedido em `compact` e o caller não fornecer esta função, a lista
 *     degrada para o render `rich` (`cfg.renderList`) em vez de lançar `TypeError` — ver bloco abaixo.
 * @returns {object} resposta MCP (textResponse | errorResponse)
 */
async function runFeedbackReport(args, ctx, cfg) {
  const { api, verbosity, verbosityExplicit, logger } = ctx || {};
  const startedAt = clock.now();
  const label = cfg.entityLabel;
  const labelLower = label.toLowerCase();

  try {
    const {
      start_date,
      end_date,
      compare_start_date,
      compare_end_date,
      include_list = false,
      offset = 1,
      limit = 20
    } = args;

    // --- Recusar filtros não suportados pela entidade (sem chamar a API) ---
    const unsupported = (cfg.unsupportedFilters?.keys || [])
      .filter(key => args[key] != null && args[key] !== '');
    if (unsupported.length > 0) {
      return errorResponse(
        `**❌ Filtro não suportado: ${unsupported.join(', ')}**\n\n` +
        `${unsupported.join('/')} não ${unsupported.length > 1 ? 'são suportados' : 'é suportado'} pelo relatório de avaliações de ${labelLower}.\n\n` +
        `*${cfg.unsupportedFilters.hint}*`
      );
    }

    // --- group_by fora do enum: erro local, sem chamar a API ---
    const groupByError = validateGroupBy(args, cfg);
    if (groupByError) return groupByError;
    const groupBy = hasGroupBy(args) ? args.group_by : null;

    // --- Validar período principal ---
    const mainValidation = validateReportPeriod(start_date, end_date);
    if (!mainValidation.valid) {
      return errorResponse(
        `**❌ Período principal inválido**\n\n${mainValidation.message}\n\n` +
        `*Forneça datas no formato YYYY-MM-DD com end_date posterior a start_date.*`
      );
    }

    if (isFutureStart(start_date)) {
      return errorResponse(
        `**❌ Período principal no futuro**\n\n` +
        `start_date (${start_date}) é depois de hoje: ainda não há ${labelLower} finalizados nesse período.\n\n` +
        `*Use um período que comece hoje ou antes.*`
      );
    }

    // --- Resolver período de comparação ---
    let compareStart, compareEnd;

    const hasCompareStart = compare_start_date != null && compare_start_date !== '';
    const hasCompareEnd = compare_end_date != null && compare_end_date !== '';

    if (hasCompareStart !== hasCompareEnd) {
      return errorResponse(
        `**❌ Par de datas de comparação incompleto**\n\n` +
        `compare_start_date e compare_end_date devem ser informados juntos.\n\n` +
        `*Forneça ambos ou nenhum (o período de comparação padrão é calculado automaticamente).*`
      );
    }

    if (hasCompareStart && hasCompareEnd) {
      const compareValidation = validateReportPeriod(compare_start_date, compare_end_date);
      if (!compareValidation.valid) {
        return errorResponse(
          `**❌ Período de comparação inválido**\n\n${compareValidation.message}\n\n` +
          `*Forneça datas no formato YYYY-MM-DD com compare_end_date posterior a compare_start_date.*`
        );
      }
      compareStart = compare_start_date;
      compareEnd = compare_end_date;
    } else {
      // Padrão: período adjacente anterior de mesma duração
      const prev = previousPeriod(start_date, end_date);
      compareStart = prev.start.substring(0, 10);
      compareEnd = prev.end.substring(0, 10);
    }

    // Filtros base (comuns às 2 chamadas): só as chaves *_ids da entidade
    // (cfg.filterKeys), com dedup + cap de 15. Chave de outra entidade (ex.:
    // department_ids em tickets) não é repassada — a API a rejeita com 400 (H4).
    const baseFilters = {};
    for (const key of cfg.filterKeys || ['responsible_ids']) {
      const ids = capIds(args[key]);
      if (ids) baseFilters[key] = ids;
    }

    // --- Chamadas: período principal + período de comparação ---
    // Com group_by, a principal lê a lista (página 1, 200 itens) e include_list/offset/limit são ignorados.
    const mainFilters = groupBy ? { ...baseFilters, start_date, end_date, ...groupMainFilters(cfg) } : {
      ...baseFilters,
      start_date,
      end_date,
      ...(include_list ? {
        [cfg.listParamKey]: true,
        offset: Math.max(1, Number.parseInt(offset, 10) || 1),
        limit: Math.min(Math.max(1, Number.parseInt(limit, 10) || 20), 200)
      } : {})
    };
    const compareFilters = {
      ...baseFilters,
      start_date: compareStart,
      end_date: compareEnd
    };

    // As 2 chamadas são independentes (o período de comparação já foi calculado
    // localmente) e saem juntas: cada relatório tem 1 tentativa de até 50s, e em
    // série o pior caso (100s) passaria dos 65s da Lambda. Precedência de erro
    // preservada: o principal primeiro, depois o de comparação. Se a principal
    // falhar, a comparação é CANCELADA (AbortSignal) e aguardada até assentar antes
    // de devolver o erro: nada fica pendente para a próxima invocação da Lambda (log
    // no contexto de outro request) nem segue pesando no api_rails. Exceção da
    // comparação vira erro da comparação com mensagem genérica (o detail vai só ao log).
    const compareController = new AbortController();
    const comparePromise = Promise.resolve()
      .then(() => cfg.apiMethod(api, compareFilters, { signal: compareController.signal }))
      .catch((err) => {
        logger?.error?.(`get_${labelLower}_feedback_report: falha no período de comparação`, { message: err?.message });
        return { error: 'Falha inesperada ao consultar a API.', status: 'INTERNAL_ERROR' };
      });
    const abortCompare = async () => {
      compareController.abort();
      await comparePromise;
    };

    let mainResponse;
    try {
      mainResponse = await cfg.apiMethod(api, mainFilters);
    } catch (err) {
      await abortCompare();
      throw err;
    }

    if (mainResponse.error) {
      await abortCompare();
      return periodErrorResponse(mainResponse, 'período principal', labelLower, mainErrorHint(mainResponse, baseFilters), cfg);
    }

    const mainData = mainResponse.data || {};
    const mainSummary = mainData.summary || mainData || {};
    const evaluated = mainSummary[cfg.evaluatedKey] ?? 0;

    // group_by: páginas 2..N da lista (teto, prazo, concorrência) saem JÁ, em paralelo com a
    // comparação: esperar a comparação (até 50 s) antes consumiria o prazo de 40 s das páginas.
    const groupPromise = groupBy
      ? readGroupPages({ api, cfg, filters: mainFilters, firstList: mainData[cfg.listDataKey] || [], total: evaluated, startedAt, logger })
      : null;

    const compareResponse = await comparePromise;
    if (compareResponse.error) {
      // Páginas em voo assentam antes de devolver (nada pendente para a próxima invocação da Lambda).
      if (groupPromise) await groupPromise.catch(() => {});
      const compareHint = compareResponse.status === 403
        ? '*Este relatório requer permissão de administrador/relatórios.*'
        : '*Verifique os filtros e o intervalo de datas do período de comparação.*';
      return periodErrorResponse(compareResponse, 'período de comparação', labelLower, compareHint, cfg);
    }

    const compareData = compareResponse.data || {};
    const compareSummary = compareData.summary || compareData || {};

    // --- Métricas / deltas ---
    const prevEvaluated = compareSummary[cfg.evaluatedKey] ?? 0;

    // H27: sem nenhuma avaliação no período, a API devolve rating_average/
    // answers_percentage como "0.0" por default do blueprint — uma média 0
    // falsa (não houve avaliação, não houve nota zero). Oculta as 2 métricas
    // nesse período (média e Δ viram "—"); as demais (evaluated/finished/
    // clients_evaluated) continuam exibindo o valor real, inclusive 0.
    const mainSummaryView = hideZeroEvaluatedMetrics(mainSummary, evaluated);
    const compareSummaryView = hideZeroEvaluatedMetrics(compareSummary, prevEvaluated);

    // group_by: erro de API numa página derruba o relatório; a mensagem diz qual página falhou.
    let group = null;
    if (groupPromise) {
      const read = await groupPromise;
      if (read.error) return periodErrorResponse(read.error, `página ${read.page} da lista do período principal`, labelLower, mainErrorHint(read.error, baseFilters), cfg);
      group = { read, dim: groupBy };
    }
    const showList = include_list && !groupBy;

    // F4: sem verbosidade explicita, a lista (include_list) com > 50 itens sai em compact (com aviso).
    const listLength = showList ? (mainData[cfg.listDataKey] || []).length : undefined;
    const { verbosity: v, notice: autoCompactNotice } = listVerbosity({ verbosity, verbosityExplicit }, listLength);

    const report = {
      args: { start_date, end_date, include_list: showList, offset, limit },
      compareStart, compareEnd, mainData, group,
      mainSummary: mainSummaryView, compareSummary: compareSummaryView,
      evaluated, prevEvaluated, autoCompactNotice,
      notes: reportNotes(cfg, { start_date, end_date })
    };
    return textResponse(v === 'compact' ? renderCompactReport(report, cfg) : renderRichReport(report, cfg));

  } catch (err) {
    if (logger && typeof logger.error === 'function') {
      logger.error(`get_${labelLower}_feedback_report falhou`, { message: err && err.message });
    }
    return errorResponse(
      `**❌ Erro ao buscar relatório de avaliações de ${labelLower}**\n\n` +
      `Ocorreu uma falha inesperada ao consultar a API (timeout, rede ou resposta malformada).\n\n` +
      `*Tente novamente; se persistir, entre em contato com o suporte TiFlux.*`
    );
  }
}

/**
 * `truncatedHead` dos renders de lista dos feedback reports: titulo de corte
 * (`truncatedTitle(shown)`) + cabecalho da tabela. Sem `truncatedTitle`, nao ha
 * cabecalho de corte (o render usa o `head` normal).
 */
/**
 * Paragrafo comum as descriptions dos 2 relatorios de avaliacao (spec 2026-12-16,
 * substitui o `perResponsibleHint` da A6 de 2026-12-03): agrupar com group_by, e
 * avaliacao nao e atendimento.
 * @param {'chats'|'tickets'} entity
 * @returns {string}
 */
function groupByHint(entity) {
  const dims = entity === 'tickets' ? 'Por pessoa, cliente ou mesa' : 'Por pessoa, cliente ou canal';
  const attended = entity === 'tickets'
    ? 'para quantos tickets cada pessoa atendeu, use list_tickets com group_by="responsible".'
    : 'para QUANTOS chats cada pessoa atendeu, use get_chats_attended_by_attendant.';
  return `**${dims}:** use group_by. Ex.: 'CSAT de ${entity} por atendente no mês' → group_by="responsible". Uma chamada só: o MCP lê todas as avaliações (até 1.000) e devolve uma linha por grupo com avaliações, média e notas 1-2. Não use include_list para agrupar. responsible_ids com vários IDs soma todos num resumo só: não serve para média por pessoa. Avaliação não é atendimento: ${attended}`;
}

function withTitle(truncatedTitle, tableHead) {
  return typeof truncatedTitle === 'function' ? (shown) => truncatedTitle(shown) + tableHead : undefined;
}

/**
 * `cfg.renderListCompact` padrao dos feedback reports: tabela pipe-separada
 * (`tableHead` + uma linha por item via `rowFn`) dentro do orcamento de saida.
 * Identico em chats e tickets — so mudam cabecalho e linha.
 *
 * @param {string} tableHead - cabecalho da tabela (terminado em '\n')
 * @param {(item: object) => string} rowFn - linha compacta de um item
 * @returns {(list: object[], o?: object) => string}
 */
function compactListRenderer(tableHead, rowFn) {
  return (list, { effectiveLimit, effectiveOffset, moreLine = '', maxChars, title = '', truncatedTitle } = {}) => renderWithinBudget({
    head: title + tableHead, truncatedHead: withTitle(truncatedTitle, tableHead),
    parts: list.map(rowFn),
    pagination: moreLine,
    maxChars, offset: effectiveOffset, limit: effectiveLimit, verbosity: 'compact'
  });
}

module.exports = {
  runFeedbackReport, withTitle, compactListRenderer, groupByHint,
  validateReportPeriod, isFutureStart, periodErrorResponse, mainErrorHint
};
