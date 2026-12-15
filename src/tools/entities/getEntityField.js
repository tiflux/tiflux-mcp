/**
 * Slice: get_entity_field — detalhe de um subcampo (entity_field) de um campo personalizado.
 *
 * Endpoint: GET /entities/{entity_id}/fields/{id} (via api.getEntityField).
 * `Entities::FieldBlueprint` view `:show` traz so id, name, field_type, required, index
 * (sem as opcoes). `index` comeca em 0; sai como posicao 1-based ("1º"). Para single_select/checkbox o slice busca a 1a pagina de opcoes
 * (GET /entity_fields/{id}/options, ate 200) e as lista via appendWithinBudget; se a
 * busca de opcoes falhar, o detalhe sai assim mesmo com aviso.
 */

const { textResponse } = require('../_shared/response');
const { apiFailureResponse, withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { appendWithinBudget } = require('../_shared/format');
const { FIELD_TYPES_WITH_OPTIONS } = require('../_shared/entityFields');
const { requirePathIdField, ID_PARAM_HINTS } = require('../_shared/validators');

const OPTIONS_PAGE = 200;

const schema = {
  name: 'get_entity_field',
  description: 'Ver o detalhe de um subcampo (entity_field) de um campo personalizado: nome, tipo (text, single_select, checkbox, date...), se é obrigatório, a posição na tela (1º = primeiro subcampo do formulário) e, para single_select/checkbox, as opções com seus IDs. Complementa list_entity_fields (que lista os subcampos de um campo personalizado). IDs: entity_id em list_entities; id em list_entity_fields.',
  inputSchema: {
    type: 'object',
    properties: {
      entity_id: { type: 'number', description: 'ID do campo personalizado (list_entities). Obrigatório.' },
      id: { type: 'number', description: 'ID do subcampo (list_entity_fields com o entity_id). Obrigatório.' }
    },
    required: ['entity_id', 'id']
  }
};

/** `index` da API comeca em 0 (`EntityField#update_index_nil`); na tela, 1 = primeiro subcampo. */
function screenPosition(index) {
  return Number.isInteger(index) && index >= 0 ? `${index + 1}º` : '—';
}

function yesNo(value) {
  if (value === undefined || value === null) return '—';
  return value ? 'Sim' : 'Não';
}

/**
 * @param {object} field - { id, name, field_type, required, index }
 * @param {number|string} entityId
 * @param {{options?: Array, total?: number, failed?: boolean}} [opts]
 */
function format(field, entityId, { options, total, failed } = {}) {
  const f = field && typeof field === 'object' ? field : {};
  let text = `**Subcampo #${f.id ?? '—'}: ${f.name ?? '—'}** (campo personalizado #${entityId})\n\n`;
  text += `**Tipo:** ${f.field_type ?? '—'}\n`;
  text += `**Obrigatório:** ${yesNo(f.required)}\n`;
  text += `**Posição na tela:** ${screenPosition(f.index)}\n`;

  if (!FIELD_TYPES_WITH_OPTIONS.has(f.field_type)) return text;

  if (failed) {
    return `${text}\n*Não consegui carregar as opções agora: use list_entity_field_options com entity_field_id ${f.id}.*\n`;
  }
  const list = Array.isArray(options) ? options : [];
  if (list.length === 0) return `${text}\n**Opções:** nenhuma cadastrada.\n`;

  const countLabel = total !== undefined && total !== null && total !== list.length ? `${list.length} de ${total}` : `${list.length}`;
  const parts = list.map(o => `- ${o.value ?? '—'} (opção #${o.id ?? '—'})${o.null_option ? ' · opção nula' : ''}\n`);
  const fit = appendWithinBudget(parts, { offset: 1, limit: OPTIONS_PAGE, unit: 'opções', total, maxChars: 30000 });
  text += `\n**Opções (${countLabel}):**\n${fit.text}`;
  const more = typeof total === 'number' ? total > list.length : list.length >= OPTIONS_PAGE;
  if (more) {
    text += `\n*Há mais opções: use list_entity_field_options com entity_field_id ${f.id} e offset 2.*\n`;
  }
  return text;
}

async function execute(args, { api }) {
  const entityId = requirePathIdField(args, 'entity_id', { hint: ID_PARAM_HINTS.entity.replace('Informe id', 'Informe entity_id') });
  const id = requirePathIdField(args, 'id', { hint: ID_PARAM_HINTS.entity_field });

  try {
    const response = await api.getEntityField(entityId, id);
    if (response.error) {
      const tail = Number(response.status) === 404
        ? `*O campo personalizado #${entityId} não existe ou o subcampo #${id} não pertence a ele: confira com list_entity_fields.*`
        : '*Confira os IDs e se você tem permissão de gerenciar campos personalizados.*';
      return apiFailureResponse(`**❌ Erro ao buscar subcampo #${id} do campo personalizado #${entityId}**`, response, tail);
    }

    const field = response.data && typeof response.data === 'object' ? response.data : {};
    if (!FIELD_TYPES_WITH_OPTIONS.has(field.field_type)) return textResponse(format(field, entityId));

    // field.id vem da resposta e vira path param: so inteiro positivo; senao, o id ja validado.
    const optionsFieldId = Number.isSafeInteger(field.id) && field.id > 0 ? field.id : id;
    const opts = await api.listEntityFieldOptions(optionsFieldId, { limit: OPTIONS_PAGE, offset: 1 });
    if (opts.error) return textResponse(format(field, entityId, { failed: true }));
    return textResponse(format(field, entityId, { options: opts.data || [], total: opts.total }));
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar subcampo #${id} do campo personalizado #${entityId}`, error);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar subcampo', execute), format };
