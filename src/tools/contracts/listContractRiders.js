/**
 * Slice: list_contract_riders — aditivos de um contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: GET /contracts/{contract_id}/riders (via api.listContractRiders).
 * Array puro, sem paginacao, ordenado por numero e versao. Contrato inativo ou
 * membro de grupo (Compartilhado) responde 404; modalidade diferente de Horas
 * responde 422 (traduzido para "por enquanto, só contratos de Credito, Horas e Horas cumulativas").
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { listVerbosity, renderUnpagedList } = require('../_shared/format');
const { requirePositiveIdField } = require('../_shared/contractShared');
const { runContractRequest } = require('../_shared/contractWriteErrors');
const { formatRiderListItem, listTail } = require('./riderFormat');

const schema = {
  name: 'list_contract_riders',
  description: 'Listar os aditivos (adendos) de um contrato de Crédito, Horas, Horas cumulativas ou SaaS/Produto, em ordem de número e versão (1.0, 1.1, 2.0...): vigência (início → fim, ou data de cancelamento no aditivo de cancelamento), valor mensal, desconto, horas por ciclo e valor da hora excedente (Horas) ou crédito mensal, valor adicional mensal e valor da hora interna/externa/remota (Crédito), e dia de vencimento. Use o ID (#) do aditivo em get_contract_rider, get_contract_rider_pdf, update_contract_rider e delete_contract_rider. Livre, Compartilhado e Por atendimento ainda não são atendidos pelo MCP (use o portal) (respondem erro de modalidade). Contrato inativo ou membro de grupo de contrato (Compartilhado) responde "não encontrado" — consulte pelo grupo (get_contract_group). Valores vêm "--" sem a permissão de ver valores. Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts, linha sem "· grupo"). Inteiro positivo, obrigatório.' }
    },
    required: ['contract_id']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const title = `Erro ao listar aditivos do contrato #${contractId}`;
  return runContractRequest(() => ctx.api.listContractRiders(contractId), {
    title, contractId, write: false,
    onSuccess: (response) => {
      const items = Array.isArray(response.data) ? response.data : [];
      const { verbosity, notice } = listVerbosity(ctx, items.length);
      const text = renderUnpagedList({
        title: `Aditivos do contrato #${contractId}`,
        items,
        renderItem: (r) => formatRiderListItem(r, verbosity),
        emptyMessage: `**Nenhum aditivo encontrado no contrato #${contractId}.**`,
        noun: 'aditivos',
        tail: listTail(notice, verbosity)
      });
      return textResponse(text);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar aditivos do contrato', execute) };
