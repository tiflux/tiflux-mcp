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
 *
 * Grupos de contrato (`contract_groups`, spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos):
 * POST /contract-groups/readjustments com `{id, rider_id, value, tax, contracts:[{id, 3 valores-hora}]}` por
 * grupo; a API exige TODOS os subcontratos ativos. O MCP le o aditivo pendente de cada grupo
 * (GET /contract-groups/{id}/riders/{rider_id}, concorrencia limitada) e: com `percentage`, completa
 * value/tax/subcontratos/valores-hora ausentes com os valores ATUAIS (a API aplica o percentual sobre os
 * enviados); sem `percentage`, recusa sem gravar listando o que falta. `contracts` + `contract_groups` na
 * mesma chamada = 2 POSTs e um resumo unico. Contratos sem grupos: saida identica a de antes.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { renderUnpagedList, listVerbosity } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { isObjectPayload, PRE_WRITE_READ_OPTIONS } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, translateDetail, isUncertainWrite } = require('../_shared/contractWriteErrors');
const { ValidationError } = require('../_shared/validators');
const { mapWithDeadline } = require('../_shared/boundedFanOut');
const { pickFields, VALUE_WITH_ITEMS_ERROR, buildSubcontracts, subcontractsSchema, HOUR_VALUE_FIELDS } = require('./contractBody');
const { subcontractsOf, subcontractList, namesOf } = require('./contractGroupWrite');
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
  description: 'Reajustar contratos Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API) em lote (até 200). Para cada contrato informe id e rider_id (o ID do aditivo pendente de reajuste, de list_contract_readjustments) e, opcionalmente, os valores: value (valor mensal; em Crédito, crédito mensal) e, em Horas e Horas cumulativas, surplus_hour_value; em Crédito, tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota). Em Livre, informe value e additional_equipment_value (valor por equipamento adicional); o máximo de equipamentos é copiado. Em Por atendimento, informe value e surplus_ticket_value (valor do atendimento excedente); a franquia de atendimentos é copiada. Em SaaS/Produto, items é OBRIGATÓRIO e deve trazer EXATAMENTE os itens do último aditivo, cada um uma vez, com id, qtd e value (valor unitário) — copie de list_contract_readjustments, que mostra "#id" em cada item — e NÃO envie value (o valor do aditivo é a soma dos itens). Com percentage (0 a 1000), a API aplica o percentual aos valores enviados (em Livre, a value e additional_equipment_value; em Por atendimento, a value e surplus_ticket_value; em SaaS/Produto, a cada valor unitário); sem ele, grava os valores enviados como vieram. description vai para o aditivo de reajuste. Um contrato que não puder ser reajustado não derruba o lote: a resposta lista os reajustados e os não reajustados, com o motivo. Cuidado com value 0 ou outro valor 0 (valor-hora, hora excedente, equipamento adicional, atendimento excedente): pode zerar a cobrança daquele item (a resposta destaca). Grupos de contrato (Compartilhado, linhas "· grupo" de list_contract_readjustments) vão em contract_groups: [{id, rider_id, value?, tax?, subcontracts?: [{id, internal_value?, external_value?, remote_value?}]}] — value (crédito mensal) e tax (valor adicional mensal) são do grupo; o valor da hora é por subcontrato. A API exige todos os subcontratos ativos do grupo: com percentage, o MCP lê o aditivo pendente e completa o que faltar (value, tax, subcontratos e valores-hora) com os valores atuais, que a API reajusta pelo percentual; sem percentage, informe tudo — o MCP recusa sem gravar listando o que falta. Ex.: "reajusta os compartilhados pendentes em 4,5%" = list_contract_readjustments e depois readjust_contracts com contract_groups [{id, rider_id}] e percentage 4.5. contracts e contract_groups podem ir juntos (um resumo só). ATENÇÃO — gera aditivos de reajuste: confirme a lista e os valores com o usuário antes de chamar. Requer "Faturar serviços avulsos e contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contracts: {
        type: 'array',
        description: 'Contratos a reajustar (1 a 200). Informe contracts e/ou contract_groups.',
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
      contract_groups: {
        type: 'array',
        description: 'Grupos de contrato (Compartilhado) a reajustar (1 a 200). rider_id = aditivo pendente (list_contract_readjustments, linha "· grupo").',
        items: {
          type: 'object',
          properties: {
            id: { type: 'number', description: 'ID do grupo de contrato.' },
            rider_id: { type: 'number', description: 'ID do aditivo pendente de reajuste do grupo (list_contract_readjustments).' },
            value: { type: 'number', description: 'Novo crédito mensal do grupo. Com percentage, opcional (o MCP usa o atual).' },
            tax: { type: 'number', description: 'Novo valor adicional mensal do grupo. Com percentage, opcional (o MCP usa o atual).' },
            subcontracts: subcontractsSchema('Valores-hora por subcontrato. A API exige todos os subcontratos ativos; com percentage, o MCP completa os ausentes com os valores atuais.', 'readjust')
          },
          required: ['id', 'rider_id']
        }
      },
      percentage: { type: 'number', description: 'Percentual de reajuste (0 a 1000). Opcional.' },
      description: { type: 'string', description: 'Descrição do aditivo de reajuste. Opcional.' }
    },
    required: []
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
  if (!Array.isArray(list) || list.length === 0) return { error: '`contracts` deve ser uma lista com ao menos 1 contrato ({ id, rider_id }). Para grupos de contrato, use `contract_groups`.' };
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

// ---------------------------------------------------------------------------
// Grupos de contrato (contract_groups)
// ---------------------------------------------------------------------------

const GROUP_ITEM_RULES = {
  id: { type: 'int', min: 1 },
  rider_id: { type: 'int', min: 1 },
  value: { type: 'number', min: 0 },
  tax: { type: 'number', min: 0 }
};

/** Leituras do aditivo pendente: concorrencia e prazo (cabe nos 30 s da Lambda com o POST). */
const GROUP_READ_CONCURRENCY = 4;
const GROUP_READ_DEADLINE_MS = 12000;

function buildGroupItems(list) {
  if (!Array.isArray(list) || list.length === 0) return { error: '`contract_groups` deve ser uma lista com ao menos 1 grupo ({ id, rider_id }).' };
  if (list.length > MAX_CONTRACTS) return { error: `No máximo ${MAX_CONTRACTS} grupos por lote (recebidos ${list.length}). Divida em lotes menores.` };
  const items = [];
  for (const [index, raw] of list.entries()) {
    const prefix = `contract_groups[${index}]`;
    if (!raw || typeof raw !== 'object' || raw.id === undefined || raw.rider_id === undefined) {
      return { error: `\`${prefix}\` precisa de id e rider_id (rider_id vem de list_contract_readjustments, linha "· grupo").` };
    }
    const unknown = Object.keys(raw).find(k => !(k in GROUP_ITEM_RULES) && k !== 'subcontracts');
    if (unknown) return { error: `\`${prefix}.${unknown}\` não é aceito: no grupo, informe value, tax e os valores-hora em subcontracts.` };
    const r = pickFields(raw, GROUP_ITEM_RULES, `${prefix}.`);
    if (r.error) return r;
    const item = { ...r.body };
    if (raw.subcontracts !== undefined) {
      const subs = buildSubcontracts(raw.subcontracts, 'readjust', `${prefix}.subcontracts`);
      if (subs.error) return subs;
      item.contracts = subs.body;
    }
    items.push(item);
  }
  return { body: items };
}

function isNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * value/tax do grupo: com `fill`, o atual (numero) entra no lugar do ausente; senao vai para `missing`.
 * `tax: null` = grupo sem valor adicional (coluna com default 0, null so em legado) → 0. Sem permissao de ver
 * valores a API manda "--" (string), e ai continua faltando.
 */
function completeGroupTotals(out, rider, fill, missing) {
  for (const field of ['value', 'tax']) {
    if (out[field] !== undefined) continue;
    if (fill && field === 'tax' && rider?.tax === null) out.tax = 0;
    else if (fill && isNumber(rider?.[field])) out[field] = rider[field];
    else missing.push(field === 'value' ? 'value (crédito mensal)' : 'tax (valor adicional mensal)');
  }
}

/** Valores-hora de um subcontrato: completa com o atual (`fill`) ou registra o que falta. */
function completeHourValues(merged, current, { fill, listed, names, missing }) {
  for (const f of HOUR_VALUE_FIELDS) {
    if (merged[f] !== undefined) continue;
    if (fill && isNumber(current[f])) merged[f] = current[f];
    // Sem percentage, o ausente ja entra em "subcontratos ausentes" (uma linha so).
    else if (fill || listed) missing.push(`${f} de ${subcontractList([current.id], names)}`);
  }
}

/**
 * Completa um grupo com o aditivo lido. `fill` (com percentage) usa os valores atuais (a API aplica o
 * percentual sobre eles); sem ele, devolve a lista do que falta. @returns {{item: object, missing: string[]}}
 */
function completeGroup(item, rider, fill) {
  const missing = [];
  const out = { ...item };
  completeGroupTotals(out, rider, fill, missing);
  const names = namesOf(rider);
  const sent = new Map((out.contracts || []).map(c => [c.id, c]));
  const contracts = [];
  const absent = [];
  for (const current of subcontractsOf(rider)) {
    const listed = sent.has(current.id);
    if (!listed) absent.push(current.id);
    const merged = { ...(sent.get(current.id) || { id: current.id }) };
    completeHourValues(merged, current, { fill, listed, names, missing });
    contracts.push(merged);
    sent.delete(current.id);
  }
  // Subcontrato enviado que nao esta no aditivo: vai como veio (a API diz se nao e do grupo).
  contracts.push(...sent.values());
  if (!fill && absent.length > 0) missing.push(`subcontratos ausentes: ${subcontractList(absent, names)}`);
  out.contracts = contracts;
  return { item: out, missing };
}

/** Le o aditivo pendente de cada grupo e completa/valida. Lanca ValidationError (nada gravado) se faltar algo. */
async function completeGroups(api, items, fill) {
  const { results, pending } = await mapWithDeadline(items, async (item) => {
    const response = await api.getContractRider(item.id, item.rider_id, PRE_WRITE_READ_OPTIONS, 'contract-groups');
    if (response?.error) throw new Error(String(response.error));
    return response.data;
  }, { concurrency: GROUP_READ_CONCURRENCY, deadlineMs: GROUP_READ_DEADLINE_MS });
  const unread = [...pending.map(i => i.id), ...results.filter(r => !r.ok).map(r => r.item.id)];
  if (unread.length > 0) {
    throw new ValidationError(`Nada foi gravado: não foi possível ler o aditivo pendente dos grupos #${unread.join(', #')}.`,
      { hint: 'Confira id e rider_id em list_contract_readjustments (linha "· grupo") e tente de novo, se preciso com menos grupos por chamada.' });
  }
  const problems = [];
  const completed = results.map(r => {
    const { item, missing } = completeGroup(r.item, isObjectPayload(r.value) ? r.value : {}, fill);
    if (missing.length > 0) problems.push(`grupo #${item.id}: ${missing.join('; ')}`);
    return item;
  });
  if (problems.length > 0) {
    throw new ValidationError(`Nada foi gravado: falta informar ${problems.join(' | ')}.`, {
      hint: fill
        ? 'Sem a permissão de ver valores, informe os valores atuais em contract_groups.'
        : 'A API exige value, tax e todos os subcontratos ativos com os 3 valores-hora. Informe-os, ou envie percentage para o MCP completar com os valores atuais.'
    });
  }
  return completed;
}

/** Motivo de grupo nao reajustado, traduzido (objeto `{campo: [msgs]}` ou texto). */
function groupReason(error) {
  if (error === null || error === undefined || error === '') return '—';
  const detail = typeof error === 'object' ? error : { base: [String(error)] };
  const { lines } = translateDetail(detail, [], { label: '' });
  return lines.map(l => l.replace(/^• /, '').replaceAll('**', '')).join('; ') || '—';
}

function formatUnadjustedGroup(g, verbosity) {
  const name = escapeCell(g.name || '—');
  const client = typeof g.client === 'object' && g.client ? g.client.name : g.client;
  const error = escapeCell(groupReason(g.error));
  if (verbosity === 'compact') return `grupo #${g.id ?? '—'} ${name} | ${error}\n`;
  const clientPart = client ? ' · ' + escapeCell(String(client)) : '';
  return `- **${name}** (grupo #${g.id ?? '—'})${clientPart} — ${error}\n`;
}

/** Resumo unico de contratos e/ou grupos (usado quando ha grupos). `parts` = { contracts?, groups?, errors[] }. */
function formatCombined(parts, ctx, body) {
  const doneContracts = Array.isArray(parts.contracts?.contracts_readjusted) ? parts.contracts.contracts_readjusted : [];
  const failedContracts = Array.isArray(parts.contracts?.unadjusted_contracts) ? parts.contracts.unadjusted_contracts : [];
  const doneGroups = Array.isArray(parts.groups?.contract_groups_readjusted) ? parts.groups.contract_groups_readjusted : [];
  const failedGroups = Array.isArray(parts.groups?.unadjusted_contract_groups) ? parts.groups.unadjusted_contract_groups : [];
  const failed = [...failedContracts.map(c => ({ kind: 'contract', c })), ...failedGroups.map(c => ({ kind: 'group', c }))];
  const { verbosity, notice } = listVerbosity(ctx, failed.length);
  const done = doneContracts.length + doneGroups.length;
  const ids = (list) => list.map(c => '#' + c.id).join(', ') || 'nenhum';
  const head = [`## Reajuste em lote — ${done} reajustado(s), ${failed.length} não reajustado(s)`, ''];
  if (parts.contracts) head.push(`**Contratos reajustados (${doneContracts.length}):** ${ids(doneContracts)}`);
  if (parts.groups) {
    head.push(
      `**Grupos reajustados (${doneGroups.length}):** ${ids(doneGroups)}`,
      '*No grupo, crédito mensal e valor adicional valem para todos os subcontratos; o percentual também reajusta os valores-hora.*'
    );
  }
  head.push(...parts.errors, '');
  const failedText = renderUnpagedList({
    title: 'Não reajustados',
    items: failed,
    renderItem: (f) => (f.kind === 'group' ? formatUnadjustedGroup(f.c, verbosity) : formatUnadjusted(f.c, verbosity)),
    emptyMessage: '*Todos os itens do lote foram reajustados.*\n',
    noun: 'itens',
    tail: listTail(notice, verbosity)
  });
  const zero = body.contracts ? zeroValueWarning({ contracts: body.contracts }, doneContracts) : '';
  return `${head.join('\n')}\n${failedText}${zero}`;
}

/** Corpo de cada parte (contratos e/ou grupos), validado localmente. */
function buildParts(args) {
  if (args.contracts === undefined && args.contract_groups === undefined) {
    return { error: 'Informe `contracts` (contratos) e/ou `contract_groups` (grupos de contrato), com id e rider_id de cada um.' };
  }
  const top = pickFields(args, TOP_RULES);
  if (top.error) return top;
  const parts = {};
  if (args.contracts !== undefined) {
    const items = buildItems(args.contracts);
    if (items.error) return items;
    parts.contracts = { ...top.body, contracts: items.body };
  }
  if (args.contract_groups !== undefined) {
    const groups = buildGroupItems(args.contract_groups);
    if (groups.error) return groups;
    parts.groups = { ...top.body, contract_groups: groups.body };
  }
  return { body: parts };
}

/** Uma parte do lote: `{ data }` (sucesso) ou `{ error: texto, uncertain }` (erro ja traduzido; `uncertain` = timeout/rede). */
async function runPart(call, title) {
  let raw;
  const result = await runContractRequest(async () => (raw = await call()), { title, permissionHint: READJUST_PERMISSION_HINT, onSuccess: (response) => ({ data: response.data }) });
  if (result && 'data' in result && !result.content) return result;
  return { error: result.content[0].text, uncertain: isUncertainWrite(raw) };
}

/** Contratos (se houver) e grupos: `{ contracts?, groups?, errors[], failed[] }`, uma parte nao impede a outra. */
async function runBothParts(api, parts) {
  const out = { errors: [], failed: [] };
  if (parts.contracts) {
    const r = await runPart(() => api.readjustContracts(parts.contracts), 'Erro no reajuste em lote de contratos');
    if (r.error) {
      out.errors.push('', r.error);
      out.failed.push({ part: 'contratos', uncertain: r.uncertain });
    } else out.contracts = isObjectPayload(r.data) ? r.data : {};
  }
  const g = await runPart(() => api.readjustContractGroups(parts.groups), 'Erro no reajuste em lote de grupos de contrato');
  if (g.error) {
    out.errors.push('', g.error);
    out.failed.push({ part: 'grupos de contrato', uncertain: g.uncertain });
  } else out.groups = isObjectPayload(g.data) ? g.data : {};
  return out;
}

/** Aviso de falha parcial, no TOPO da resposta (modelo barato nao resume como "reajuste feito"). */
function partialFailureAlert(out) {
  const { part, uncertain } = out.failed[0];
  const okPart = out.contracts ? 'contratos' : 'grupos de contrato';
  const what = uncertain
    ? 'teve resultado INCERTO (a API não respondeu; pode ter gravado — confira em `list_contract_readjustments` antes de repetir)'
    : 'falhou (nada foi reajustado nela)';
  return `**⚠️ Reajuste PARCIAL: a parte de ${part} ${what}; só a parte de ${okPart} foi processada. Detalhes abaixo.**`;
}

async function execute(args, ctx) {
  const hint = 'Use list_contract_readjustments para obter id e rider_id dos contratos e grupos pendentes de reajuste.';
  const parts = bodyOrThrow(buildParts(args), hint);
  if (!parts.groups) {
    const body = parts.contracts;
    return runContractRequest(() => ctx.api.readjustContracts(body), {
      title: 'Erro no reajuste em lote de contratos',
      permissionHint: READJUST_PERMISSION_HINT,
      onSuccess: (response) => textResponse(formatResult(response.data, ctx, body))
    });
  }
  parts.groups.contract_groups = await completeGroups(ctx.api, parts.groups.contract_groups, parts.groups.percentage !== undefined);
  const out = await runBothParts(ctx.api, parts);
  if (!out.contracts && !out.groups) {
    return { content: [{ type: 'text', text: out.errors.filter(Boolean).join('\n\n') }], isError: true };
  }
  // Uma parte gravou: nao e erro da tool (isError so quando tudo falhou); o aviso abre a resposta.
  const text = formatCombined(out, ctx, parts.contracts || {});
  return textResponse(out.failed.length > 0 ? `${partialFailureAlert(out)}\n\n${text}` : text);
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro no reajuste em lote', execute), MAX_CONTRACTS, unadjustedReason, completeGroup, groupReason };
