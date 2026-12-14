/**
 * Slice: delete_contract — exclui um contrato de Credito, Horas ou Horas cumulativas (com aditivos e parcelas).
 *
 * Endpoints: GET /contracts/{id} (pre-checagem, para ecoar nome e cliente) +
 * DELETE /contracts/{id} (via api.deleteContract) → 204. Irreversivel. A API
 * barra contrato faturado ou com apontamentos.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { escapeCell } = require('../_shared/markdown');
const { requirePositiveIdField, isObjectPayload, contractNotFoundHint, PRE_WRITE_READ_OPTIONS } = require('../_shared/contractShared');
const { runContractRequest, DEFAULT_WRITE_PERMISSION_HINT } = require('../_shared/contractWriteErrors');

const DELETE_422 = [
  { key: '*', fragment: 'already billed', message: 'O contrato já tem faturamento e não pode ser excluído. Para encerrá-lo, use `cancel_contract`.' },
  { key: '*', fragment: 'has appointments', message: 'O contrato tem apontamentos e não pode ser excluído. Para encerrá-lo, use `cancel_contract`.' }
];

const schema = {
  name: 'delete_contract',
  description: 'Excluir um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API), com todos os aditivos e parcelas. ATENÇÃO — operação IRREVERSÍVEL: confirme com o usuário (nome e cliente do contrato) antes de chamar. A API recusa contrato já faturado ou com apontamentos (nesses casos, use cancel_contract) e contrato inativo. A resposta repete o nome e o cliente do contrato excluído. Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts, linha sem "· grupo"). Inteiro positivo, obrigatório.' }
    },
    required: ['contract_id']
  }
};

function contractLabel(contract, contractId) {
  const name = contract?.name ? escapeCell(contract.name) : 'nome não disponível';
  const client = contract?.client?.name ? ` · cliente ${escapeCell(contract.client.name)} (#${contract.client.id ?? '—'})` : '';
  return `${name} (#${contractId})${client}`;
}

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const title = `Erro ao excluir o contrato #${contractId}`;
  // Pre-checagem: ecoa nome/cliente e falha cedo em 404 (inexistente ou membro de grupo).
  // `write: false`: falha aqui (timeout/rede) e de LEITURA — o DELETE nem foi enviado,
  // entao nao e "resultado incerto". Sem retry e com timeout curto, para nao consumir
  // o tempo da Lambda antes do DELETE (PRE_WRITE_READ_OPTIONS).
  return runContractRequest(() => ctx.api.getContract(contractId, PRE_WRITE_READ_OPTIONS), {
    title, contractId, write: false,
    permissionHint: DEFAULT_WRITE_PERMISSION_HINT,
    notFoundHint: contractNotFoundHint(contractId, 'consulte `get_contract_group` (grupo e membros não são excluíveis pela API)'),
    onSuccess: (pre) => {
      const label = contractLabel(isObjectPayload(pre.data) ? pre.data : null, contractId);
      return runContractRequest(() => ctx.api.deleteContract(contractId), {
        title, contractId, specific: DELETE_422,
        onSuccess: () => textResponse(
          `**✅ Contrato excluído:** ${label}\n\n*Aditivos e parcelas do contrato também foram removidos. Não há como desfazer.*`
        )
      });
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao excluir contrato', execute) };
