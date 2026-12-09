/**
 * Slice: list_pending_billings — parcelas de contrato/grupo ainda nao faturadas, com valor calculado.
 *
 * Endpoint: GET /reports/billings/pending (via api.getPendingBillings).
 * Filtros: date, date_type (base|due, validado localmente), client_id | client_name (resolver
 * fuzzy), contract_id | contract_group_id (mutuamente exclusivos) e paginacao offset/limit.
 *
 * Regras de dominio (comportamento observado na API, nao declarado na Swagger):
 * - NAO e o pendente do portal: a API exclui valores avulsos, extras e deslocamentos, contratos
 *   com faturamento automatico, clientes em faturamento em lote no momento e parcelas proprias
 *   de contrato membro de grupo. Toda resposta carrega o bloco "O que este relatorio considera"
 *   (antes da tabela) para o resultado nao passar por "total a faturar da organizacao".
 * - Linha traz `value_with_discount` (null sem desconto → usar `value`). Linhas com valor 0.00
 *   aparecem como R$ 0,00 (o MCP segue a API; o portal as esconde por padrao).
 * - `modality` e `period` vem como inteiros; `discount_value` percentual vem como fracao.
 * - Ordem nao e global: primeiro contratos (cliente, contrato, data), depois grupos. Por isso a
 *   soma do rodape cobre SO as linhas da pagina ("Soma desta pagina"), nunca "total".
 * - Cliente em faturamento consolidado: a linha mostra o cliente que recebe a cobranca (o pai);
 *   client_id do filho ou do pai casa as mesmas parcelas.
 *
 * Permissao: "Faturar servicos avulsos e contratos" + licenca Tickets (nao mascara valores).
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { currencyBRL, money, row, listVerbosity } = require('../_shared/format');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { resolveClientName } = require('../_shared/clientResolver');
const { escapeCell } = require('../_shared/markdown');
const { ValidationError } = require('../_shared/validators');
const { pageBeyondEndMessage, discountCell } = require('../_shared/contractShared');
const { modalityLabelByCode, periodLabelByMonths } = require('../_shared/contractModality');
const {
  billingApiErrorResponse, rejectContractAndGroup, contractRefCell,
  effectivePage, pageStartIndex, renderBillingList, CLIENT_LOOKUP_BEFORE_REPORT
} = require('../_shared/billingShared');

const PENDING_TIMEOUT = Object.freeze({
  title: '**❌ Os faturamentos pendentes demoraram demais para este recorte**',
  hint:
    'Repetir o mesmo pedido não ajuda. Diminua o recorte: use `limit` menor (ex.: 50); filtre por ' +
    '`client_id`/`client_name`, `contract_id` ou `contract_group_id`; ou use uma `date` mais antiga ' +
    '(a lista traz as parcelas até `date`: uma data anterior traz menos parcelas).'
});

const DATE_TYPES = ['base', 'due'];

const schema = {
  name: 'list_pending_billings',
  description: 'ATENCAO: este NAO e o total a faturar da organizacao. Lista so as parcelas de contrato e de grupo de contrato ainda nao faturadas (todas as modalidades); NAO inclui valores avulsos, extras e deslocamentos, contratos com faturamento automatico, clientes em faturamento em lote no momento nem parcelas proprias de contrato membro de grupo (entram no grupo). O relatorio "Faturamentos pendentes" do portal inclui avulsos por padrao e so bate com esta lista marcando apenas "Mostrar: Contratos"; o portal tambem esconde por padrao as linhas de valor zero, que aqui aparecem como R$ 0,00. Nunca chame a soma de "total pendente": ela cobre so a pagina (rodape "Soma desta pagina"). Para as parcelas sem fatura, inclusive as de faturamento automatico, use list_billing_cycles com type: pending; para extras de um ticket, list_ticket_extra_values. Filtros opcionais: date (data base YYYY-MM-DD; padrao hoje), date_type (base = data de faturamento, padrao; due = data de vencimento: trocar base por due pode sumir parcelas, nao e erro), cliente (client_id ou client_name com resolver fuzzy), contract_id ou contract_group_id (so um dos dois). Com date_type base, parcela de aditivo antecipado entra quando a data de faturamento e ate 1 mes depois de date (nao estranhe parcela com data futura). Cliente em faturamento consolidado: a linha mostra o cliente que recebe a cobranca (o pai) e client_id do filho ou do pai casa as mesmas parcelas. Por linha: cliente, contrato (ou grupo), modalidade, ciclo, faturamento, vencimento, fechamento do ciclo, so excedente, valor do contrato, valor fixo mensal, excedente, desconto e valor total (apos desconto). Ordem nao global (contratos e depois grupos). Exige permissao "Faturar servicos avulsos e contratos" e licenca Tickets. Se a resposta passar de ~40k caracteres, e cortada no limite de uma linha com offset/limit para continuar, e a soma cobre so as linhas mostradas.',
  inputSchema: {
    type: 'object',
    properties: {
      date: {
        type: 'string',
        description: 'Data base (YYYY-MM-DD): parcelas pendentes ate essa data. Padrao: hoje. Opcional.'
      },
      date_type: {
        type: 'string',
        enum: DATE_TYPES,
        description: 'base = compara a data de faturamento (padrao; aditivo antecipado entra ate 1 mes depois); due = compara a data de vencimento. Opcional.'
      },
      client_id: {
        type: 'number',
        description: 'ID do cliente. Tem precedencia sobre client_name. Com faturamento consolidado, o ID do filho ou do pai traz as mesmas parcelas. Opcional.'
      },
      client_name: {
        type: 'string',
        description: 'Nome (parcial ou exato) do cliente para busca automatica. Ignorado quando client_id tambem for informado. Opcional.'
      },
      contract_id: {
        type: 'number',
        description: 'ID do contrato. Nao combina com contract_group_id. Contrato membro de grupo devolve vazio (use contract_group_id). Opcional.'
      },
      contract_group_id: {
        type: 'number',
        description: 'ID do grupo de contrato. Nao combina com contract_id. Opcional.'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

/**
 * Bloco de escopo "O que este relatorio considera": texto fixo (<= 4 linhas) em TODA resposta,
 * antes da tabela (rich, compact, vazio, cortado) — o pendente da API nao e o do portal.
 */
function pendingScopeBlock() {
  return '**O que este relatório considera**\n' +
    '- Considera: parcelas de contrato e de grupo de contrato (todas as modalidades) ainda não faturadas até a data.\n' +
    '- Não considera: valores avulsos, extras e deslocamentos; contratos com faturamento automático; clientes em faturamento em lote agora; parcelas próprias de contrato membro de grupo (entram no grupo).\n' +
    '- Isto não é o total a faturar da organização (o portal inclui avulsos por padrão). Parcelas sem fatura, inclusive as automáticas: list_billing_cycles com type: pending; extras por ticket: list_ticket_extra_values.\n\n';
}

/** Valor total da linha: `value_with_discount` (apos desconto) ou `value` quando sem desconto (null). */
function totalOf(p) {
  return p.value_with_discount ?? p.value;
}

/** Moeda na celula rich: nulo → "—" (padrao das demais celulas), sempre escapada. */
function moneyCell(value) {
  if (value === null || value === undefined || value === '') return '—';
  return escapeCell(currencyBRL(value));
}

/** Desconto zerado (a API devolve `currency` 0 sem desconto) vira "—": nao e desconto. */
function discountOf(p) {
  if (p.discount_value === null || p.discount_value === undefined || Number(p.discount_value) === 0) return '—';
  return discountCell(p.discount_type, p.discount_value);
}

function sumTotals(items) {
  return items.reduce((acc, p) => {
    const n = Number(totalOf(p));
    return acc + (Number.isFinite(n) ? n : 0);
  }, 0);
}

function clientCell(p) {
  return p.client?.name ? escapeCell(p.client.name) : '—';
}

function contractCell(p) {
  return contractRefCell({ id: p.id, name: p.name, kind: p.kind });
}

function richRow(p) {
  const cells = [
    clientCell(p),
    contractCell(p),
    escapeCell(modalityLabelByCode(p.modality)),
    escapeCell(periodLabelByMonths(p.period)),
    escapeCell(p.billing_date ?? '—'),
    escapeCell(p.due_date ?? '—'),
    p.closing_cicle ? 'Sim' : 'Não',
    p.only_surplus ? 'só excedente' : '—',
    moneyCell(p.contract_value),
    moneyCell(p.tax),
    moneyCell(p.surplus_value),
    escapeCell(discountOf(p)),
    moneyCell(totalOf(p))
  ];
  return `| ${cells.join(' | ')} |\n`;
}

function compactRow(p) {
  return `${row([
    p.client?.name,
    `#${p.id}${p.kind === 'contract_group' ? 'g' : ''} ${p.name ?? ''}`.trim(),
    modalityLabelByCode(p.modality),
    periodLabelByMonths(p.period),
    p.billing_date,
    p.due_date,
    p.closing_cicle ? 'Sim' : 'Não',
    p.only_surplus ? 'só exc' : '—',
    money(p.contract_value, 'compact'),
    money(p.tax, 'compact'),
    money(p.surplus_value, 'compact'),
    discountOf(p),
    money(totalOf(p), 'compact')
  ])}\n`;
}

const RICH_HEADER = '| Cliente | Contrato | Modalidade | Ciclo | Faturamento | Vencimento | Fechamento | Só excedente | Valor do contrato | Valor fixo mensal | Excedente | Desconto | Valor total |\n' +
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|\n';
const COMPACT_HEADER = 'cliente|contrato|modal|ciclo|fat|venc|fech|so_exc|contrato_R$|fixo_mensal|exc|desc|total\n';

/**
 * Rodape de soma (so desta pagina). A = (offset-1)*limit+1, B = A + linhas - 1, M = X-Total-Items,
 * N = ceil(M/limit). Nunca a palavra "total" sozinha para essa soma.
 */
function pageSumLine(shown, { offset, limit, total, truncated }) {
  const start = pageStartIndex(offset, limit) + 1;
  const end = start + shown.length - 1;
  const totalNum = Number.parseInt(total, 10);
  const known = !Number.isNaN(totalNum) && totalNum > 0;
  const pages = known ? Math.ceil(totalNum / limit) : null;
  const ofTotal = known ? ` de ${totalNum}` : '';
  const ofPages = known ? ` de ${pages}` : '';
  const range = `parcelas ${start}–${end}${ofTotal}; página ${offset}${ofPages}`;
  const sumText = currencyBRL(sumTotals(shown).toFixed(2));
  let line = `Soma desta página: ${sumText} (${range})`;
  const moreBefore = known && pages > offset;
  // Sem X-Total-Items valido nao da para saber se ha mais paginas: pagina cheia (ou
  // pagina > 1) pode nao ser tudo, entao a soma tambem nao e o total pendente.
  const maybeMore = !known && (shown.length >= limit || offset > 1);
  if (moreBefore || truncated || maybeMore) {
    line += '; não é o total pendente';
    if (moreBefore) line += `; há mais ${pages - offset} página(s)`;
    else if (truncated) line += '; há linhas desta página cortadas';
    else line += '; total de páginas desconhecido';
  }
  return line;
}

const ORDER_NOTE = 'Ordem não global: primeiro contratos (cliente, contrato, data), depois grupos.';

function emptyBody(filters, verbosity) {
  const causes = [
    'nada pendente até a data informada (trocar date_type base × due pode mudar o resultado)',
    'contrato com faturamento automático (fora deste relatório)',
    'cliente em faturamento em lote agora (transitório)'
  ];
  if (filters.contract_id != null) causes.push('contrato membro de grupo (as parcelas são do grupo: tente contract_group_id) ou de outra organização (a API devolve lista vazia, não 404)');
  if (verbosity === 'compact') return `Pendentes: 0 parcelas. Causas possíveis: ${causes.join('; ')}.`;
  return `Nenhuma parcela pendente encontrada para este filtro.\n\n*Isso não prova que não há nada a faturar. Causas possíveis: ${causes.join('; ')}.*`;
}

function formatPendingBillings(pendings, { offset, limit, verbosity, total, notice = '', filters = {} }) {
  const v = verbosity || 'rich';
  const scope = pendingScopeBlock();
  if (!pendings || pendings.length === 0) {
    const totalNum = Number.parseInt(total, 10);
    if (!Number.isNaN(totalNum) && totalNum > 0) return `${scope}${pageBeyondEndMessage(offset, limit, totalNum, 'parcela(s)')}`;
    return `${scope}${emptyBody(filters, v)}`;
  }
  const summary = (shown, { truncated }) => `\n${pageSumLine(shown, { offset, limit, total, truncated })}\n${ORDER_NOTE}\n`;
  return renderBillingList({
    items: pendings, verbosity: v, offset, limit, total, unit: 'parcelas', notice, lead: scope,
    rich: {
      head: (label) => `**Faturamentos pendentes (${label})**\n\n${RICH_HEADER}`,
      row: richRow,
      summary
    },
    compact: {
      head: (label) => `Pendentes (${label}) · BRL\n${COMPACT_HEADER}`,
      row: compactRow,
      summary
    }
  });
}

async function execute(args, { api, verbosity: ctxVerbosity, verbosityExplicit }) {
  const { date, date_type, client_id, client_name, contract_id, contract_group_id, limit, offset } = args;

  if (date_type !== undefined && !DATE_TYPES.includes(date_type)) {
    throw new ValidationError(`date_type inválido: "${date_type}"`, {
      hint: 'Use date_type "base" (data de faturamento, padrão) ou "due" (data de vencimento).'
    });
  }
  rejectContractAndGroup(args);

  let resolvedClientId = client_id;
  if (client_name && !client_id) {
    const resolved = await resolveClientName(api, client_name, CLIENT_LOOKUP_BEFORE_REPORT);
    if (resolved.error) return resolved.response;
    resolvedClientId = resolved.clientId;
  }

  try {
    const filters = {};
    if (date !== undefined) filters.date = date;
    if (date_type !== undefined) filters.date_type = date_type;
    if (resolvedClientId !== undefined) filters.client_id = resolvedClientId;
    if (contract_id !== undefined) filters.contract_id = contract_id;
    if (contract_group_id !== undefined) filters.contract_group_id = contract_group_id;
    if (limit !== undefined) filters.limit = limit;
    if (offset !== undefined) filters.offset = offset;

    const response = await api.getPendingBillings(filters);
    if (response.error) return billingApiErrorResponse('buscar faturamentos pendentes', response, PENDING_TIMEOUT);

    const pendings = response.data || [];
    const { verbosity, notice } = listVerbosity({ verbosity: ctxVerbosity, verbosityExplicit }, pendings.length);
    const page = effectivePage(limit, offset);
    return textResponse(formatPendingBillings(pendings, { ...page, verbosity, total: response.total, notice, filters }));
  } catch (error) {
    return toolErrorResponse('Erro ao buscar faturamentos pendentes', error);
  }
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao buscar faturamentos pendentes', execute),
  format: formatPendingBillings,
  pendingScopeBlock
};
