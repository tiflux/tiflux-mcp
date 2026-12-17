/**
 * Slice: delete_contract — exclui um contrato de Credito, Horas ou Horas cumulativas (com aditivos e parcelas).
 *
 * Endpoints: GET /contracts/{id} (pre-checagem, para ecoar nome e cliente) +
 * DELETE /contracts/{id} (via api.deleteContract) → 204. Irreversivel. A API
 * barra contrato faturado ou com apontamentos.
 *
 * Grupo de contrato (`contract_group_id`, spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos):
 * GET /contract-groups/{id} (pre-checagem) + DELETE /contract-groups/{id} → 204. So grupo ativo; a API
 * recusa grupo faturado ou com apontamentos.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { escapeCell } = require('../_shared/markdown');
const { isObjectPayload, contractNotFoundHint, PRE_WRITE_READ_OPTIONS, resolveContractOwner, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, DEFAULT_WRITE_PERMISSION_HINT, groupSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');

const DELETE_422 = [
  { key: '*', fragment: 'already billed', message: 'O contrato já tem faturamento e não pode ser excluído. Para encerrá-lo, use `cancel_contract`.' },
  { key: '*', fragment: 'has appointments', message: 'O contrato tem apontamentos e não pode ser excluído. Para encerrá-lo, use `cancel_contract`.' }
];

const GROUP_DELETE_422 = [
  { key: '*', fragment: 'already billed', message: 'O grupo já tem faturamento e não pode ser excluído. Para encerrá-lo, use `cancel_contract` com contract_group_id.' },
  { key: '*', fragment: 'has appointments', message: 'O grupo tem apontamentos e não pode ser excluído. Para encerrá-lo, use `cancel_contract` com contract_group_id.' }
];

const schema = {
  name: 'delete_contract',
  description: 'Excluir um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API), com todos os aditivos e parcelas. ATENÇÃO — operação IRREVERSÍVEL: confirme com o usuário (nome e cliente do contrato) antes de chamar. A API recusa contrato já faturado ou com apontamentos (nesses casos, use cancel_contract) e contrato inativo. A resposta repete o nome e o cliente do contrato excluído. Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id; a exclusão leva o grupo inteiro, com os subcontratos (só grupo ativo, sem faturamento e sem apontamentos). Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps()
    },
    required: []
  }
};

function contractLabel(contract, contractId) {
  const name = contract?.name ? escapeCell(contract.name) : 'nome não disponível';
  const client = contract?.client?.name ? ` · cliente ${escapeCell(contract.client.name)} (#${contract.client.id ?? '—'})` : '';
  return `${name} (#${contractId})${client}`;
}

async function executeGroup(ctx, groupId) {
  const title = `Erro ao excluir o grupo de contrato #${groupId}`;
  return runContractRequest(() => ctx.api.getContractGroup(groupId, PRE_WRITE_READ_OPTIONS), {
    title, groupId, write: false,
    permissionHint: DEFAULT_WRITE_PERMISSION_HINT,
    notFoundHint: groupSubresourceNotFoundHint(groupId),
    onSuccess: (pre) => {
      const label = contractLabel(isObjectPayload(pre.data) ? pre.data : null, groupId);
      return runContractRequest(() => ctx.api.deleteContractGroup(groupId), {
        title, groupId, specific: GROUP_DELETE_422,
        onSuccess: () => textResponse(
          `**✅ Grupo de contrato excluído:** ${label}\n\n*Subcontratos, aditivos e parcelas do grupo também foram removidos. Não há como desfazer.*`
        )
      });
    }
  });
}

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  if (owner.isGroup) return executeGroup(ctx, owner.ownerId);
  const contractId = owner.ownerId;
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
