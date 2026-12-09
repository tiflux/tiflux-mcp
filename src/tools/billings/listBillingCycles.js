/**
 * Slice: list_billing_cycles — parcelas (ciclos) de faturamento de contratos e grupos.
 *
 * Endpoint: GET /reports/billings/cycles (via api.getBillingCycles).
 * Filtros: contract_id | contract_group_id (mutuamente exclusivos), client_id | client_name
 * (resolver fuzzy), par billing_start_date + billing_end_date, type (billed|pending → `_type`
 * na API, traducao aqui — guardrail BE-003) e paginacao offset/limit (max 200).
 *
 * Regras de dominio (comportamento observado na API, nao declarado na Swagger):
 * - Uma linha por parcela (payment_plan). Parcela de membro de grupo nao existe: as parcelas
 *   sao do grupo, entao `contract_id` de membro devolve lista vazia (e contract_id de outra
 *   organizacao tambem, nao 404).
 * - `contract_value`/`surplus_value` so existem DEPOIS de faturar (gravados no faturamento);
 *   parcela pendente vem com null, o que nao e zero. O valor previsto esta em list_pending_billings.
 * - `type: pending` = billing_id nulo: inclui parcela de contrato com faturamento automatico,
 *   ao contrario de list_pending_billings.
 *
 * Permissao: "Faturar servicos avulsos e contratos" + licenca Tickets.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { currencyBRL, money, row, listVerbosity } = require('../_shared/format');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { resolveClientName } = require('../_shared/clientResolver');
const { escapeCell } = require('../_shared/markdown');
const { pageBeyondEndMessage } = require('../_shared/contractShared');
const {
  billingApiErrorResponse, requireDatePair, rejectContractAndGroup, contractRefCell,
  effectivePage, renderBillingList, MEMBER_OF_GROUP_HINT, CLIENT_LOOKUP_BEFORE_REPORT
} = require('../_shared/billingShared');

const CYCLES_TIMEOUT = Object.freeze({
  title: '**❌ As parcelas de faturamento demoraram demais para este recorte**',
  hint:
    'Repetir o mesmo pedido não ajuda. Diminua o recorte: filtre por `contract_id`, `contract_group_id` ou ' +
    '`client_id`/`client_name`; use um período mais curto em `billing_start_date`/`billing_end_date` ' +
    '(ex.: 30 dias); ou use `limit` menor (ex.: 50).'
});

const schema = {
  name: 'list_billing_cycles',
  description: 'Lista as parcelas (ciclos) de faturamento de contratos e grupos de contrato: data de faturamento, vencimento, contrato (ou grupo), aditivo (#contract_rider_id), se e fechamento do ciclo, se cobra so excedente e a situacao (Faturada #billing_id ou Pendente) com valor do contrato e excedente. Filtros opcionais: contract_id ou contract_group_id (so um dos dois), cliente (client_id ou client_name com resolver fuzzy), periodo de faturamento (billing_start_date + billing_end_date — par obrigatorio em conjunto) e type (billed = ja faturadas; pending = sem fatura, inclusive as de faturamento automatico). Ordenado por data de faturamento. Contrato MEMBRO de grupo nao tem parcelas proprias (sao do grupo): use contract_group_id; lista vazia com contract_id nao prova que o contrato nao existe. Valor do contrato e excedente so existem depois de faturar: parcela pendente mostra — (nao e zero); para o valor previsto das pendentes use list_pending_billings. Nao traz o numero do aditivo nem o mes de referencia, so o ID do aditivo. Para o impacto de mudar vencimento/faturamento automatico nas parcelas futuras, use preview_contract_billing. Exige permissao "Faturar servicos avulsos e contratos" e licenca Tickets. Se a resposta passar de ~40k caracteres, e cortada no limite de uma linha com offset/limit para continuar.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: {
        type: 'number',
        description: 'ID do contrato. Nao combina com contract_group_id. Contrato membro de grupo devolve vazio (use contract_group_id). Para achar o ID, use list_contracts. Opcional.'
      },
      contract_group_id: {
        type: 'number',
        description: 'ID do grupo de contrato. Nao combina com contract_id. Opcional.'
      },
      client_id: {
        type: 'number',
        description: 'ID do cliente. Tem precedencia sobre client_name. Opcional.'
      },
      client_name: {
        type: 'string',
        description: 'Nome (parcial ou exato) do cliente para busca automatica. Ignorado quando client_id tambem for informado. Opcional.'
      },
      billing_start_date: {
        type: 'string',
        description: 'Data de inicio do periodo de faturamento das parcelas (YYYY-MM-DD). Obrigatorio em conjunto com billing_end_date.'
      },
      billing_end_date: {
        type: 'string',
        description: 'Data de fim do periodo de faturamento das parcelas (YYYY-MM-DD, >= inicio). Obrigatorio em conjunto com billing_start_date.'
      },
      type: {
        type: 'string',
        enum: ['billed', 'pending'],
        description: 'billed = parcelas ja faturadas; pending = parcelas sem fatura (inclui faturamento automatico). Sem filtro retorna todas. Opcional.'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

const PENDING_VALUES_NOTE = '_Valor do contrato e excedente só existem depois de faturar: parcela pendente mostra — (não é zero). Para o valor previsto, use list_pending_billings._';

function statusCell(c) {
  return c.billing_id != null ? `Faturada #${c.billing_id}` : 'Pendente';
}

function valueCell(value) {
  if (value === null || value === undefined) return '—';
  return escapeCell(currencyBRL(value));
}

function yesNo(flag) {
  return flag ? 'Sim' : 'Não';
}

function richRow(c) {
  const rider = c.contract_rider_id == null ? '—' : `#${c.contract_rider_id}`;
  const cells = [
    c.id ?? '—',
    escapeCell(c.billing_date ?? '—'),
    escapeCell(c.due_date ?? '—'),
    contractRefCell(c.contract),
    rider,
    yesNo(c.closing_cicle),
    c.only_surplus ? 'só excedente' : '—',
    statusCell(c),
    valueCell(c.contract_value),
    valueCell(c.surplus_value)
  ];
  return `| ${cells.join(' | ')} |\n`;
}

function compactContract(contract) {
  if (!contract || contract.id == null) return '—';
  return `#${contract.id}${contract.kind === 'contract_group' ? 'g' : ''}`;
}

function compactRow(c) {
  return `${row([
    c.id,
    c.billing_date,
    c.due_date,
    compactContract(c.contract),
    statusCell(c),
    money(c.contract_value, 'compact'),
    money(c.surplus_value, 'compact')
  ])}\n`;
}

const RICH_HEADER = '| ID | Faturamento | Vencimento | Contrato | Aditivo | Fechamento | Só excedente | Situação | Valor do contrato | Excedente |\n' +
  '|---|---|---|---|---|---|---|---|---|---|\n';
const COMPACT_HEADER = 'id|fat|venc|contrato|sit|valor|exc\n';

const hasPending = (items) => items.some(c => c.billing_id == null);

/** Mensagem de lista vazia (sem itens e sem total): causas possiveis conforme os filtros. */
function emptyMessage(filters, verbosity) {
  const hints = [];
  if (filters.contract_id != null) hints.push(MEMBER_OF_GROUP_HINT);
  if (filters._type === 'pending') {
    hints.push('Com `type: pending` valem as parcelas sem fatura, inclusive as de faturamento automático (list_pending_billings omite essas).');
  }
  if (verbosity === 'compact') {
    return `Ciclos: 0 parcelas para este filtro. ${hints.join(' ')}`.trim();
  }
  if (hints.length === 0) {
    return 'Nenhuma parcela encontrada para este filtro.\n\n*Verifique os filtros aplicados (contrato, cliente, período e type).*';
  }
  const hintBlocks = hints.map(h => '*' + h + '*').join('\n\n');
  return `Nenhuma parcela encontrada para este filtro.\n\n${hintBlocks}`;
}

function formatBillingCycles(cycles, { offset, limit, verbosity, total, notice = '', filters = {} }) {
  const v = verbosity || 'rich';
  if (!cycles || cycles.length === 0) {
    const totalNum = Number.parseInt(total, 10);
    if (!Number.isNaN(totalNum) && totalNum > 0) return pageBeyondEndMessage(offset, limit, totalNum, 'parcela(s)');
    return emptyMessage(filters, v);
  }
  const pendingNote = (items) => (hasPending(items) ? `\n${PENDING_VALUES_NOTE}\n` : '');
  return renderBillingList({
    items: cycles, verbosity: v, offset, limit, total, unit: 'parcelas', notice,
    rich: {
      head: (label) => `**Ciclos de faturamento (${label})**\n\n${RICH_HEADER}`,
      row: richRow,
      summary: (items) => pendingNote(items)
    },
    compact: {
      head: (label) => `Ciclos (${label}) · BRL\n${COMPACT_HEADER}`,
      row: compactRow,
      summary: (items) => (hasPending(items) ? '\n(pendente: valores só após faturar)\n' : '')
    }
  });
}

async function execute(args, { api, verbosity: ctxVerbosity, verbosityExplicit }) {
  const {
    contract_id, contract_group_id, client_id, client_name,
    billing_start_date, billing_end_date, type, limit, offset
  } = args;

  requireDatePair(args, 'billing_start_date', 'billing_end_date', 'faturamento');
  rejectContractAndGroup(args);

  let resolvedClientId = client_id;
  if (client_name && !client_id) {
    const resolved = await resolveClientName(api, client_name, CLIENT_LOOKUP_BEFORE_REPORT);
    if (resolved.error) return resolved.response;
    resolvedClientId = resolved.clientId;
  }

  try {
    const filters = {};
    if (contract_id !== undefined) filters.contract_id = contract_id;
    if (contract_group_id !== undefined) filters.contract_group_id = contract_group_id;
    if (resolvedClientId !== undefined) filters.client_id = resolvedClientId;
    if (billing_start_date !== undefined) filters.billing_start_date = billing_start_date;
    if (billing_end_date !== undefined) filters.billing_end_date = billing_end_date;
    // Traducao type → _type (guardrail BE-003: mapeamento no slice, nao em tiflux-api.js)
    if (type !== undefined) filters._type = type;
    if (limit !== undefined) filters.limit = limit;
    if (offset !== undefined) filters.offset = offset;

    const response = await api.getBillingCycles(filters);
    if (response.error) return billingApiErrorResponse('buscar ciclos de faturamento', response, CYCLES_TIMEOUT);

    const cycles = response.data || [];
    const { verbosity, notice } = listVerbosity({ verbosity: ctxVerbosity, verbosityExplicit }, cycles.length);
    const page = effectivePage(limit, offset);
    return textResponse(formatBillingCycles(cycles, { ...page, verbosity, total: response.total, notice, filters }));
  } catch (error) {
    return toolErrorResponse('Erro ao buscar ciclos de faturamento', error);
  }
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao buscar ciclos de faturamento', execute),
  format: formatBillingCycles
};
