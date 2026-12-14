/**
 * Slice: delete_contract_file — exclui um arquivo anexado a um contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: DELETE /contracts/{contract_id}/files/{id} (via api.deleteContractFile) → 204.
 * 404 arquivo inexistente; 422 contrato inativo. Arquivo nao tem bloqueio por
 * contrato cancelado (segue o backend do portal).
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField } = require('../_shared/contractShared');
const { runContractRequest, contractSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');

const schema = {
  name: 'delete_contract_file',
  description: 'Excluir um arquivo anexado a um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). ATENÇÃO — operação irreversível: confirme com o usuário antes de chamar. IDs em list_contract_files. Contrato inativo é recusado. Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      file_id: { type: 'number', description: 'ID do arquivo (list_contract_files). Inteiro positivo, obrigatório.' }
    },
    required: ['contract_id', 'file_id']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const fileId = requirePositiveIdField(args, 'file_id');
  return runContractRequest(() => ctx.api.deleteContractFile(contractId, fileId), {
    title: `Erro ao excluir arquivo #${fileId} do contrato #${contractId}`,
    contractId,
    notFoundHint: contractSubresourceNotFoundHint(contractId, `Ou o arquivo #${fileId} não existe neste contrato — confira com \`list_contract_files\`.`),
    onSuccess: () => textResponse(`**✅ Arquivo #${fileId} excluído do contrato #${contractId}**`)
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao excluir arquivo do contrato', execute) };
