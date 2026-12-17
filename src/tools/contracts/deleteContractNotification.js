/**
 * Slice: delete_contract_notification — exclui um aviso de vencimento/reajuste
 * de contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: DELETE /contracts/{contract_id}/notifications/{id} (via
 * api.deleteContractNotification) → 204.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, ownerScope } = require('../_shared/contractWriteErrors');

const schema = {
  name: 'delete_contract_notification',
  description: 'Excluir um aviso por e-mail de vencimento/reajuste de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). ATENÇÃO — confirme com o usuário antes de chamar: o e-mail deixa de receber os avisos. O ID do aviso aparece em get_contract ("Avisos de vencimento e reajuste", número após "#"). Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      notification_id: { type: 'number', description: 'ID do aviso (get_contract). Inteiro positivo, obrigatório.' }
    },
    required: ['notification_id']
  }
};

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const notificationId = requirePositiveIdField(args, 'notification_id');
  return runContractRequest(() => ctx.api.deleteContractNotification(owner.ownerId, notificationId, ...ownerArgs(owner)), {
    title: `Erro ao excluir o aviso #${notificationId} do ${owner.label}`,
    ...ownerScope(owner),
    notFoundHint: `*O aviso #${notificationId} não existe no ${owner.label} (ou o ${owner.isGroup ? 'grupo' : 'contrato'} não existe/é de outra organização). Confira os avisos em \`${owner.isGroup ? 'get_contract_group' : 'get_contract'}\`.*`,
    onSuccess: () => textResponse(`**✅ Aviso #${notificationId} excluído do ${owner.label}**`)
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao excluir aviso de contrato', execute) };
