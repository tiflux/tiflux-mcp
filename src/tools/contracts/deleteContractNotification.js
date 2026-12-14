/**
 * Slice: delete_contract_notification — exclui um aviso de vencimento/reajuste
 * de contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: DELETE /contracts/{contract_id}/notifications/{id} (via
 * api.deleteContractNotification) → 204.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField } = require('../_shared/contractShared');
const { runContractRequest } = require('../_shared/contractWriteErrors');

const schema = {
  name: 'delete_contract_notification',
  description: 'Excluir um aviso por e-mail de vencimento/reajuste de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). ATENÇÃO — confirme com o usuário antes de chamar: o e-mail deixa de receber os avisos. O ID do aviso aparece em get_contract ("Avisos de vencimento e reajuste", número após "#"). Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      notification_id: { type: 'number', description: 'ID do aviso (get_contract). Inteiro positivo, obrigatório.' }
    },
    required: ['contract_id', 'notification_id']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const notificationId = requirePositiveIdField(args, 'notification_id');
  return runContractRequest(() => ctx.api.deleteContractNotification(contractId, notificationId), {
    title: `Erro ao excluir o aviso #${notificationId} do contrato #${contractId}`,
    contractId,
    notFoundHint: `*O aviso #${notificationId} não existe no contrato #${contractId} (ou o contrato não existe/é de outra organização). Confira os avisos em \`get_contract\`.*`,
    onSuccess: () => textResponse(`**✅ Aviso #${notificationId} excluído do contrato #${contractId}**`)
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao excluir aviso de contrato', execute) };
