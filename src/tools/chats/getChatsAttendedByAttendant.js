/**
 * Slice: get_chats_attended_by_attendant — quantos chats cada atendente atendeu no período.
 *
 * Atendido não é avaliado: a lista do relatório de avaliações só traz chats avaliados, e
 * nenhuma listagem de chats arquivados filtra por atendente. O número de atendidos sai do
 * resumo do relatório de avaliações (`chats_finished`) filtrado por UM responsável. Esta tool
 * faz uma chamada de resumo por pessoa (sem lista), com concorrência 3 e prazo de 40 s
 * (mesmo prazo e mesmo timeout por chamada do group_by dos relatórios de avaliação).
 *
 * Recorte da API: chats finalizados (não cancelados) no período em que a pessoa foi o ÚLTIMO
 * atendente; chat transferido conta só para quem finalizou.
 *
 * Nome do atendente: o resumo não traz nome. Decisão da spec 2026-12-16: sai `#id`, sem
 * chamada extra de nome (o modelo já resolveu os IDs com search_technical_user e tem os nomes;
 * uma chamada de nome por pessoa gastaria o mesmo prazo de 40 s e criaria outro ponto de falha).
 *
 * Nome com prefixo get_: o orquestrador do Assistente IA só expõe get_, list_ e search_.
 *
 * Endpoint: GET /reports/feedbacks/chats (1 chamada por atendente, sem chats_list).
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { ValidationError } = require('../_shared/validators');
const { capIds } = require('../_shared/reportMath');
const { mapWithDeadline } = require('../_shared/boundedFanOut');
const { validateReportPeriod, isFutureStart, periodErrorResponse, mainErrorHint } = require('../_shared/feedbackReport');
const { clock, deadlineRequestOptions, decimalBR, percentBR, GROUP_TIME_BUDGET_MS } = require('../_shared/feedbackGroupBy');

const MAX_ATTENDANTS = 15;
const CONCURRENCY = 3;
const PARTIAL_STATUSES = new Set(['TIMEOUT', 'CONNECTION_ERROR']);
const IDS_HINT = 'Pegue os IDs com search_technical_user (por nome) ou list_technical_group_users (por grupo técnico) e passe até 15, separados por vírgula (ex.: "12,15,20").';

const schema = {
  name: 'get_chats_attended_by_attendant',
  description: `Quantos chats cada atendente atendeu no período (finalizados, com a pessoa como último atendente). Use para "quantos chats cada um atendeu", "volume de chats por atendente". Não é avaliação: para nota/CSAT por atendente use get_chats_feedback_report com group_by="responsible".

Informe responsible_ids (até ${MAX_ATTENDANTS}; pegue os IDs com search_technical_user ou list_technical_group_users). Uma chamada por pessoa por dentro: para mais de ${MAX_ATTENDANTS}, divida em chamadas de até ${MAX_ATTENDANTS}. Datas YYYY-MM-DD (ex.: start_date "2026-12-01", end_date "2026-12-15"), dias inteiros no fuso da organização; um dia só (start_date = end_date) é aceito; início no futuro é recusado.

**Recorte:** atendidos = chats finalizados (não cancelados) no período em que a pessoa foi o ÚLTIMO atendente. Chat transferido conta só para quem finalizou. Para usuário que não é administrador e não tem licença WhatsApp, os chats de WhatsApp ficam fora da contagem.

**Saída:** tabela Atendente | Atendidos (finalizados) | Avaliados | Média | Taxa de resposta, do maior para o menor, com a linha de total. O atendente aparece como #id (o relatório não traz o nome): use os nomes que você já tem de search_technical_user. Pessoa que não coube no prazo sai como "não calculado (tempo)": chame de novo só com ela.

Filtros opcionais: department_ids e technical_group_ids (até ${MAX_ATTENDANTS} cada), aplicados a todas as chamadas. Requer permissão de relatórios.`,
  inputSchema: {
    type: 'object',
    properties: {
      start_date: { type: 'string', description: 'Início do período (YYYY-MM-DD, ex: "2026-12-01"). Obrigatório.' },
      end_date: { type: 'string', description: 'Fim do período (YYYY-MM-DD, ex: "2026-12-15"). Obrigatório. Igual a start_date = um dia só.' },
      responsible_ids: {
        type: 'string',
        description: `IDs dos atendentes separados por vírgula (1 a ${MAX_ATTENDANTS}; repetidos são removidos). Obrigatório. Use search_technical_user ou list_technical_group_users para achar os IDs.`
      },
      department_ids: { type: 'string', description: 'IDs dos departamentos separados por vírgula (máximo 15). Opcional; vale para todas as chamadas.' },
      technical_group_ids: { type: 'string', description: 'IDs dos grupos técnicos separados por vírgula (máximo 15). Opcional; vale para todas as chamadas.' }
    },
    required: ['start_date', 'end_date', 'responsible_ids']
  }
};

const RECORTE_LINE = 'Recorte: atendidos = chats finalizados (não cancelados) no período em que a pessoa foi o **último** atendente. Chat transferido conta só para quem finalizou.';

// Dicas de erro do relatório de chats (mesmo tratamento do get_chats_feedback_report).
const ERROR_CFG = {
  filterKeys: ['department_ids', 'technical_group_ids'],
  unavailableHint: '*O TiFlux não conseguiu calcular o relatório de chats agora (falha temporária, não é zero). Tente de novo em alguns minutos ou com um período menor.*'
};

function parseResponsibleIds(value) {
  const raw = Array.isArray(value) ? value.join(',') : value;
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    throw new ValidationError('responsible_ids é obrigatório (os IDs dos atendentes)', { hint: IDS_HINT });
  }
  const parts = String(raw).split(',').map(s => s.trim()).filter(Boolean);
  if (parts.some(id => !/^\d+$/.test(id) || Number(id) <= 0)) {
    throw new ValidationError('responsible_ids deve ser uma lista de IDs inteiros positivos separados por vírgula', { hint: IDS_HINT });
  }
  if (parts.some(id => !Number.isSafeInteger(Number(id)))) {
    throw new ValidationError('responsible_ids tem ID grande demais (não é um ID válido de atendente)', { hint: IDS_HINT });
  }
  const ids = [...new Set(parts.map(id => String(Number(id))))];
  if (ids.length > MAX_ATTENDANTS) {
    throw new ValidationError(`responsible_ids aceita no máximo ${MAX_ATTENDANTS} atendentes por chamada (recebidos: ${ids.length})`, {
      hint: `Divida em chamadas de até ${MAX_ATTENDANTS} atendentes.`
    });
  }
  return ids;
}

function validatePeriodArgs(start_date, end_date) {
  const validation = validateReportPeriod(start_date, end_date);
  if (!validation.valid) {
    throw new ValidationError(`Período inválido: ${validation.message}`, {
      hint: 'Informe start_date e end_date no formato YYYY-MM-DD, com end_date igual ou posterior a start_date.'
    });
  }
  if (isFutureStart(start_date)) {
    throw new ValidationError(`start_date (${start_date}) é depois de hoje: ainda não há chats finalizados nesse período`, {
      hint: 'Use um período que comece hoje ou antes.'
    });
  }
}

function num(value) {
  const n = Number(value);
  return value !== null && value !== undefined && value !== '' && Number.isFinite(n) ? n : null;
}

function attendantRow(id, summary) {
  const finished = num(summary.chats_finished) ?? 0;
  const evaluated = num(summary.chats_evaluated) ?? 0;
  const average = evaluated > 0 && num(summary.rating_average) !== null ? num(summary.rating_average) : null;
  const answers = evaluated > 0 && num(summary.answers_percentage) !== null ? num(summary.answers_percentage) : null;
  return { id, finished, evaluated, average, answers };
}

function rowText(r) {
  const avg = r.average === null ? '—' : decimalBR(r.average, 2);
  const answers = r.answers === null ? '—' : percentBR(r.answers);
  return `| #${r.id} | ${r.finished} | ${r.evaluated} | ${avg} | ${answers} |\n`;
}

function totalRow(rows) {
  const finished = rows.reduce((acc, r) => acc + r.finished, 0);
  const evaluated = rows.reduce((acc, r) => acc + r.evaluated, 0);
  const weighted = rows.filter(r => r.average !== null).reduce((acc, r) => acc + r.average * r.evaluated, 0);
  const avg = evaluated > 0 ? decimalBR(weighted / evaluated, 2) : '—';
  return `| **Total** | ${finished} | ${evaluated} | ${avg} | — |\n`;
}

const MISSING_LABEL = { time: 'não calculado (tempo)', failure: 'não calculado (falha de rede)' };

function formatAttended({ start_date, end_date }, rows, missing) {
  const sorted = [...rows].sort((a, b) => (b.finished - a.finished) || (Number(a.id) - Number(b.id)));
  let text = `**Chats atendidos por atendente** (${start_date} a ${end_date})\n${RECORTE_LINE}\n\n`;
  text += '| Atendente | Atendidos (finalizados) | Avaliados | Média | Taxa de resposta |\n|---|---|---|---|---|\n';
  text += sorted.map(rowText).join('');
  text += missing.map(m => `| #${m.id} | ${MISSING_LABEL[m.reason]} | — | — | — |\n`).join('');
  if (sorted.length > 0) text += totalRow(sorted);
  if (missing.length > 0) {
    const ids = missing.map(m => m.id);
    const tags = ids.map(id => '#' + id).join(', ');
    text += `\n*Não calculado: ${tags} (prazo de ${GROUP_TIME_BUDGET_MS / 1000} s ou falha de rede). ` +
      `O total não inclui essas pessoas. Chame de novo só com elas (responsible_ids="${ids.join(',')}").*\n`;
  }
  text += '\n*Atendente como #id: o relatório não traz o nome; use os nomes de search_technical_user. Avaliados, média e taxa de resposta são das avaliações desses chats (CSAT por atendente: get_chats_feedback_report com group_by="responsible").*';
  return text;
}

/**
 * Classifica o resultado de uma pessoa: resumo, faltante (motivo) ou erro de API.
 * Exceção lançada na chamada (`slot.ok === false`) vira "falha de rede" ao usuário, mas vai ao
 * log: o makeRequest devolve `{error,status}` sem lançar, então isso é bug, não rede.
 */
function classify(slot, logger) {
  if (!slot.ok) {
    logger?.warn?.('get_chats_attended_by_attendant: exceção na chamada do atendente', { responsible_id: slot.item, message: slot.error?.message });
    return { missing: 'failure' };
  }
  const value = slot.value;
  if (value?.skipped) return { missing: 'time' };
  if (value?.error) {
    if (value.status === 'TIMEOUT') return { missing: 'time' };
    return PARTIAL_STATUSES.has(value.status) ? { missing: 'failure' } : { error: value };
  }
  const data = value?.data || {};
  return { summary: data.summary || data };
}

async function execute(args, { api, logger } = {}) {
  const { start_date, end_date } = args;
  validatePeriodArgs(start_date, end_date);
  const ids = parseResponsibleIds(args.responsible_ids);
  const extra = {};
  for (const key of ['department_ids', 'technical_group_ids']) {
    const capped = capIds(args[key]);
    if (capped) extra[key] = capped;
  }

  const startedAt = clock.now();
  // Erro que derruba a resposta (ex.: 429, 403) para o lote: as pessoas que não saíram não gastam cota.
  let stop = false;
  const { results, pending } = await mapWithDeadline(ids, async (id) => {
    const options = deadlineRequestOptions(startedAt);
    if (!options) return { skipped: true };
    const value = await api.getChatsFeedbackReport({ start_date, end_date, responsible_ids: id, ...extra }, options);
    if (value?.error && !PARTIAL_STATUSES.has(value.status)) stop = true;
    return value;
  }, { concurrency: CONCURRENCY, deadlineMs: GROUP_TIME_BUDGET_MS, startedAt, now: clock.now, shouldStop: () => stop });

  const rows = [];
  const missing = pending.map(id => ({ id, reason: 'time' }));
  for (const slot of results) {
    const outcome = classify(slot, logger);
    if (outcome.error) {
      logger?.warn?.('get_chats_attended_by_attendant: erro da API', { status: outcome.error.status });
      return periodErrorResponse(outcome.error, `atendente #${slot.item}`, 'chats', mainErrorHint(outcome.error, {}), ERROR_CFG);
    }
    if (outcome.missing) missing.push({ id: slot.item, reason: outcome.missing });
    else rows.push(attendantRow(slot.item, outcome.summary));
  }
  missing.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return textResponse(formatAttended({ start_date, end_date }, rows, missing));
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao contar chats atendidos por atendente', execute),
  MAX_ATTENDANTS
};
