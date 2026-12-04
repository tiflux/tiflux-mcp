/**
 * Slice: list_appointments_report — relatório agregado de apontamentos por N2 e mesa.
 *
 * Endpoint: GET /appointments (via api.listAppointmentsGlobal).
 * Pagina até X-Total-Items, concatena todos os apontamentos e agrega:
 *   - por N2 (user): contagem + soma de horas
 *   - sub-quebra por mesa quando desk_ids/desk_names informados
 *   - totalizadores por N2 e geral
 *
 * Soma de horas: parse HH:MM → minutos → soma → formatar de volta.
 * periodMath.js NÃO é usado aqui (faz aritmética de períodos em ms, não HH:MM).
 *
 * Permissão: mesma de list_appointments_global (403 40301/40304 mapeados).
 * Resolução: user_names via userResolver; desk_names via deskResolver.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { currencyBRL, footer, money, row } = require('../_shared/format');
const { durationMinutes, formatMinutes } = require('./appointmentMath');
const {
  CONTRACT_FILTER_NOTICE,
  contractFilterLabel,
  appointmentFilterSchemaProperties,
  validateRequiredPeriod,
  validatePeriodDates,
  resolveAppointmentFilterIds,
  appointmentsApiErrorResponse
} = require('./appointmentFilters');

const schema = {
  name: 'list_appointments_report',
  description: 'Relatório agregado de apontamentos por técnico N2 e mesa para um período. Agrupa por técnico (user) com contagem de apontamentos e soma de horas; sub-quebra opcional por mesa quando desk_ids/desk_names informados. Com include_valorization=true, inclui soma de valor por técnico e mesa, com montante de valor manual apartado nos totalizadores quando houver apontamentos com manual_value=true — essencial para auditorias de faturamento. Filtros por cliente (client_ids/client_names), contrato (contract_ids) e grupo de contrato (contract_group_ids, expandido para os contratos-membro; combinado com contract_ids traz a união) disponíveis — apontamentos sem contrato ficam fora quando um dos filtros de contrato está ativo. Ideal para relatórios de apoio N2. Período longo sem filtro de técnico pode passar do tempo de resposta: o relatório volta PARCIAL, com aviso (apontamentos lidos de N, datas lidas e totais só do lido); nesse caso reduza o intervalo (ex.: mês a mês) ou filtre técnicos e some. Requer permissão de acesso ao endpoint de apontamentos.',
  inputSchema: {
    type: 'object',
    properties: appointmentFilterSchemaProperties({
      user_ids: 'IDs dos técnicos N2 separados por vírgula (máximo 15). Use user_names para resolução por nome.',
      user_names: 'Nomes dos técnicos N2 separados por vírgula para resolução automática (alternativa a user_ids). Ambiguidade → lista para desambiguação.',
      desk_ids: 'IDs das mesas separados por vírgula (máximo 15) para sub-quebra por mesa no relatório. Use desk_names para resolução por nome.',
      desk_names: 'Nomes das mesas separados por vírgula para resolução automática (alternativa a desk_ids).',
      include_valorization: 'Incluir soma do valor de valorização por técnico (e por mesa). Padrão: false.'
    }),
    required: ['start_date', 'end_date']
  }
};

/**
 * Agrega lista de apontamentos por usuário e, opcionalmente, por mesa.
 *
 * Retorna mapa: userId → { userName, count, minutes, value, manualValue, desks: Map deskId→{deskName,count,minutes,value,manualValue} }
 * @param {Array} appointments
 * @param {boolean} includeValorization
 * @returns {Map<number, object>}
 */
function aggregateByUser(appointments, includeValorization) {
  const userMap = new Map();

  for (const appt of appointments) {
    const userId = appt.user?.id ?? 'unknown';
    const userName = appt.user?.name || 'Técnico desconhecido';
    const deskId = appt.desk?.id ?? 'unknown';
    const deskName = appt.desk?.name || 'Mesa desconhecida';
    const dur = durationMinutes(appt.init_time, appt.end_time);
    const val = includeValorization
      ? Number.parseFloat(appt.valorization?.value) || 0
      : 0;
    const isManual = includeValorization && appt.valorization?.manual_value === true;
    const manualVal = isManual ? Number.parseFloat(appt.valorization?.value) || 0 : 0;

    if (!userMap.has(userId)) {
      userMap.set(userId, { userName, count: 0, minutes: 0, value: 0, manualValue: 0, desks: new Map() });
    }
    const userEntry = userMap.get(userId);
    userEntry.count += 1;
    userEntry.minutes += dur;
    userEntry.value += val;
    userEntry.manualValue += manualVal;

    if (!userEntry.desks.has(deskId)) {
      userEntry.desks.set(deskId, { deskName, count: 0, minutes: 0, value: 0, manualValue: 0 });
    }
    const deskEntry = userEntry.desks.get(deskId);
    deskEntry.count += 1;
    deskEntry.minutes += dur;
    deskEntry.value += val;
    deskEntry.manualValue += manualVal;
  }

  return userMap;
}

/**
 * Sufixo com o montante de valor manual apartado. Vazio quando não há valor manual.
 * @param {number} manualValue
 * @param {string} label - texto após o valor (ex: ' manual', ' em valor manual')
 * @returns {string}
 */
function manualValueSuffix(manualValue, label) {
  if (manualValue > 0) return ` (${currencyBRL(manualValue)}${label})`;
  return '';
}

/**
 * Renderiza o bloco de um técnico (linha de totais + sub-quebra por mesa).
 * @param {object} entry - entrada do userMap
 * @param {{includeValorization: boolean, showDeskBreakdown: boolean}} opts
 * @returns {string}
 */
function renderUserSection(entry, { includeValorization, showDeskBreakdown }) {
  let text = `### 👤 ${entry.userName}\n`;
  text += `**Apontamentos:** ${entry.count} · **Horas:** ${formatMinutes(entry.minutes)}`;
  if (includeValorization) {
    text += ` · **Valor:** ${currencyBRL(entry.value)}${manualValueSuffix(entry.manualValue, ' manual')}`;
  }
  text += '\n';

  if (showDeskBreakdown && entry.desks.size > 0) {
    const sortedDesks = [...entry.desks.entries()].sort((a, b) => b[1].count - a[1].count);
    for (const [, deskEntry] of sortedDesks) {
      text += `  - 🗂️ **${deskEntry.deskName}:** ${deskEntry.count} apontamento(s) · ${formatMinutes(deskEntry.minutes)}h`;
      if (includeValorization) {
        text += ` · ${currencyBRL(deskEntry.value)}${manualValueSuffix(deskEntry.manualValue, ' manual')}`;
      }
      text += '\n';
    }
  }

  return text + '\n';
}

function compactReportHead({ start_date, end_date, includeValorization, totalCount, totalMinutes, totalValue, totalManualValue }) {
  let head = `Apontamentos por técnico ${start_date}..${end_date} · ${totalCount} apt · ${totalMinutes} min`;
  if (includeValorization) {
    head += ` · BRL ${money(totalValue, 'compact')}`;
    if (totalManualValue > 0) head += ` (manual ${money(totalManualValue, 'compact')})`;
  }
  return head;
}

// Quebra por mesa no compact: 1 linha por (tecnico, mesa), mesas ordenadas por contagem desc.
function compactDeskRows(sorted, includeValorization) {
  const deskCols = includeValorization
    ? ['tecnico', 'mesa', 'apt', 'min', 'valor']
    : ['tecnico', 'mesa', 'apt', 'min'];
  let text = `${deskCols.join('|')}\n`;
  for (const [, entry] of sorted) {
    const sortedDesks = [...entry.desks.entries()].sort((a, b) => b[1].count - a[1].count);
    for (const [, deskEntry] of sortedDesks) {
      const cells = [entry.userName, deskEntry.deskName, deskEntry.count, deskEntry.minutes];
      if (includeValorization) cells.push(money(deskEntry.value, 'compact'));
      text += `${row(cells)}\n`;
    }
  }
  return text;
}

function formatReportCompact(userMap, opts = {}) {
  const { includeValorization, showDeskBreakdown } = opts;
  const head = compactReportHead(opts);

  if (userMap.size === 0) {
    return `${head}\nNenhum apontamento para os filtros informados.\n`;
  }

  const sorted = [...userMap.entries()].sort((a, b) => b[1].count - a[1].count);
  const userCols = includeValorization ? ['tecnico', 'apt', 'min', 'valor'] : ['tecnico', 'apt', 'min'];

  let text = `${head}\n${userCols.join('|')}\n`;
  for (const [, entry] of sorted) {
    const cells = [entry.userName, entry.count, entry.minutes];
    if (includeValorization) cells.push(money(entry.value, 'compact'));
    text += `${row(cells)}\n`;
  }

  if (showDeskBreakdown) text += compactDeskRows(sorted, includeValorization);

  return text;
}

function formatReport(userMap, opts = {}) {
  const { start_date, end_date, includeValorization, showDeskBreakdown, totalCount, totalMinutes, totalValue, totalManualValue, verbosity } = opts;

  if (verbosity === 'compact') return formatReportCompact(userMap, opts);

  let text = `## Relatório de Apontamentos por Técnico\n\n`;
  text += `**Período:** ${start_date} a ${end_date}\n`;
  text += `**Total de apontamentos:** ${totalCount}\n`;
  text += `**Total de horas:** ${formatMinutes(totalMinutes)}\n`;
  if (includeValorization) {
    text += `**Valor total:** ${currencyBRL(totalValue)}${manualValueSuffix(totalManualValue, ' em valor manual')}\n`;
  }
  text += '\n---\n\n';

  if (userMap.size === 0) {
    text += '_Nenhum apontamento encontrado para os filtros informados._\n';
    return text;
  }

  // Ordenar por contagem desc
  const sorted = [...userMap.entries()].sort((a, b) => b[1].count - a[1].count);

  for (const [, entry] of sorted) {
    text += renderUserSection(entry, { includeValorization, showDeskBreakdown });
  }

  return text;
}

const PAGE_LIMIT = 200;
// Orcamento de tempo da paginacao (A9 da spec 2026-12-03): a Lambda tem Timeout de
// 30s e cada pagina pode levar ate 15s. Passado este tempo, nao pede a proxima
// pagina: devolve o parcial com aviso em vez de estourar a Lambda (erro generico).
const PAGINATION_TIME_BUDGET_MS = 20000;
// Prazo duro do execute inteiro (Lambda 30s menos ~5s para formatar e responder),
// contado do INICIO do execute: resolvers de nome e paginas entram no mesmo relogio.
// Cada tentativa de pagina vai com timeout = min(15s, prazo restante) e sem retry no
// HttpClient; o slice retenta 429/5xx so se o backoff + um timeout minimo ainda
// couberem no prazo (o timeout e recalculado pelo que resta a cada tentativa).
// Timeout/erro de rede NAO retentam (consumiriam o prazo): em pagina > 1 viram parcial.
const PAGE_HARD_DEADLINE_MS = 25000;
const PAGE_MAX_TIMEOUT_MS = 15000;
const PAGE_MIN_TIMEOUT_MS = 2000;
const PAGE_MAX_RETRIES = 2;
const PAGE_RETRY_BASE_DELAY_MS = 1000;

// Ponto de injecao do backoff (testes trocam por um sleep instantaneo).
const timing = { sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) };

/** Opcoes HTTP da tentativa: timeout limitado ao prazo restante, sem retry no HttpClient. */
function pageRequestOptions(remainingMs) {
  return { timeout: Math.min(PAGE_MAX_TIMEOUT_MS, remainingMs), maxRetries: 0 };
}

/** 429 e 5xx (respostas da API) retentam; TIMEOUT/CONNECTION_ERROR (status string) nao. */
function isRetryableStatus(status) {
  return status === 429 || (typeof status === 'number' && status >= 500);
}

/** Prazo esgotado antes de pedir: mesmo shape/prefixo do timeout do HttpClient (o Assistente IA casa). */
function deadlineResponse() {
  return { error: `Timeout na requisição (${Math.round(PAGE_HARD_DEADLINE_MS / 1000)}s)`, status: 'TIMEOUT' };
}

/**
 * Pede 1 pagina dentro do prazo duro. A 1a tentativa usa o `elapsed` ja lido pelo
 * laco de paginas; cada retry le o relogio de novo e so acontece se
 * elapsed + backoff + PAGE_MIN_TIMEOUT_MS couber no prazo.
 */
async function fetchPage(api, params, startedAt, elapsedAtStart) {
  let response = null;
  for (let attempt = 0; attempt <= PAGE_MAX_RETRIES; attempt += 1) {
    const backoff = attempt === 0 ? 0 : PAGE_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1);
    const elapsed = attempt === 0 ? elapsedAtStart : Date.now() - startedAt;
    const remaining = PAGE_HARD_DEADLINE_MS - elapsed - backoff;
    if (remaining < PAGE_MIN_TIMEOUT_MS) return response ?? deadlineResponse();
    if (backoff > 0) await timing.sleep(backoff);
    response = await api.listAppointmentsGlobal(params, pageRequestOptions(remaining));
    if (!response.error || !isRetryableStatus(response.status)) return response;
  }
  return response;
}

const PARTIAL_HINT = 'reduza o intervalo ou filtre técnicos (user_ids/user_names)';
const PARTIAL_STATUSES = new Set(['TIMEOUT', 'CONNECTION_ERROR']);

// Timeout/erro de rede numa pagina > 1 vira parcial; qualquer outro erro (ou na 1a) e erro.
function pageFailure(response, page, appointments, totalItems) {
  if (page > 1 && PARTIAL_STATUSES.has(response.status)) {
    const reason = response.status === 'TIMEOUT' ? 'timeout' : 'connection';
    return { appointments, partial: { reason, totalItems } };
  }
  return { error: true, response };
}

function isLastPage(pageData, readCount, totalItems) {
  return pageData.length < PAGE_LIMIT || (totalItems !== null && readCount >= totalItems);
}

/**
 * Pagina GET /appointments até X-Total-Items e concatena todos os apontamentos,
 * dentro do orçamento de tempo contado de `startedAt` (inicio do execute). A 1a
 * pagina sempre e pedida (se ainda couber no prazo duro); as seguintes so se o
 * tempo decorrido estiver abaixo de PAGINATION_TIME_BUDGET_MS.
 * Timeout/erro de rede numa pagina > 1 vira parcial (o que ja foi lido e devolvido).
 * @param {object} api - TiFluxAPI
 * @param {object} filters - filtros já resolvidos (start_date, end_date, user_ids, desk_ids, include_valorization)
 * @param {number} startedAt - Date.now() do inicio do execute
 * @returns {Promise<{error?: boolean, response?: object, appointments?: Array, partial?: {reason: string, totalItems: (number|null)}}>}
 */
async function fetchAllAppointments(api, filters, startedAt) {
  const allAppointments = [];
  let totalItems = null;
  let page = 1;

  while (true) { // eslint-disable-line no-constant-condition
    // 1 leitura do relogio por pagina: serve ao orcamento e ao timeout da 1a tentativa.
    const elapsed = Date.now() - startedAt;
    if (page > 1 && elapsed >= PAGINATION_TIME_BUDGET_MS) {
      return { appointments: allAppointments, partial: { reason: 'time', totalItems } };
    }

    const response = await fetchPage(api, { ...filters, offset: page, limit: PAGE_LIMIT }, startedAt, elapsed);
    if (response.error) return pageFailure(response, page, allAppointments, totalItems);

    const pageData = response.data || [];
    allAppointments.push(...pageData);
    if (totalItems === null && response.total != null) totalItems = response.total;

    if (isLastPage(pageData, allAppointments.length, totalItems)) return { appointments: allAppointments };
    page += 1;
  }
}

/** Menor e maior `date` (YYYY-MM-DD) entre os apontamentos lidos; null sem datas. */
function datesRead(appointments) {
  const dates = appointments.map(a => a.date).filter(d => typeof d === 'string' && d).sort((a, b) => a.localeCompare(b));
  return dates.length > 0 ? { from: dates[0], to: dates[dates.length - 1] } : null;
}

const PARTIAL_REASONS = {
  timeout: 'uma página demorou demais (timeout)',
  connection: 'a conexão com a API caiu no meio da leitura',
  time: 'a leitura atingiu o tempo máximo de resposta'
};

/**
 * Aviso de relatorio parcial (orcamento de tempo ou timeout de pagina): periodo
 * coberto pelos itens lidos, itens lidos de N e a acao para obter o completo.
 */
function partialNotice(partial, appointments, { verbosity, includeValorization }) {
  const read = appointments.length;
  const of = partial.totalItems === null ? '' : ` de ${partial.totalItems}`;
  const range = datesRead(appointments);
  const why = PARTIAL_REASONS[partial.reason] || PARTIAL_REASONS.time;
  const totalsScope = includeValorization ? 'Os totais (horas e valores)' : 'Os totais';
  if (verbosity === 'compact') {
    const rangeStr = range ? ` (datas ${range.from}..${range.to})` : '';
    return `[parcial: ${read}${of} apt lidos${rangeStr} — totais só do lido; ${PARTIAL_HINT}]\n`;
  }
  const rangeStr = range ? ` Datas lidas: ${range.from} a ${range.to}.` : '';
  return `> ⚠️ **Relatório parcial:** ${why}. Lidos ${read}${of} apontamentos.${rangeStr} ` +
    `${totalsScope} abaixo são só dos apontamentos lidos, não do período inteiro. ` +
    `Para o relatório completo, ${PARTIAL_HINT}.\n\n`;
}

/** Erro da paginacao: timeout na 1a pagina vira mensagem acionavel; o resto, erro da API. */
function pagedErrorResponse(response) {
  if (response.status === 'TIMEOUT') return firstPageTimeoutResponse(response);
  return appointmentsApiErrorResponse(response, '**❌ Erro ao buscar apontamentos para o relatório**');
}

/** Timeout na 1a pagina: mensagem acionavel (nada foi lido). */
function firstPageTimeoutResponse(response) {
  return errorResponse(
    '**❌ Relatório de apontamentos demorou demais**\n\n' +
    `**Código:** ${response.status}\n` +
    `**Mensagem:** ${response.error}\n\n` +
    `*O período pedido tem apontamentos demais para uma resposta: ${PARTIAL_HINT}, ou divida o período em partes menores.*`
  );
}

/**
 * Soma os totalizadores gerais a partir do mapa agregado por técnico.
 * @param {Map<number, object>} userMap
 * @returns {{totalCount: number, totalMinutes: number, totalValue: number, totalManualValue: number}}
 */
function sumTotals(userMap) {
  const totals = { totalCount: 0, totalMinutes: 0, totalValue: 0, totalManualValue: 0 };
  for (const entry of userMap.values()) {
    totals.totalCount += entry.count;
    totals.totalMinutes += entry.minutes;
    totals.totalValue += entry.value;
    totals.totalManualValue += entry.manualValue;
  }
  return totals;
}

async function execute(args, { api, verbosity }) {
  // Prazo duro conta do inicio: resolvers de nome (GETs) entram no mesmo orcamento das paginas.
  const startedAt = Date.now();
  const v = verbosity || 'rich';
  const {
    start_date,
    end_date,
    user_ids,
    user_names,
    desk_ids,
    desk_names,
    client_ids,
    client_names,
    contract_ids,
    contract_group_ids,
    include_valorization
  } = args;

  const periodError = validateRequiredPeriod({ start_date, end_date });
  if (periodError) return periodError;
  validatePeriodDates({ start_date, end_date });

  const hasDeskFilter = !!(desk_ids || desk_names);

  const resolvedIds = await resolveAppointmentFilterIds(api, { user_ids, user_names, desk_ids, desk_names, client_ids, client_names, contract_ids, contract_group_ids });
  if (resolvedIds.error) return resolvedIds.response;
  const { userIds: finalUserIds, deskIds: finalDeskIds, clientIds: finalClientIds, contractIds: finalContractIds, contractGroupIds: finalContractGroupIds } = resolvedIds;

  const includeValorization = include_valorization === true;

  try {
    const paged = await fetchAllAppointments(api, {
      start_date,
      end_date,
      user_ids: finalUserIds,
      desk_ids: finalDeskIds,
      client_ids: finalClientIds,
      contract_ids: finalContractIds,
      contract_group_ids: finalContractGroupIds,
      include_valorization: includeValorization
    }, startedAt);

    if (paged.error) return pagedErrorResponse(paged.response);

    const allAppointments = paged.appointments;

    // A2/A1: com contract_ids/contract_group_ids ativo a API exclui apontamentos sem contrato — em
    // auditoria de faturamento essa omissao nao pode ser silenciosa (paridade
    // com o rodape de list_appointments_global).
    let contractNotice = '';
    if (finalContractIds || finalContractGroupIds) {
      contractNotice = v === 'compact'
        ? `[aviso: ${contractFilterLabel(finalContractIds, finalContractGroupIds)} ativo — apontamentos sem contrato excluídos]\n`
        : `${CONTRACT_FILTER_NOTICE}\n\n`;
    }

    if (allAppointments.length === 0) {
      if (v === 'compact') {
        const footerStr = footer(v);
        return textResponse(
          `Apontamentos por técnico ${start_date}..${end_date}: 0 apontamentos para os filtros informados.\n` +
          contractNotice +
          (footerStr ? `\n${footerStr}` : '')
        );
      }
      return textResponse(
        `## Relatório de Apontamentos por Técnico\n\n` +
        `**Período:** ${start_date} a ${end_date}\n\n` +
        '_Nenhum apontamento encontrado para os filtros informados._\n\n' +
        contractNotice +
        '*✅ Dados obtidos da API TiFlux em tempo real*'
      );
    }

    const userMap = aggregateByUser(allAppointments, includeValorization);
    const { totalCount, totalMinutes, totalValue, totalManualValue } = sumTotals(userMap);

    const reportText = formatReport(userMap, {
      start_date,
      end_date,
      includeValorization,
      showDeskBreakdown: hasDeskFilter,
      totalCount,
      totalMinutes,
      totalValue,
      totalManualValue,
      verbosity: v
    });

    const partialStr = paged.partial ? partialNotice(paged.partial, allAppointments, { verbosity: v, includeValorization }) : '';
    const footerStr = footer(v);
    return textResponse(partialStr + reportText + contractNotice + (footerStr ? `\n${footerStr}` : ''));
  } catch (error) {
    return toolErrorResponse('Erro ao gerar relatório de apontamentos', error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao gerar relatório de apontamentos', execute), formatReport, durationMinutes, formatMinutes, PAGINATION_TIME_BUDGET_MS, PAGE_HARD_DEADLINE_MS, PAGE_MIN_TIMEOUT_MS, pageRequestOptions, timing };
