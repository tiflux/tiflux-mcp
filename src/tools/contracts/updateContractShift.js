/**
 * Slice: update_contract_shift — altera um deslocamento de contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: PUT /contracts/{contract_id}/shifts/{id} (via api.updateContractShift)
 * → 200. Campos `name`, `value`, `qtd_per_period`, todos opcionais. Exige SO a
 * permissao "Gerenciar deslocamentos" (espelha o portal). Deslocamento na
 * lixeira (excluido) responde 404.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, ownerScope } = require('../_shared/contractWriteErrors');
const { pickFields } = require('./contractBody');
const { SHIFT_RULES, SHIFT_422, formatShiftSaved } = require('./createContractShift');

/** 403 de alterar/excluir deslocamento: so "Gerenciar deslocamentos" vale. */
const SHIFT_MANAGE_PERMISSION_HINT =
  '*Alterar ou excluir deslocamento exige a permissão **"Gerenciar deslocamentos"** (só "Gerenciar contratos" não basta), + Licença Tickets. Peça a permissão a um administrador ou faça pelo portal com um usuário que a tenha.*';

/** `owner` = ID do contrato ou owner de resolveContractOwner. */
function shiftNotFoundHint(shiftId, owner) {
  const isGroup = typeof owner === 'object' && owner.isGroup;
  const label = typeof owner === 'object' ? owner.label : `contrato #${owner}`;
  return `*O deslocamento #${shiftId} não existe no ${label} ou já foi excluído (vai para a lixeira e não aceita mais alteração). Confira os deslocamentos ativos em \`${isGroup ? 'get_contract_group' : 'get_contract'}\`.*`;
}

const schema = {
  name: 'update_contract_shift',
  description: 'Alterar um deslocamento de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API): nome, valor por deslocamento excedente e/ou quantidade inclusa por período (só os campos informados). O ID aparece em get_contract ("Deslocamentos ativos", número após "#"). Deslocamento já excluído não pode ser alterado. Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Requer a permissão "Gerenciar deslocamentos" (só "Gerenciar contratos" não basta) + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      shift_id: { type: 'number', description: 'ID do deslocamento (get_contract). Inteiro positivo, obrigatório.' },
      name: { type: 'string', description: 'Novo nome (único entre os deslocamentos ativos do cliente).' },
      value: { type: 'number', description: 'Valor por deslocamento excedente (≥ 0).' },
      qtd_per_period: { type: 'number', description: 'Quantidade inclusa por período (inteiro ≥ 0).' }
    },
    required: ['shift_id']
  }
};

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const shiftId = requirePositiveIdField(args, 'shift_id');
  const body = bodyOrThrow(pickFields(args, SHIFT_RULES));
  if (Object.keys(body).length === 0) bodyOrThrow({ error: 'Nenhum campo para alterar. Informe name, value e/ou qtd_per_period.' });
  return runContractRequest(() => ctx.api.updateContractShift(owner.ownerId, shiftId, body, ...ownerArgs(owner)), {
    title: `Erro ao alterar o deslocamento #${shiftId} do ${owner.label}`,
    ...ownerScope(owner), specific: SHIFT_422,
    permissionHint: SHIFT_MANAGE_PERMISSION_HINT,
    notFoundHint: shiftNotFoundHint(shiftId, owner),
    onSuccess: (response) => textResponse(formatShiftSaved(`Deslocamento #${shiftId} atualizado`, owner, response.data))
  });
}

module.exports = {
  name: schema.name, schema,
  execute: withValidationResponse('Erro ao alterar deslocamento', execute),
  SHIFT_MANAGE_PERMISSION_HINT, shiftNotFoundHint
};
