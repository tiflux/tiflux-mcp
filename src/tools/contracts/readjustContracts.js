/**
 * Slice: readjust_contracts — reajuste em lote de contratos (todas as modalidades menos Compartilhado).
 *
 * Livre: `value` + `additional_equipment_value`; Por atendimento: `value` + `surplus_ticket_value` (a API exige
 * os dois e copia `max_equipments`/`qtd_tickets`; com `percentage`, reajusta os dois — contract.rb
 * READJUST_FIELDS_BY_MODALITY).
 *
 * Endpoint: POST /contracts/readjustments (via api.readjustContracts) → 200
 * `{contracts_readjusted:[{id}], unadjusted_contracts:[{id,name,client,error}]}`.
 * `rider_id` e o `rider.id` de GET /contracts/readjustments
 * (list_contract_readjustments). Um contrato que nao pode ser reajustado nao
 * derruba o lote. Ate 200 contratos.
 *
 * SaaS/Produto (spec 2026-12-09-contratos-saas-produto-itens-do-aditivo): `items`
 * por contrato, EXATAMENTE os itens do ultimo aditivo (`id`, `qtd`, `value`; o nome
 * vem do aditivo), sem `value`. Com `percentage`, a API reajusta cada unitario.
 * O motivo de `unadjusted_contracts` vem como objeto `{campo: [mensagens]}`; sai
 * como "campo: mensagem", com dica em pt-BR para os motivos de itens.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { renderUnpagedList, listVerbosity } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { pickFields, VALUE_WITH_ITEMS_ERROR } = require('./contractBody');
const { buildRiderItems, riderItemsSchema } = require('./riderItems');
const { listTail } = require('./riderFormat');

const MAX_CONTRACTS = 200;

const TOP_RULES = {
  percentage: { type: 'number', min: 0, max: 1000 },
  description: { type: 'string', maxLength: 5000 }
};

const ITEM_RULES = {
  id: { type: 'int', min: 1 },
  rider_id: { type: 'int', min: 1 },
  value: { type: 'number', min: 0 },
  surplus_hour_value: { type: 'number', min: 0 },
  // Credito: valor adicional mensal e valores-hora (a API reajusta os 4 com percentage).
  tax: { type: 'number', min: 0 },
  internal_value: { type: 'number', min: 0 },
  external_value: { type: 'number', min: 0 },
  remote_value: { type: 'number', min: 0 },
  // Livre e Por atendimento (a API exige o campo da modalidade junto com value).
  additional_equipment_value: { type: 'number', min: 0 },
  surplus_ticket_value: { type: 'number', min: 0 }
};

/**
 * Campos cujo 0 zera cobranca, com o que zera: mensalidade/credito mensal, valores-hora de
 * Credito, hora excedente (Horas), equipamento adicional (Livre) e atendimento excedente
 * (Por atendimento).
 */
const ZERO_WARNING_LABELS = {
  value: 'a mensalidade',
  internal_value: 'o valor da hora',
  external_value: 'o valor da hora',
  remote_value: 'o valor da hora',
  surplus_hour_value: 'o valor da hora excedente',
  additional_equipment_value: 'o valor por equipamento adicional',
  surplus_ticket_value: 'o valor do atendimento excedente'
};
const ZERO_WARNING_FIELDS = Object.keys(ZERO_WARNING_LABELS);

const READJUST_PERMISSION_HINT =
  '*Reajuste em lote exige "Faturar serviços avulsos e contratos" ou "Gerenciar contratos", + Licença Tickets.*';

const schema = {
  name: 'readjust_contracts',
  description: 'Reajustar contratos Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API) em lote (até 200). Para cada contrato informe id e rider_id (o ID do aditivo pendente de reajuste, de list_contract_readjustments) e, opcionalmente, os valores: value (valor mensal; em Crédito, crédito mensal) e, em Horas e Horas cumulativas, surplus_hour_value; em Crédito, tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota). Em Livre, informe value e additional_equipment_value (valor por equipamento adicional); o máximo de equipamentos é copiado. Em Por atendimento, informe value e surplus_ticket_value (valor do atendimento excedente); a franquia de atendimentos é copiada. Em SaaS/Produto, items é OBRIGATÓRIO e deve trazer EXATAMENTE os itens do último aditivo, cada um uma vez, com id, qtd e value (valor unitário) — copie de list_contract_readjustments, que mostra "#id" em cada item — e NÃO envie value (o valor do aditivo é a soma dos itens). Com percentage (0 a 1000), a API aplica o percentual aos valores enviados (em Livre, a value e additional_equipment_value; em Por atendimento, a value e surplus_ticket_value; em SaaS/Produto, a cada valor unitário); sem ele, grava os valores enviados como vieram. description vai para o aditivo de reajuste. Um contrato que não puder ser reajustado não derruba o lote: a resposta lista os reajustados e os não reajustados, com o motivo. Cuidado com value 0 ou outro valor 0 (valor-hora, hora excedente, equipamento adicional, atendimento excedente): pode zerar a cobrança daquele item (a resposta destaca). ATENÇÃO — gera aditivos de reajuste: confirme a lista e os valores com o usuário antes de chamar. Requer "Faturar serviços avulsos e contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contracts: {
        type: 'array',
        description: 'Contratos a reajustar (1 a 200).',
        items: {
          type: 'object',
          properties: {
            id: { type: 'number', description: 'ID do contrato.' },
            rider_id: { type: 'number', description: 'ID do aditivo pendente de reajuste (list_contract_readjustments).' },
            value: { type: 'number', description: 'Novo valor mensal (sem percentage, é gravado como veio).' },
            surplus_hour_value: { type: 'number', description: 'Horas e Horas cumulativas: novo valor da hora excedente.' },
            tax: { type: 'number', description: 'Crédito: novo valor adicional mensal.' },
            internal_value: { type: 'number', description: 'Crédito: novo valor da hora interna.' },
            external_value: { type: 'number', description: 'Crédito: novo valor da hora externa.' },
            remote_value: { type: 'number', description: 'Crédito: novo valor da hora remota.' },
            additional_equipment_value: { type: 'number', description: 'Livre (obrigatório lá, com value): novo valor por equipamento adicional.' },
            surplus_ticket_value: { type: 'number', description: 'Por atendimento (obrigatório lá, com value): novo valor do atendimento excedente.' },
            items: riderItemsSchema('SÓ SaaS/Produto (obrigatório lá): exatamente os itens do último aditivo, cada um uma vez, ex.: [{"id":881,"qtd":12,"value":30}] — copie id, qtd e value de list_contract_readjustments. Com percentage, value é o unitário antes do reajuste.', { withName: false, requireId: true })
          },
          required: ['id', 'rider_id']
        }
      },
      percentage: { type: 'number', description: 'Percentual de reajuste (0 a 1000). Opcional.' },
      description: { type: 'string', description: 'Descrição do aditivo de reajuste. Opcional.' }
    },
    required: ['contracts']
  }
};

/** `items` (SaaS/Produto) de um contrato do lote → `{ items }`, ou `{}` sem o campo. */
function readjustItems(raw, prefix) {
  if (raw.items === undefined) return { body: {} };
  if (raw.value !== undefined) return { error: `\`${prefix}value\`: ${VALUE_WITH_ITEMS_ERROR}` };
  const r = buildRiderItems(raw.items, { prefix: `${prefix}items`, requireId: true, withName: false });
  return r.error ? r : { body: { items: r.body } };
}

function buildItems(list) {
  if (!Array.isArray(list) || list.length === 0) return { error: '`contracts` deve ser uma lista com ao menos 1 contrato ({ id, rider_id }).' };
  if (list.length > MAX_CONTRACTS) return { error: `No máximo ${MAX_CONTRACTS} contratos por lote (recebidos ${list.length}). Divida em lotes menores.` };
  const items = [];
  for (const [index, raw] of list.entries()) {
    const prefix = `contracts[${index}].`;
    if (!raw || typeof raw !== 'object' || raw.id === undefined || raw.rider_id === undefined) {
      return { error: `\`${prefix}\` precisa de id e rider_id (rider_id vem de list_contract_readjustments).` };
    }
    const r = pickFields(raw, ITEM_RULES, prefix);
    if (r.error) return r;
    const riderItems = readjustItems(raw, prefix);
    if (riderItems.error) return riderItems;
    items.push({ ...r.body, ...riderItems.body });
  }
  return { body: items };
}

function buildBody(args) {
  const items = buildItems(args.contracts);
  if (items.error) return items;
  const top = pickFields(args, TOP_RULES);
  if (top.error) return top;
  return { body: { ...top.body, contracts: items.body } };
}

/** Dicas dos motivos de itens (SaaS/Produto). `key` = campo do motivo, `fragment` = trecho em ingles. */
const UNADJUSTED_HINTS = [
  { key: 'items', fragment: 'is invalid', hint: 'envie exatamente os itens do último aditivo, cada um uma vez, copiados de list_contract_readjustments' },
  { key: 'items', fragment: 'at least 1 registered item', hint: 'contrato SaaS/Produto exige `items`' },
  { key: 'items', fragment: 'must be blank', hint: '`items` só em SaaS/Produto' },
  { key: 'value', fragment: 'must be blank', hint: 'em SaaS/Produto não envie `value`' }
];

/** Motivo `{campo: [msgs]}` (ou texto) → "campo: msg (dica)"; partes separadas por "; ". */
function unadjustedReason(error) {
  if (error === null || error === undefined || error === '') return '—';
  if (typeof error !== 'object') return String(error);
  const parts = Object.entries(error).flatMap(([field, raw]) => [raw].flat().map(msg => {
    const text = typeof msg === 'object' && msg !== null ? JSON.stringify(msg) : String(msg);
    const hit = UNADJUSTED_HINTS.find(h => h.key === field && text.includes(h.fragment));
    return hit ? `${field}: ${text} (${hit.hint})` : `${field}: ${text}`;
  }));
  return parts.join('; ') || '—';
}

function formatUnadjusted(c, verbosity) {
  const name = escapeCell(c.name || '—');
  const client = typeof c.client === 'object' && c.client ? c.client.name : c.client;
  const error = escapeCell(unadjustedReason(c.error));
  if (verbosity === 'compact') return `#${c.id ?? '—'} ${name} | ${error}\n`;
  const clientPart = client ? ' · ' + escapeCell(String(client)) : '';
  return `- **${name}** (#${c.id ?? '—'})${clientPart} — ${error}\n`;
}

/**
 * Aviso quando algum item REAJUSTADO foi enviado com `value: 0` (zera a mensalidade)
 * ou valor-hora de Credito 0 (zera o valor da hora). Cruza com `contracts_readjusted`:
 * contrato que caiu em `unadjusted_contracts` nao teve nada gravado e nao entra no aviso.
 */
function zeroValueWarning(body, done) {
  const doneIds = new Set(done.map(c => String(c?.id)));
  const reajustados = (body?.contracts || []).filter(c => doneIds.has(String(c.id)));
  const lines = ZERO_WARNING_FIELDS.map(field => {
    const ids = reajustados.filter(c => c[field] === 0).map(c => `#${c.id}`);
    if (ids.length === 0) return null;
    const what = ZERO_WARNING_LABELS[field];
    return `⚠️ **Atenção:** ${ids.join(', ')} foi(ram) enviado(s) com \`${field}: 0\` — ${what} do aditivo de reajuste pode ter ficado **zerad${field === 'value' ? 'a' : 'o'}**.`;
  }).filter(Boolean);
  if (lines.length === 0) return '';
  return `\n${lines.join('\n')}\n` +
    'Confira com `list_contract_riders`; se não era a intenção, confirme com o usuário antes de corrigir.\n';
}

function formatResult(data, ctx, body) {
  const d = isObjectPayload(data) ? data : {};
  const done = Array.isArray(d.contracts_readjusted) ? d.contracts_readjusted : [];
  const failed = Array.isArray(d.unadjusted_contracts) ? d.unadjusted_contracts : [];
  const { verbosity, notice } = listVerbosity(ctx, failed.length);
  const doneIds = done.map(c => `#${c.id}`).join(', ');
  const head = [
    `## Reajuste em lote — ${done.length} reajustado(s), ${failed.length} não reajustado(s)`,
    '',
    `**Reajustados (${done.length}):** ${doneIds || 'nenhum'}`,
    ''
  ].join('\n');
  const failedText = renderUnpagedList({
    title: 'Não reajustados',
    items: failed,
    renderItem: (c) => formatUnadjusted(c, verbosity),
    emptyMessage: '*Todos os contratos do lote foram reajustados.*\n',
    noun: 'contratos',
    tail: listTail(notice, verbosity)
  });
  return `${head}\n${failedText}${zeroValueWarning(body, done)}`;
}

async function execute(args, ctx) {
  const body = bodyOrThrow(buildBody(args), 'Use list_contract_readjustments para obter id e rider_id dos contratos pendentes de reajuste.');
  return runContractRequest(() => ctx.api.readjustContracts(body), {
    title: 'Erro no reajuste em lote de contratos',
    permissionHint: READJUST_PERMISSION_HINT,
    onSuccess: (response) => textResponse(formatResult(response.data, ctx, body))
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro no reajuste em lote', execute), MAX_CONTRACTS, unadjustedReason };
