/**
 * Slice: get_clients_health_report: saúde da carteira de clientes.
 *
 * Endpoint: GET /reports/clients/health. Requer "Relatórios administrativos" + Licença Tickets.
 * Devolve `structuredContent` com o JSON da API (sem os campos `internal_costs`, `volume` e
 * `signals.revenue_per_hour.billed`) além do texto. Isso não oculta o faturado: `value × hours` o reconstitui;
 * o sigilo dos valores é da API (`values_visible`), não desta projeção.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, withValidationResponse, apiFailureResponse, extractApiErrorCode, formatApiErrorDetail, extractApiErrorDetail, TICKETS_LICENSE_ERROR_CODE, ticketsLicenseErrorResponse } = require('../_shared/errors');
const { pagination, currencyBRL, renderWithinBudget } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { ValidationError, ISO_DATE_PATTERN, isRealDate } = require('../_shared/validators');

// Igual ao tamanho da página: uma chamada traz todos os clientes pedidos (a API não tem teto e o filtro não muda o custo).
const MAX_CLIENT_IDS = 50;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 50;
const SORTS = ['risk', 'revenue_per_hour', 'hours', 'csat'];

// Contrato do `structuredContent` (M2 do review do #149). Os campos `internal_costs`, `volume` e
// `signals.revenue_per_hour.billed` saem da projeção (M1), mas o faturado continua deduzível de `value × hours`:
// quem barra valores é a API (`values_visible`), não esta lista.
const NULLABLE_DATE = { type: ['string', 'null'] };
const PERIOD_SCHEMA = { type: 'object', properties: { start_date: NULLABLE_DATE, end_date: NULLABLE_DATE } };
const BAND_SCHEMA = { type: ['string', 'null'] };
const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    period: PERIOD_SCHEMA,
    previous_period: { type: ['object', 'null'], properties: PERIOD_SCHEMA.properties },
    values_visible: { type: 'boolean' },
    consumption_scope: { type: 'string' },
    sort: { type: 'string' },
    criteria: { type: 'object' },
    totals: { type: 'object' },
    pagination: { type: 'object' },
    clients: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          client: { type: 'object', properties: { id: { type: ['integer', 'string'] }, name: { type: ['string', 'null'] } } },
          band: BAND_SCHEMA,
          previous_band: BAND_SCHEMA,
          comparable_band: BAND_SCHEMA,
          trend: { type: ['string', 'null'] },
          signals: { type: 'object' },
          hours: { type: ['number', 'null'] }
        },
        required: ['client', 'band']
      }
    }
  },
  required: ['clients']
};
const HIDDEN_CLIENT_FIELDS = ['internal_costs', 'volume'];
const HIDDEN_SIGNAL_FIELDS = { revenue_per_hour: ['billed'] };

const schema = {
  name: 'get_clients_health_report',
  description: `Saúde da CARTEIRA de clientes: ranking com faixa por cliente (vermelho, amarelo, verde) e o motivo de cada faixa, calculado no servidor com limites fixos. Use quando o gestor perguntar "quais clientes estão em risco?", "como está a minha carteira?", "quem piorou?" ou "quem dá mais trabalho para o que paga?".

**Não recalcule a faixa:** ela já vem pronta (vermelho = algum sinal crítico; amarelo = algum sinal em atenção; verde = nenhum). Os limites usados aparecem na linha "Critérios" da resposta.

**Sinais:** CSAT de tickets e de chats no período (média 1 a 5, mínimo de 3 avaliações), SLA de solução vencido agora (tickets abertos), consumo do ciclo atual do contrato (só para os clientes da página) e receita por hora (faturado no período ÷ horas apontadas, comparado à mediana da carteira; só com permissão de ver valores).

**Receita/h vazia:** as horas são os apontamentos dos tickets do cliente com data no período (chats não contam; o apontamento fica no cliente que o ticket tinha quando foi lançado). A receita/h fica vazia por 3 motivos, escritos na célula: "< 5 h apontadas" (menos de 5 h no período), "sem faturamento no período" (tem horas, mas nada faturado) ou "valores ocultos" (seu usuário não tem permissão de ver valores). Para "quem dá mais trabalho para o que paga", o cliente com horas e sem faturamento também é resposta: cite-o, não o ignore (no sort revenue_per_hour ele aparece no fim). "0 h" não quer dizer que o cliente não foi atendido: pode ter sido só por chat ou por contrato sem apontamento.

**Período:** padrão de 90 dias até hoje; máximo de 365 dias.

**Ordenação (sort):** risk (padrão, pior primeiro), revenue_per_hour (menor receita por hora primeiro, para "quem dá mais trabalho para o que paga"), hours (mais horas primeiro), csat (pior avaliação primeiro).

**compare=true:** inclui a tendência contra o período anterior de mesma duração (coluna "Tendência": piorou, melhorou, igual), para "quem piorou". A tendência compara só os sinais com histórico (CSAT e receita por hora) nos dois períodos. **"Piorou" é só a coluna Tendência:** nunca compare a Faixa atual com a faixa anterior, porque a atual inclui SLA e consumo, que não têm histórico.

**Mais de 50 clientes:** a página traz no máximo 50. Se a resposta tiver a linha "Mais clientes", diga "X de N" ao usuário e ofereça a próxima página (offset 2, 3...). Para listar todos os vermelhos, use sort risk e siga as páginas até aparecer o primeiro amarelo.

**Lista de clientes (nomes colados):** ache o ID de cada um com search_client e passe todos em client_ids numa chamada só (até ${MAX_CLIENT_IDS}). Cliente que o seu usuário não enxerga fica fora do relatório, com o aviso "Fora do relatório"; os demais vêm normalmente.

**Permissão:** requer "Relatórios administrativos" e Licença Tickets. Usuário que não é administrador vê só os clientes que já enxerga no sistema.`,
  inputSchema: {
    type: 'object',
    properties: {
      start_date: {
        type: 'string',
        description: 'Início do período (YYYY-MM-DD). Opcional: padrão de 90 dias antes de end_date.'
      },
      end_date: {
        type: 'string',
        description: 'Fim do período (YYYY-MM-DD). Opcional: padrão é hoje. O período tem no máximo 365 dias.'
      },
      client_ids: {
        type: 'string',
        description: `IDs dos clientes separados por vírgula (máximo ${MAX_CLIENT_IDS}; repetidos são removidos). Opcional: sem ele, vem a carteira inteira. Use search_client para achar o ID.`
      },
      sort: {
        type: 'string',
        enum: SORTS,
        description: 'Ordenação: risk (padrão), revenue_per_hour, hours ou csat.'
      },
      compare: {
        type: 'boolean',
        description: 'Se true, inclui a tendência contra o período anterior de mesma duração. Padrão: false.'
      },
      offset: {
        type: 'integer',
        minimum: 1,
        description: 'Página (padrão: 1).'
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_LIMIT,
        description: `Clientes por página (padrão: ${DEFAULT_LIMIT}, máximo: ${MAX_LIMIT}; acima disso, use offset).`
      }
    },
    required: []
  },
  outputSchema: OUTPUT_SCHEMA
};

const DATE_HINT = 'Informe a data no formato YYYY-MM-DD (ex: "2026-11-30") ou omita o campo para usar o padrão de 90 dias até hoje.';
const BAND_LABELS = { red: 'vermelho', yellow: 'amarelo', green: 'verde' };
const STATUS_LABELS = { critical: 'crítico', attention: 'atenção' };
const STATUS_ORDER = { critical: 0, attention: 1 };

function validateDate(args, field) {
  const value = args[field];
  if (value === undefined || value === null || value === '') return undefined;
  const match = ISO_DATE_PATTERN.exec(String(value));
  if (!match) throw new ValidationError(`${field} deve estar no formato YYYY-MM-DD`, { hint: DATE_HINT });
  const [, y, m, d] = match.map(Number);
  if (!isRealDate(y, m, d)) throw new ValidationError(`${field} deve ser uma data real (YYYY-MM-DD)`, { hint: DATE_HINT });
  return String(value);
}

function parseClientIds(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const raw = String(value).split(',').map(s => s.trim()).filter(Boolean);
  if (raw.some(id => !/^\d+$/.test(id) || Number(id) <= 0)) {
    throw new ValidationError('client_ids deve ser uma lista de IDs inteiros positivos separados por vírgula', {
      hint: 'Exemplo: "12,58". Use search_client para achar o ID do cliente.'
    });
  }
  // Normaliza ("007" → "7"): a API faz `to_i` e devolve os IDs negados sem zero à esquerda.
  const ids = [...new Set(raw.map(id => String(Number(id))))];
  if (ids.length > MAX_CLIENT_IDS) {
    throw new ValidationError(`client_ids aceita no máximo ${MAX_CLIENT_IDS} clientes por chamada`, {
      hint: `Divida a consulta em lotes de até ${MAX_CLIENT_IDS} clientes, ou omita client_ids para ver a carteira inteira paginada.`
    });
  }
  return ids.join(',');
}

// Página inválida é erro, não clamp silencioso (M4): o modelo precisa saber que pediu algo fora do aceito.
function parsePage(args, field, fallback, max) {
  const value = args[field];
  if (value === undefined || value === null || value === '') return fallback;
  let num = value;
  if (typeof value !== 'number') num = /^\s*\d+\s*$/.test(String(value)) ? Number(value) : Number.NaN;
  if (!Number.isInteger(num) || num < 1) {
    throw new ValidationError(`${field} deve ser um inteiro maior ou igual a 1`, { hint: `Omita ${field} para usar o padrão (${fallback}).` });
  }
  if (num > max) {
    throw new ValidationError(`${field} aceita no máximo ${max}`, { hint: `Use ${field}: ${max} e avance com offset para ver os próximos clientes.` });
  }
  return num;
}

function parseCompare(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new ValidationError(`compare deve ser true ou false (recebido: ${JSON.stringify(value)})`, {
    hint: 'Use compare: true para ver a tendência contra o período anterior, ou omita o campo.'
  });
}

function buildFilters(args) {
  const filters = {
    start_date: validateDate(args, 'start_date'),
    end_date: validateDate(args, 'end_date'),
    client_ids: parseClientIds(args.client_ids),
    offset: parsePage(args, 'offset', 1, Number.MAX_SAFE_INTEGER),
    limit: parsePage(args, 'limit', DEFAULT_LIMIT, MAX_LIMIT),
    compare: parseCompare(args.compare)
  };
  if (filters.start_date && filters.end_date && filters.end_date < filters.start_date) {
    throw new ValidationError('end_date deve ser igual ou posterior a start_date', { hint: DATE_HINT });
  }
  if (args.sort !== undefined && args.sort !== null && args.sort !== '') {
    if (!SORTS.includes(args.sort)) {
      throw new ValidationError(`sort inválido: "${args.sort}"`, { hint: `Use um destes valores: ${SORTS.join(', ')}.` });
    }
    filters.sort = args.sort;
  }
  return Object.fromEntries(Object.entries(filters).filter(([, v]) => v !== undefined));
}

// Valor ausente vira "—", nunca 0, "NaN" ou "undefined" (B2): número inventado é dado falso para o modelo.
function isNumber(value) {
  return value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
}

function decimal(value, digits = 1) {
  return isNumber(value) ? Number(value).toFixed(digits).replace('.', ',') : '—';
}

function count(value) {
  return isNumber(value) ? String(Number(value)) : '—';
}

function money(value) {
  return isNumber(value) ? currencyBRL(Number(value)) : '—';
}

function percent(ratio, digits = 1) {
  return isNumber(ratio) ? `${decimal(Number(ratio) * 100, digits)}%` : '—';
}

// Valor vindo da API que entra em célula ou cabeçalho passa por escape (B1).
function cell(value, fallback = '—') {
  return value === null || value === undefined || value === '' ? fallback : escapeCell(String(value));
}

function signalText(key, signal) {
  const status = STATUS_LABELS[signal.status];
  switch (key) {
    case 'csat_tickets':
      return `CSAT tickets ${status} (${decimal(signal.average, 2)} em ${count(signal.count)} aval.)`;
    case 'csat_chats':
      return `CSAT chats ${status} (${decimal(signal.average, 2)} em ${count(signal.count)} aval.)`;
    case 'sla_now':
      return `SLA ${status} (${count(signal.overdue)}/${count(signal.open)} abertos vencidos, ${percent(signal.ratio)})`;
    case 'consumption': {
      const contract = isNumber(signal.contract_id) ? ` do contrato #${Number(signal.contract_id)}` : '';
      const used = isNumber(signal.percent_used) ? decimal(signal.percent_used) + '%' : '—';
      return `Consumo ${status} (${used}${contract})`;
    }
    case 'revenue_per_hour':
      return `Receita/h ${status} (${money(signal.value)} vs mediana ${money(signal.portfolio_median)})`;
    default:
      return `${key} ${status}`;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// `null` da API (signals, criteria, item da lista) é tratado como ausente, igual a period/totals/pagination.
function signalsCell(signals) {
  const ordered = Object.entries(isPlainObject(signals) ? signals : {})
    .filter(([, signal]) => signal && STATUS_LABELS[signal.status])
    .sort(([, a], [, b]) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
  if (ordered.length === 0) return '—';
  return ordered.map(([key, signal]) => signalText(key, signal)).join('; ');
}

const TREND_LABELS = { worsened: 'piorou', improved: 'melhorou', same: 'igual' };

// Receita/h sem valor (spec 2026-12-16): a API diz o motivo em `reason`; "—" sozinho escondia o cliente
// com horas e sem faturamento (o caso de mais trabalho pelo que pagou). Motivo desconhecido → "—".
const REVENUE_EMPTY_REASONS = {
  min_hours: { cell: '— (< 5 h apontadas)', summary: n => `${n} com menos de 5 h apontadas` },
  no_billing: { cell: '— (sem faturamento no período)', summary: n => `${n} com horas e sem faturamento no período` },
  values_hidden: { cell: '— (valores ocultos)', summary: n => `${n} com valores ocultos` }
};

function revenueEmptyReason(signal) {
  if (!isPlainObject(signal) || isNumber(signal.value)) return null;
  return Object.prototype.hasOwnProperty.call(REVENUE_EMPTY_REASONS, signal.reason) ? signal.reason : null;
}

function revenuePerHourCell(signal) {
  const reason = revenueEmptyReason(signal);
  return reason ? REVENUE_EMPTY_REASONS[reason].cell : money(signal?.value);
}

// Linha do cabeçalho, só quando a página tem receita/h vazia com motivo conhecido.
function revenueEmptyLine(clients) {
  const counts = {};
  for (const item of clients) {
    const reason = isPlainObject(item) ? revenueEmptyReason(item.signals?.revenue_per_hour) : null;
    if (reason) counts[reason] = (counts[reason] || 0) + 1;
  }
  const parts = Object.keys(REVENUE_EMPTY_REASONS).filter(r => counts[r]).map(r => REVENUE_EMPTY_REASONS[r].summary(counts[r]));
  if (parts.length === 0) return '';
  return `**Receita/h sem cálculo nesta página:** ${parts.join(' · ')}. ` +
    'Horas = apontamentos dos tickets do cliente com data no período (chats não contam). ' +
    'Cliente com horas e sem faturamento é o caso de mais trabalho para o que pagou no período; no sort revenue_per_hour ele aparece no fim.\n';
}

function clientRow(rawItem, compare) {
  const item = isPlainObject(rawItem) ? rawItem : {};
  const client = isPlainObject(item.client) ? item.client : {};
  const name = `${cell(client.name, 'Sem nome')} (#${cell(client.id, '?')})`;
  const cells = [
    name,
    BAND_LABELS[item.band] || cell(item.band),
    ...(compare ? [TREND_LABELS[item.trend] || cell(item.trend)] : []),
    escapeCell(signalsCell(item.signals)),
    decimal(item.hours),
    revenuePerHourCell(item.signals?.revenue_per_hour)
  ];
  return `| ${cells.join(' | ')} |\n`;
}

function criteriaLine(rawCriteria) {
  const criteria = isPlainObject(rawCriteria) ? rawCriteria : {};
  const parts = [];
  const csat = criteria.csat_tickets;
  if (csat) {
    parts.push(`CSAT (${cell(csat.scale, '1-5')}): atenção < ${decimal(csat.attention_below)}, crítico < ${decimal(csat.critical_below)}, mín. ${count(csat.min_count)} avaliações`);
  }
  const sla = criteria.sla_now;
  if (sla) {
    parts.push(`SLA vencido: atenção > ${percent(sla.attention_above, 0)}, crítico > ${percent(sla.critical_above, 0)}, mín. ${count(sla.min_open)} abertos`);
  }
  const consumption = criteria.consumption;
  if (consumption) {
    parts.push(`Consumo: atenção > ${decimal(consumption.attention_above, 0)}%, crítico > ${decimal(consumption.critical_above, 0)}%`);
  }
  const revenue = criteria.revenue_per_hour;
  if (revenue) {
    parts.push(`Receita/h: atenção < ${percent(revenue.attention_below_median_ratio, 0)} da mediana, crítico < ${percent(revenue.critical_below_median_ratio, 0)}, mín. ${decimal(revenue.min_hours)} h e faturamento > 0`);
  }
  parts.push('Faixa: vermelho = algum sinal crítico; amarelo = algum em atenção; verde = nenhum');
  return `**Critérios:** ${parts.join(' · ')}\n`;
}

// Linha "Mais clientes" (só com página seguinte, mesma conta do `hasMore`): a linha compacta de paginação sozinha
// não fazia o modelo dizer "50 de N" nem oferecer o resto. Os vermelhos da página podem passar de `totals.red`
// (o consumo entra só na página), e aí o trecho de vermelhos sai.
function moreClientsLine(data, clients) {
  const page = isPlainObject(data.pagination) ? data.pagination : {};
  const totals = isPlainObject(data.totals) ? data.totals : {};
  const total = Number(isNumber(page.total) ? page.total : totals.clients);
  if (!Number.isFinite(total) || clients.length === 0) return '';
  const offset = isNumber(page.offset) && Number(page.offset) >= 1 ? Number(page.offset) : 1;
  const limit = isNumber(page.limit) && Number(page.limit) >= 1 ? Number(page.limit) : DEFAULT_LIMIT;
  if (total <= (offset - 1) * limit + clients.length) return '';
  let line = `**Mais clientes:** esta página mostra ${clients.length} de ${total}. ` +
    `Diga isso ao usuário e ofereça a próxima página (chame de novo com offset: ${offset + 1} e os mesmos filtros).`;
  const pageRed = clients.filter(item => isPlainObject(item) && item.band === 'red').length;
  if (isNumber(totals.red) && Number(totals.red) > pageRed) {
    line += ` Vermelhos: ${pageRed} nesta página de ${Number(totals.red)} na carteira; os demais vêm nas próximas páginas.`;
  }
  return `${line}\n`;
}

function excludedLine(excludedClientIds) {
  if (!excludedClientIds || excludedClientIds.length === 0) return '';
  return `⚠️ **Fora do relatório:** clientes ${excludedClientIds.join(', ')} (o seu usuário não enxerga esses clientes no TiFlux, ou os IDs não existem). Os demais estão abaixo.\n\n`;
}

function headerText(data, clients = [], excludedClientIds = []) {
  const period = data.period || {};
  const totals = data.totals || {};
  const range = p => (p.start_date || p.end_date ? `${cell(p.start_date, '?')} a ${cell(p.end_date, '?')}` : 'período não informado');
  let text = `## Saúde da carteira · ${range(period)}\n\n`;
  text += excludedLine(excludedClientIds);
  text += `**Clientes:** ${count(totals.clients)} · vermelho ${count(totals.red)} · amarelo ${count(totals.yellow)} · verde ${count(totals.green)}\n`;
  text += moreClientsLine(data, clients);
  text += revenueEmptyLine(clients);
  if (data.previous_period) {
    const worsened = isNumber(totals.worsened) ? ` · pioraram ${count(totals.worsened)} na carteira inteira` : '';
    text += `**Comparação:** faixa anterior de ${range(data.previous_period)} (tendência só com CSAT e receita/h)${worsened}\n`;
  }
  return `${text}\n`;
}

function notesText(data) {
  let text = '';
  if (data.consumption_scope === 'page') {
    text += '*Consumo de contrato calculado só para os clientes desta página: um cliente de outra página pode subir de faixa quando consultado (use client_ids).*\n';
  }
  if (data.values_visible === false) {
    text += '*Valores ocultos: o usuário não tem permissão para ver valores, então faturamento, receita por hora e custos internos não aparecem (receita/h fica sem dados).*\n';
  }
  return text;
}

function formatClientsHealth(data, { excludedClientIds = [] } = {}) {
  const clients = Array.isArray(data.clients) ? data.clients : [];
  const compare = Boolean(data.previous_period);
  const head = headerText(data, clients, excludedClientIds);
  const tail = `\n${criteriaLine(data.criteria)}${notesText(data)}`;

  if (clients.length === 0) {
    return `${head}Nenhum cliente com atividade no período com os filtros aplicados.\n${tail}`;
  }

  const columns = ['Cliente', 'Faixa', ...(compare ? ['Tendência'] : []), 'Sinais em atenção/críticos', 'Horas', 'Receita/h'];
  const tableHead = `| ${columns.join(' | ')} |\n|${columns.map(() => '---').join('|')}|\n`;
  const page = data.pagination || {};

  return renderWithinBudget({
    head: head + tableHead,
    parts: clients.map(item => clientRow(item, compare)),
    pagination: `\n${pagination({ offset: page.offset, limit: page.limit, count: clients.length, total: page.total, unit: 'clientes' }, 'compact')}\n`,
    tail,
    offset: page.offset,
    limit: page.limit,
    total: page.total,
    unit: 'clientes',
    verbosity: 'compact'
  });
}

// IDs negados no 403/40302 (`detail.client_ids: ["Found not permitted clients: [3, 5]", ...]`). Sem padrão → [].
function notPermittedClientIds(response) {
  const detail = extractApiErrorDetail(response);
  const messages = isPlainObject(detail) ? [detail.client_ids].flat() : [];
  for (const message of messages) {
    const match = typeof message === 'string' ? /Found not permitted clients:\s*\[([\d,\s]*)\]/i.exec(message) : null;
    if (match) return match[1].split(',').map(id => id.trim()).filter(id => /^\d+$/.test(id));
  }
  return [];
}

// Um cliente fora da carteira derruba a chamada inteira (403/40302). Com client_ids e IDs negados extraíveis,
// refaz UMA vez só com os permitidos (GET, só leitura); a 2ª resposta com erro sai pelo `healthApiError` normal.
// Só conta como negado o ID que foi pedido; se nenhum pedido sair da lista, a 2ª chamada seria idêntica e não é feita.
async function retryWithoutDenied(api, filters, response, logger) {
  if (!filters.client_ids || extractApiErrorCode(response) !== 40302) return null;
  const requested = filters.client_ids.split(',');
  const denied = notPermittedClientIds(response).map(id => String(Number(id))).filter(id => requested.includes(id));
  if (denied.length === 0) return null;
  const allowed = requested.filter(id => !denied.includes(id));
  if (allowed.length === 0) return null;
  if (logger && typeof logger.info === 'function') {
    logger.info('get_clients_health_report: 40302, nova tentativa sem os clientes negados', { requested: requested.length, denied: denied.length });
  }
  const retry = await api.getClientsHealthReport({ ...filters, client_ids: allowed.join(',') });
  return { response: retry, excludedClientIds: denied };
}

// 2ª chamada também falhou: o erro dela não cita os clientes já negados na 1ª, então a nota vai no fim.
function withExcludedNote(result, excludedClientIds) {
  const note = `\n\n*Antes desta falha, a 1ª chamada já tinha recusado os clientes ${excludedClientIds.join(', ')} ` +
    '(o seu usuário não enxerga esses clientes no TiFlux, ou os IDs não existem); esta foi a nova tentativa sem eles.*';
  const [first, ...rest] = result.content;
  return { ...result, content: [{ ...first, text: `${first.text}${note}` }, ...rest] };
}

function healthApiError(response) {
  const errorCode = extractApiErrorCode(response);
  if (errorCode === 40301) {
    return apiFailureResponse('**❌ Sem permissão para a saúde da carteira**', response,
      '*O relatório requer a permissão "Relatórios administrativos". Peça ao administrador do TiFlux para liberá-la.*');
  }
  if (errorCode === TICKETS_LICENSE_ERROR_CODE) return ticketsLicenseErrorResponse('**❌ Licença Tickets necessária**', 'o relatório de saúde dos clientes');
  if (errorCode === 40302) {
    const denied = notPermittedClientIds(response);
    const which = denied.length ? `os clientes ${denied.join(', ')} informados` : 'algum dos clientes informados';
    return apiFailureResponse('**❌ Acesso negado a algum cliente informado**', response,
      `${formatApiErrorDetail(response)}*O seu usuário não enxerga ${which} (ou o ID não existe no TiFlux). Isso não significa falta de acesso aos clientes em geral: ` +
      'peça a saúde da carteira sem client_ids ou com os clientes da sua carteira (search_client).*');
  }
  if (response.status === 422 || errorCode === 42201) {
    return apiFailureResponse('**❌ Parâmetros recusados pela API**', response,
      `${formatApiErrorDetail(response)}*Verifique o período (máximo de 365 dias, início antes do fim) e os demais filtros.*`);
  }
  // 404 é permanente (API do ambiente sem a rota, ex.: ambiente defasado), não manda tentar de novo (A2).
  if (Number(response.status) === 404) {
    return apiFailureResponse('**❌ Relatório de saúde da carteira indisponível neste ambiente**', response,
      '*A API deste ambiente não encontrou a rota GET /reports/clients/health. Não adianta tentar de novo: avise o time do TiFlux.*');
  }
  // Timeout é o cálculo pesado demais para o recorte (carteira grande, 90 dias, compare): repetir igual não
  // resolve; o contorno é diminuir o recorte.
  if (response.status === 'TIMEOUT') {
    return apiFailureResponse('**❌ A saúde da carteira demorou demais para este recorte**', response,
      '*Diminua o recorte e tente de novo: período mais curto (ex.: 30 dias com start_date/end_date), client_ids com os clientes de interesse, ou sem compare.*');
  }
  return apiFailureResponse('**❌ Erro ao buscar a saúde da carteira**', response, '*Tente novamente em instantes.*');
}

// Projeção do JSON da API para o `structuredContent` (M1): tira o que o texto deixa de fora de propósito.
function structuredHealth(data) {
  const clients = Array.isArray(data.clients) ? data.clients.map(item => {
    if (!item || typeof item !== 'object') return item;
    const copy = { ...item };
    HIDDEN_CLIENT_FIELDS.forEach(field => delete copy[field]);
    if (copy.signals && typeof copy.signals === 'object') {
      copy.signals = { ...copy.signals };
      Object.entries(HIDDEN_SIGNAL_FIELDS).forEach(([key, fields]) => {
        if (copy.signals[key] && typeof copy.signals[key] === 'object') {
          copy.signals[key] = { ...copy.signals[key] };
          fields.forEach(field => delete copy.signals[key][field]);
        }
      });
    }
    return copy;
  }) : [];
  return { ...data, clients };
}

// Validação do `structuredContent` no servidor (M2 da revisão do #160): o Client MCP v2 recusa a resposta inteira
// (texto incluso) se ela não bate com o outputSchema. Payload fora do contrato perde só o structuredContent.
// O validador vem de @modelcontextprotocol/server (dependência de runtime; o ajv vai embutido) e é carregado sob demanda.
let validateOutput;
function structuredOrNull(data, logger) {
  const structured = structuredHealth(data);
  if (!validateOutput) {
    const { AjvJsonSchemaValidator } = require('@modelcontextprotocol/server/validators/ajv');
    validateOutput = new AjvJsonSchemaValidator().getValidator(OUTPUT_SCHEMA);
  }
  const result = validateOutput(structured);
  if (result.valid) return structured;
  if (logger && typeof logger.warn === 'function') {
    logger.warn('get_clients_health_report: structuredContent fora do outputSchema, devolvendo só o texto', { error: result.errorMessage });
  }
  return null;
}

async function execute(args, { api, logger }) {
  const filters = buildFilters(args);

  try {
    let response = await api.getClientsHealthReport(filters);
    let excludedClientIds = [];
    if (response.error) {
      const retried = await retryWithoutDenied(api, filters, response, logger);
      if (!retried) return healthApiError(response);
      ({ response, excludedClientIds } = retried);
      if (response.error) return withExcludedNote(healthApiError(response), excludedClientIds);
    }

    const data = response.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return errorResponse('**❌ Resposta inesperada da API ao buscar a saúde da carteira**');
    }

    const text = textResponse(formatClientsHealth(data, { excludedClientIds }));
    const structuredContent = structuredOrNull(data, logger);
    return structuredContent ? { ...text, structuredContent } : text;
  } catch (error) {
    return toolErrorResponse('Erro ao buscar a saúde da carteira', error);
  }
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao buscar a saúde da carteira', execute),
  format: formatClientsHealth,
  structuredHealth
};
