/**
 * Itens do aditivo de contrato SaaS/Produto (modalidade 4, `recurrent`) — spec
 * 2026-12-09-contratos-saas-produto-itens-do-aditivo.
 *
 * O aditivo SaaS/Produto nao tem valor digitado: tem uma lista de itens (nome,
 * quantidade, valor unitario) e o valor do aditivo e a soma de qtd × unitario.
 * Aqui ficam, num lugar so, para as 5 escritas e os 3 formatters de leitura:
 *
 * - `buildRiderItems`: allow-list + validacao de forma dos itens (a API responde
 *   422 nos mesmos casos; cada regra local corta uma ida e volta).
 * - `riderItemsSchema`: schema JSON do parametro `items`.
 * - `formatRiderItemLine` / `formatRiderItemsBlock`: linha do item (nunca numerada,
 *   para nao casar `LIST_ITEM_HEADING` do Prisma) e bloco com teto proprio.
 * - `findOmittedItems` / `assertNoSilentRemoval`: guarda D1 — na edicao, a API
 *   REMOVE o item gravado que nao vier na lista; o MCP so deixa remover quando o
 *   ID esta em `remove_item_ids`.
 * - `changedFieldsLabel` / `itemChangedSuffix`: `changed_fields` traduzido. A API
 *   grava os campos que mudaram NO ADITIVO ANTERIOR (que vira historico), entao o
 *   rotulo e "mudou no aditivo seguinte".
 *
 * Valores vem "--" sem a permissao "Visualizar valores dos tickets": tratados
 * como valor oculto (texto cru), nunca como numero.
 */

const { currencyBRL } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { ValidationError } = require('../_shared/validators');
const { toolErrorResponse } = require('../_shared/errors');
const { contractWriteErrorResponse } = require('../_shared/contractWriteErrors');
const { checkValue } = require('./contractBody');

const MAX_INT4 = 2147483647;
const ITEM_NAME_MAX = 255;
const ITEM_VALUE_DECIMALS = 4;
const ITEM_NAME_DISPLAY_MAX = 80;
const ITEMS_BUDGET = 6000;
const FLOAT_NOISE = 1e-9;

const ITEM_EXAMPLE = '{"name":"Licença Pro","qtd":10,"value":30}';

const ITEMS_NOT_SAAS_MESSAGE = '`items` só vale em contratos SaaS/Produto, e este aditivo não tem itens (não é dessa modalidade).';
const ITEMS_NOT_SAAS_HINT = 'Nas outras modalidades, use `value` e os campos da modalidade (veja a descrição da tool).';

/**
 * Aviso para a resposta de sucesso das rotas de aditivo: a API ignora `items` em
 * silencio fora de SaaS/Produto. '' quando `items` nao foi enviado ou voltou na resposta.
 */
function ignoredItemsWarning(sentItems, rider) {
  if (!Array.isArray(sentItems) || Array.isArray(rider?.items)) return '';
  return `\n\n⚠️ **Atenção:** a lista \`items\` foi ignorada pela API: ${ITEMS_NOT_SAAS_MESSAGE} Os demais campos enviados foram gravados.`;
}

function isAbsent(v) {
  return v === undefined || v === null;
}

/** Casas decimais de um numero (ou texto numerico), inclusive em notacao cientifica. */
function decimalPlaces(n) {
  const text = String(n).trim().toLowerCase();
  const [mantissa, exp] = text.split('e');
  const decimals = (mantissa.split('.')[1] || '').length;
  return Math.max(0, decimals - (Number(exp) || 0));
}

function checkItemId(raw, label) {
  const r = checkValue(raw, { type: 'int', min: 1, max: MAX_INT4 }, label);
  return r.error ? { error: `\`${label}\` deve ser um número inteiro positivo.` } : r;
}

function checkItemQtd(raw, label) {
  const r = checkValue(raw, { type: 'int', min: 0, max: MAX_INT4 }, label);
  if (!r.error) return r;
  return { error: `\`${label}\` deve ser um número inteiro de 0 a ${MAX_INT4} (recebido ${JSON.stringify(raw ?? null)}).` };
}

function checkItemValue(raw, label) {
  if (isAbsent(raw)) return { error: `\`${label}\` (valor unitário) é obrigatório.` };
  const r = checkValue(raw, { type: 'number', min: 0 }, label);
  if (r.error) return r;
  if (decimalPlaces(raw) > ITEM_VALUE_DECIMALS) {
    // Ruido de ponto flutuante (29.99 * 1.1 = 32.989000000000004) arredonda; casa a mais de verdade recusa.
    const rounded = Math.round(r.value * 10 ** ITEM_VALUE_DECIMALS) / 10 ** ITEM_VALUE_DECIMALS;
    if (Math.abs(r.value - rounded) < FLOAT_NOISE) return { value: rounded };
    return { error: `\`${label}\` aceita até ${ITEM_VALUE_DECIMALS} casas decimais (recebido ${raw}).` };
  }
  return r;
}

function checkItemName(raw, label) {
  if (isAbsent(raw)) return { error: `\`${label}\` não pode ser vazio.` };
  return checkValue(raw, { type: 'string', trim: true, nonBlank: true, maxLength: ITEM_NAME_MAX }, label);
}

function itemShapeError(label, withName) {
  const example = withName ? ITEM_EXAMPLE : '{"id":881,"qtd":10,"value":30}';
  return { error: `\`${label}\` deve ser um objeto ${example}.` };
}

/** `id` do item (opcional, ou obrigatorio com `requireId`), sem repetir na lista. */
function pickItemId(raw, label, requireId, seen) {
  if (isAbsent(raw.id)) {
    return requireId
      ? { error: `\`${label}.id\` é obrigatório: envie o id de cada item do último aditivo (list_contract_readjustments mostra "#id" em cada item).` }
      : {};
  }
  const id = checkItemId(raw.id, `${label}.id`);
  if (id.error) return id;
  if (seen.ids.has(id.value)) return { error: `\`${label}.id\` repete o item #${id.value}: cada item entra uma vez só na lista.` };
  seen.ids.add(id.value);
  return id;
}

/** `name` do item, sem repetir (sem diferenciar maiusculas nem espacos nas pontas). */
function pickItemName(raw, label, seen) {
  const name = checkItemName(raw.name, `${label}.name`);
  if (name.error) return name;
  const key = name.value.toLowerCase();
  const previous = seen.names.get(key);
  if (previous !== undefined) {
    return { error: `Os itens "${previous}" e "${raw.name}" têm o mesmo nome; a API não aceita nome repetido no aditivo.` };
  }
  seen.names.set(key, raw.name);
  return name;
}

/** Valida um item; `seen` acumula ids e nomes para as regras de repeticao. */
function buildItem(raw, label, { requireId, withName }, seen) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return itemShapeError(label, withName);
  const item = {};
  const id = pickItemId(raw, label, requireId, seen);
  if (id.error) return id;
  if (id.value !== undefined) item.id = id.value;
  if (withName) {
    const name = pickItemName(raw, label, seen);
    if (name.error) return name;
    item.name = name.value;
  }
  const qtd = checkItemQtd(raw.qtd, `${label}.qtd`);
  if (qtd.error) return qtd;
  item.qtd = qtd.value;
  const value = checkItemValue(raw.value, `${label}.value`);
  if (value.error) return value;
  item.value = value.value;
  return { item };
}

/**
 * Lista de itens do aditivo → body da API (so `id`, `name`, `qtd`, `value`).
 *
 * @param {*} list - valor recebido no argumento
 * @param {object} [opts]
 * @param {string} [opts.prefix='items'] - nome do campo nas mensagens (ex.: 'rider.items', 'contracts[0].items')
 * @param {boolean} [opts.requireId=false] - todo item precisa de `id` (reajuste)
 * @param {boolean} [opts.withName=true] - `name` obrigatorio e enviado (false no reajuste: o nome vem do ultimo aditivo)
 * @returns {{body: object[]}|{error: string}}
 */
function buildRiderItems(list, { prefix = 'items', requireId = false, withName = true } = {}) {
  if (!Array.isArray(list) || list.length === 0) {
    return { error: `\`${prefix}\` precisa de ao menos 1 item (nome, quantidade e valor unitário), ex.: [${ITEM_EXAMPLE}].` };
  }
  const seen = { ids: new Set(), names: new Map() };
  const body = [];
  for (const [index, raw] of list.entries()) {
    const r = buildItem(raw, `${prefix}[${index}]`, { requireId, withName }, seen);
    if (r.error) return r;
    body.push(r.item);
  }
  return { body };
}

/** `remove_item_ids` → lista de inteiros positivos sem repetir. */
function buildRemoveItemIds(raw, hasItems, itemsLabel = 'items') {
  if (raw === undefined) return { body: [] };
  if (!hasItems) return { error: `\`remove_item_ids\` só vale junto com \`${itemsLabel}\` (a lista completa dos itens que ficam no aditivo).` };
  if (!Array.isArray(raw)) return { error: '`remove_item_ids` deve ser uma lista de IDs de item, ex.: [881, 882].' };
  const ids = [];
  for (const [index, value] of raw.entries()) {
    const r = checkItemId(value, `remove_item_ids[${index}]`);
    if (r.error) return r;
    if (!ids.includes(r.value)) ids.push(r.value);
  }
  return { body: ids };
}

/** Schema JSON do parametro de itens. */
function riderItemsSchema(description, { withName = true, requireId = false } = {}) {
  const properties = {
    id: {
      type: 'number',
      description: requireId
        ? 'ID do item no último aditivo (o "#id" de list_contract_readjustments). Obrigatório.'
        : 'ID do item já gravado (o "#id" mostrado em get_contract / get_contract_rider). Com id, o item é mantido/atualizado; sem id, é criado.'
    }
  };
  if (withName) properties.name = { type: 'string', description: 'Nome do item (até 255 caracteres; não repete no aditivo, sem diferenciar maiúsculas).' };
  properties.qtd = { type: 'number', description: 'Quantidade (inteiro, 0 ou mais).' };
  properties.value = { type: 'number', description: 'Valor unitário em R$ (≥ 0, até 4 casas decimais).' };
  const required = [...(requireId ? ['id'] : []), ...(withName ? ['name'] : []), 'qtd', 'value'];
  return { type: 'array', description, items: { type: 'object', properties, required } };
}

/** Schema de `remove_item_ids`. */
function removeItemIdsSchema() {
  return {
    type: 'array',
    items: { type: 'number' },
    description: 'IDs dos itens gravados que você quer REMOVER do aditivo (confirme com o usuário). Sem isso, se a lista `items` deixar de fora algum item gravado, o MCP não grava e lista os itens que seriam removidos.'
  };
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

/** Valor unitario: ate 4 casas (o reajuste exige o unitario exato), minimo 2. "--" sai cru. */
function unitBRL(value) {
  const num = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof num !== 'number' || !Number.isFinite(num) || decimalPlaces(num) <= 2) return currencyBRL(value);
  const [intPart, rawDec] = num.toFixed(ITEM_VALUE_DECIMALS).split('.');
  const decPart = rawDec.endsWith('0') ? rawDec.slice(0, -1) : rawDec;
  // Parte inteira com o separador de milhar do currencyBRL ("R$ 1.234,00" sem o ",00").
  return `${currencyBRL(Number(intPart)).slice(0, -3)},${decPart}`;
}

/** Total do item: `total_value` da API ou, ausente, qtd × unitario (quando os dois sao numeros). */
function itemTotal(item) {
  if (!isAbsent(item.total_value)) return currencyBRL(item.total_value);
  const qtd = Number(item.qtd);
  const value = Number(item.value);
  if (isAbsent(item.qtd) || isAbsent(item.value) || !Number.isFinite(qtd) || !Number.isFinite(value)) return currencyBRL(item.value);
  return currencyBRL(qtd * value);
}

function displayName(name) {
  const text = isAbsent(name) || name === '' ? '—' : escapeCell(String(name)).replace(/\s+/g, ' ');
  return text.length > ITEM_NAME_DISPLAY_MAX ? `${text.slice(0, ITEM_NAME_DISPLAY_MAX)}...` : text;
}

// Chaves gravadas pelo portal (aditivo editado) e pela API (expiration_date, item_removed).
const CHANGED_FIELD_LABELS = {
  value: 'valor',
  due_day: 'dia de vencimento',
  cancel_date: 'fim da vigência',
  start_date: 'início',
  duration: 'ciclo de reajuste',
  expiration: 'vigência do contrato',
  expiration_date: 'vencimento do contrato',
  tax: 'valor adicional mensal',
  description: 'descrição',
  max_equipments: 'limite de equipamentos',
  additional_equipment_value: 'valor do equipamento adicional',
  external_value: 'valor da hora externa',
  internal_value: 'valor da hora interna',
  remote_value: 'valor da hora remota',
  qtd_hours: 'horas por ciclo de fechamento',
  surplus_hour_value: 'valor da hora excedente',
  accumulation_cycle: 'ciclo de acúmulo de horas',
  qtd_tickets: 'franquia de atendimentos',
  surplus_ticket_value: 'valor do atendimento excedente',
  qtd: 'quantidade',
  item_removed: 'item removido'
};

/** Rotulo pt-BR de um campo de `changed_fields`; chave desconhecida sai crua. */
function changedFieldLabel(field) {
  const key = String(field);
  return CHANGED_FIELD_LABELS[key] || key;
}

/** `changed_fields` do aditivo → "valor, dia de vencimento" ('' se vazio/ausente). */
function changedFieldsLabel(list) {
  if (!Array.isArray(list) || list.length === 0) return '';
  return list.map(f => escapeCell(changedFieldLabel(f))).join(', ');
}

function joinWithE(parts) {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} e ${parts.at(-1)}`;
}

/** Sufixo da linha do item a partir do `changed_fields` do item (gravado no aditivo anterior). */
function itemChangedSuffix(list) {
  if (!Array.isArray(list) || list.length === 0) return '';
  if (list.includes('item_removed')) return ' · removido no aditivo seguinte';
  const labels = list.map(changedFieldLabel);
  return ` · no aditivo seguinte: ${joinWithE(labels)} ${labels.length > 1 ? 'mudaram' : 'mudou'}`;
}

/**
 * Linha do item: `- Licença Pro (#881) · qtd 12 · unitário R$ 30,00 · total R$ 360,00`.
 * Nunca numerada (contrato de texto com o Prisma). Termina com '\n'.
 */
function formatRiderItemLine(item, { indent = '' } = {}) {
  const i = item && typeof item === 'object' ? item : {};
  const id = isAbsent(i.id) ? '' : ` (#${i.id})`;
  return `${indent}- ${displayName(i.name)}${id} · qtd ${i.qtd ?? '—'} · unitário ${unitBRL(i.value)} · total ${itemTotal(i)}${itemChangedSuffix(i.changed_fields)}\n`;
}

/** Linhas com teto `ITEMS_BUDGET`; o excesso vira "(+N itens não exibidos; ...)". */
function boundedLines(lines, indent) {
  let used = 0;
  let shown = 0;
  while (shown < lines.length && (shown === 0 || used + lines[shown].length <= ITEMS_BUDGET)) {
    used += lines[shown].length;
    shown++;
  }
  const rest = lines.length - shown;
  if (rest === 0) return lines.join('');
  const noun = rest === 1 ? 'item não exibido' : 'itens não exibidos';
  const more = `${indent}(+${rest} ${noun}; o total do aditivo já considera todos)\n`;
  return `${lines.slice(0, shown).join('')}${more}`;
}

/**
 * Bloco de itens com teto. '' quando nao ha itens.
 * @param {object[]} items
 * @param {object} [opts]
 * @param {string} [opts.title='**Itens:**'] - linha de titulo
 * @param {string} [opts.indent=''] - recuo das linhas de item
 */
function formatRiderItemsBlock(items, { title = '**Itens:**', indent = '' } = {}) {
  if (!Array.isArray(items) || items.length === 0) return '';
  const lines = items.map(i => formatRiderItemLine(i, { indent }));
  return `${title}\n${boundedLines(lines, indent)}`;
}

// ---------------------------------------------------------------------------
// Guarda D1: remocao por omissao
// ---------------------------------------------------------------------------

/**
 * Itens gravados que a API removeria (fora da lista enviada e fora de `removeIds`)
 * e IDs de `removeIds` que nao estao no aditivo.
 *
 * @param {object[]} stored - itens gravados (`{id, name, qtd, value}`)
 * @param {object[]} sent - itens do pedido (ja validados)
 * @param {number[]} removeIds - `remove_item_ids`
 * @returns {{omitted: object[], unknownRemoveIds: number[], conflictingIds: number[]}}
 */
function findOmittedItems(stored, sent, removeIds = []) {
  // Item gravado sem id nao pode ser citado em `items` nem em `remove_item_ids`: fora da guarda
  // (senao ela nunca seria satisfeita).
  const storedList = (Array.isArray(stored) ? stored : []).filter(i => !isAbsent(i?.id));
  const sentIds = new Set((sent || []).filter(i => !isAbsent(i.id)).map(i => Number(i.id)));
  const remove = new Set((removeIds || []).map(Number));
  const storedIds = new Set(storedList.map(i => Number(i.id)));
  return {
    omitted: storedList.filter(i => !sentIds.has(Number(i.id)) && !remove.has(Number(i.id))),
    unknownRemoveIds: [...remove].filter(id => !storedIds.has(id)),
    conflictingIds: [...remove].filter(id => sentIds.has(id))
  };
}

function omittedLine(i) {
  return `- #${i.id ?? '—'} ${displayName(i.name)} · qtd ${i.qtd ?? '—'} · unitário ${unitBRL(i.value)}\n`;
}

/**
 * Lanca `ValidationError` (nada e gravado) quando a lista deixaria a API remover
 * item sem `remove_item_ids`, ou quando `remove_item_ids` nao confere com o aditivo.
 */
function assertNoSilentRemoval(stored, sent, removeIds) {
  const { omitted, unknownRemoveIds, conflictingIds } = findOmittedItems(stored, sent, removeIds);
  if (unknownRemoveIds.length > 0) {
    const list = unknownRemoveIds.map(id => `#${id}`).join(', ');
    const what = unknownRemoveIds.length === 1 ? 'o item' : 'os itens';
    const verb = unknownRemoveIds.length === 1 ? 'não está' : 'não estão';
    throw new ValidationError(`Nada foi gravado: ${what} ${list} ${verb} no aditivo atual.`,
      { hint: 'Use em `remove_item_ids` só IDs de item do aditivo atual (get_contract_rider ou get_contract mostram "#id" em cada item).' });
  }
  if (conflictingIds.length > 0) {
    const list = conflictingIds.map(id => `#${id}`).join(', ');
    throw new ValidationError(`Nada foi gravado: ${list} está em \`items\` e em \`remove_item_ids\` ao mesmo tempo.`,
      { hint: 'Para manter o item, tire o ID de `remove_item_ids`; para remover, tire o item de `items`.' });
  }
  if (omitted.length === 0) return;
  const noun = omitted.length === 1 ? '1 item' : `${omitted.length} itens`;
  const ids = omitted.map(i => i.id).join(', ');
  const message = `⚠️ Nada foi gravado. A lista de itens não traz ${noun} do aditivo atual, e a API ${omitted.length === 1 ? 'o removeria' : 'os removeria'}:\n` +
    boundedLines(omitted.map(omittedLine), '') +
    `Para manter, reenvie ${omitted.length === 1 ? 'esse item' : 'esses itens'} com o id. Para remover, informe remove_item_ids: [${ids}].`;
  throw new ValidationError(message, { hint: 'Confirme com o usuário antes de remover item de cobrança.' });
}

/**
 * Guarda D1 completa: le o aditivo atual (`read()`), extrai os itens gravados
 * (`pickStored(data)`) e recusa sem gravar a lista que removeria item fora de
 * `removeIds`. Devolve a resposta de erro da leitura, ou `null` para seguir.
 * A recusa da guarda sobe como `ValidationError` ("Problema / Como resolver").
 *
 * @param {object} p
 * @param {Function} p.read - `() => Promise<response>` (GET do aditivo/contrato)
 * @param {Function} p.pickStored - `(data) => itens gravados`
 * @param {object[]} p.sent - itens do pedido (validados)
 * @param {number[]} p.removeIds - `remove_item_ids` (validados)
 * @param {object} p.errorOpts - opcoes de `contractWriteErrorResponse` (title, contractId, notFoundHint)
 */
async function guardItemRemoval({ read, pickStored, sent, removeIds, errorOpts }) {
  let response;
  try {
    response = await read();
  } catch (error) {
    return toolErrorResponse(`${errorOpts.title}: não foi possível ler os itens atuais (nada foi gravado)`, error);
  }
  if (response?.error) {
    return contractWriteErrorResponse(response, { ...errorOpts, write: false, title: `${errorOpts.title}: não foi possível ler os itens atuais (nada foi gravado)` });
  }
  const data = response?.data && typeof response.data === 'object' ? response.data : {};
  const stored = pickStored(data);
  // Aditivo sem a lista `items` nao e SaaS/Produto: nas rotas de aditivo a API ignora `items`
  // em silencio (200 sem mudar nada; validacao viva 2026-12-09), entao a recusa e local.
  if (!Array.isArray(stored)) throw new ValidationError(`Nada foi gravado: ${ITEMS_NOT_SAAS_MESSAGE}`, { hint: ITEMS_NOT_SAAS_HINT });
  assertNoSilentRemoval(stored, sent, removeIds);
  return null;
}

module.exports = {
  MAX_INT4,
  ITEM_NAME_MAX,
  ITEM_VALUE_DECIMALS,
  ITEMS_BUDGET,
  ITEM_EXAMPLE,
  buildRiderItems,
  buildRemoveItemIds,
  riderItemsSchema,
  removeItemIdsSchema,
  unitBRL,
  changedFieldLabel,
  changedFieldsLabel,
  itemChangedSuffix,
  formatRiderItemLine,
  formatRiderItemsBlock,
  findOmittedItems,
  assertNoSilentRemoval,
  guardItemRemoval,
  ignoredItemsWarning
};
