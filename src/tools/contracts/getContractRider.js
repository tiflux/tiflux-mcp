/**
 * Slice: get_contract_rider — detalhe de um aditivo de contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: GET /contracts/{contract_id}/riders/{id} (via api.getContractRider).
 * Alem dos campos da listagem traz `editable` (e o ultimo aditivo),
 * `has_billing` e `has_appointments`. Aditivo de outro contrato → 404
 * `Couldn't find ContractRider`.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { footer } = require('../_shared/format');
const { requirePositiveIdField, isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, contractSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');
const { formatRiderDetail } = require('./riderFormat');

const schema = {
  name: 'get_contract_rider',
  description: 'Buscar o detalhe de um aditivo (adendo) de contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API): vigência, valor mensal, desconto, horas por ciclo de fechamento e hora excedente (Horas), crédito mensal, valor adicional mensal e valor da hora interna/externa/remota (Crédito) ou os itens (SaaS/Produto: nome, "#id", quantidade, valor unitário e total, com o valor mensal como soma dos itens), dia de vencimento, ciclos de faturamento/fechamento/reajuste, vigência e vencimento do contrato, se é editável (só o último aditivo, sem faturamento, aceita update_contract_rider), se tem faturamento e apontamentos, o que mudou no aditivo seguinte ("Mudou no aditivo seguinte"; nos itens, "no aditivo seguinte: quantidade mudou" ou "removido no aditivo seguinte") e descrição (até 1000 caracteres). IDs de aditivo em list_contract_riders. Compartilhado (grupo de contrato): use o portal. Contrato inativo ou membro de grupo responde "não encontrado". Valores vêm "--" sem a permissão de ver valores. Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      rider_id: { type: 'number', description: 'ID do aditivo (list_contract_riders). Inteiro positivo, obrigatório.' }
    },
    required: ['contract_id', 'rider_id']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const riderId = requirePositiveIdField(args, 'rider_id');
  return runContractRequest(() => ctx.api.getContractRider(contractId, riderId), {
    title: `Erro ao buscar aditivo #${riderId} do contrato #${contractId}`,
    contractId, write: false,
    notFoundHint: contractSubresourceNotFoundHint(contractId, `Ou o aditivo #${riderId} não pertence a este contrato — confira com \`list_contract_riders\`.`),
    onSuccess: (response) => {
      const rider = isObjectPayload(response.data) ? response.data : {};
      const v = ctx.verbosity || 'rich';
      const text = formatRiderDetail(rider, { verbosity: v, contractId });
      const foot = footer(v);
      return textResponse(foot ? `${text}\n\n${foot}` : text);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar aditivo', execute) };
