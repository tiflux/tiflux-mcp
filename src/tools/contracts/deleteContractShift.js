/**
 * Slice: delete_contract_shift — exclui (soft delete) um deslocamento de contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: DELETE /contracts/{contract_id}/shifts/{id} (via api.deleteContractShift) → 204.
 * O deslocamento vai para a lixeira: apontamentos ja feitos o mantem, e
 * PUT/DELETE nele depois dao 404. Exige SO "Gerenciar deslocamentos".
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, ownerScope } = require('../_shared/contractWriteErrors');
const { SHIFT_MANAGE_PERMISSION_HINT, shiftNotFoundHint } = require('./updateContractShift');

const schema = {
  name: 'delete_contract_shift',
  description: 'Excluir um deslocamento de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). ATENÇÃO — confirme com o usuário antes de chamar. É exclusão lógica: o deslocamento vai para a lixeira, os apontamentos já feitos continuam com ele, e ele não aceita mais alteração. O ID aparece em get_contract ("Deslocamentos ativos", número após "#"). Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Requer a permissão "Gerenciar deslocamentos" (só "Gerenciar contratos" não basta) + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      shift_id: { type: 'number', description: 'ID do deslocamento (get_contract). Inteiro positivo, obrigatório.' }
    },
    required: ['shift_id']
  }
};

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const shiftId = requirePositiveIdField(args, 'shift_id');
  return runContractRequest(() => ctx.api.deleteContractShift(owner.ownerId, shiftId, ...ownerArgs(owner)), {
    title: `Erro ao excluir o deslocamento #${shiftId} do ${owner.label}`,
    ...ownerScope(owner),
    permissionHint: SHIFT_MANAGE_PERMISSION_HINT,
    notFoundHint: shiftNotFoundHint(shiftId, owner),
    onSuccess: () => textResponse(
      `**✅ Deslocamento #${shiftId} excluído do ${owner.label}**\n\n` +
      '*Exclusão lógica: os apontamentos já feitos continuam com o deslocamento; ele não aceita mais alteração.*'
    )
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao excluir deslocamento', execute) };
