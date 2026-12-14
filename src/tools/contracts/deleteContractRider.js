/**
 * Slice: delete_contract_rider — exclui o aditivo informado de um contrato de
 * Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: DELETE /contracts/{contract_id}/riders/{id} (via api.deleteContractRider) → 204.
 * A API recebe o ID e so exclui o aditivo MAIS RECENTE: outro ID responde 422
 * ("Only the last rider can be deleted") sem excluir nada. Repetir a chamada com
 * o mesmo ID depois da exclusao responde 404 e NAO exclui o anterior, entao a
 * tool chama o DELETE direto, sem listar os aditivos. Vai sem retry, como toda
 * escrita de contrato.
 *
 * O aditivo 1.0 nao pode ser excluido, nem aditivo faturado ou com apontamentos.
 * Em contrato CANCELADO, excluir o aditivo de cancelamento DESFAZ o
 * cancelamento — mas a renovacao automatica e os deslocamentos ja inativados
 * NAO voltam sozinhos.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField } = require('../_shared/contractShared');
const { runContractRequest } = require('../_shared/contractWriteErrors');

const DELETE_RIDER_422 = [
  {
    key: '*', fragment: 'Only the last rider can be deleted',
    message: 'Só o aditivo MAIS RECENTE do contrato pode ser excluído, e este não é. Nada foi excluído — confira os aditivos em `list_contract_riders` e confirme com o usuário qual excluir.'
  },
  { key: '*', fragment: 'cannot remove the first rider', message: 'O aditivo 1.0 (o primeiro) não pode ser excluído. Para remover o contrato inteiro, use delete_contract.' },
  { key: '*', fragment: 'already billed', message: 'O aditivo já tem faturamento e não pode ser excluído.' },
  { key: '*', fragment: 'has appointments', message: 'O aditivo tem apontamentos e não pode ser excluído.' }
];

const schema = {
  name: 'delete_contract_rider',
  description: 'Excluir o aditivo (adendo) informado de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). A API só exclui o aditivo MAIS RECENTE: se `rider_id` não for o mais recente, nada é excluído (veja os aditivos em list_contract_riders). ATENÇÃO — confirme com o usuário antes de chamar. O aditivo 1.0 não pode ser excluído, nem um aditivo faturado ou com apontamentos. Repetir a chamada com o mesmo `rider_id` depois da exclusão responde "não encontrado" e não exclui o aditivo anterior. Em contrato cancelado, excluir o aditivo de cancelamento DESFAZ o cancelamento — mas a renovação automática e os deslocamentos já inativados NÃO voltam sozinhos (reative com update_contract automatic_renewal e create_contract_shift). Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      rider_id: { type: 'number', description: 'ID do aditivo a excluir (list_contract_riders). Precisa ser o aditivo mais recente do contrato. Inteiro positivo, obrigatório.' }
    },
    required: ['contract_id', 'rider_id']
  }
};

function notFoundHint(contractId, riderId) {
  return `*Isto acontece quando: (1) o aditivo #${riderId} não existe no contrato #${contractId} ou **já foi excluído** ` +
    '(repetir a exclusão não apaga o aditivo anterior); (2) o contrato não existe, é de outra organização ou está inativo; ' +
    'ou (3) ele é MEMBRO de um grupo de contrato (Compartilhado). Confira com `list_contract_riders`.*';
}

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const riderId = requirePositiveIdField(args, 'rider_id');

  return runContractRequest(() => ctx.api.deleteContractRider(contractId, riderId), {
    title: `Erro ao excluir o aditivo #${riderId} do contrato #${contractId}`,
    contractId,
    notFoundHint: notFoundHint(contractId, riderId),
    // Aqui "cancelado" nao e bloqueio: excluir o aditivo de cancelamento e justamente o que desfaz.
    specific: DELETE_RIDER_422,
    onSuccess: () => textResponse([
      `**✅ Aditivo #${riderId} do contrato #${contractId} excluído**`,
      '',
      '*Se o contrato estava cancelado e este era o aditivo de cancelamento, o cancelamento foi desfeito. ' +
        'A renovação automática e os deslocamentos inativados no cancelamento NÃO voltam sozinhos: reative com ' +
        '`update_contract` (automatic_renewal) e `create_contract_shift`, se for o caso.*',
      '',
      '*O aditivo anterior voltou a ser o vigente (vigência, vencimento do contrato e parcelas). Confira com `list_contract_riders`.*'
    ].join('\n'))
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao excluir o aditivo do contrato', execute) };
