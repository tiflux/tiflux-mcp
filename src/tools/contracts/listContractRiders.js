/**
 * Slice: list_contract_riders — aditivos de um contrato (qualquer modalidade) ou de um grupo de contrato.
 *
 * Endpoint: GET /contracts/{contract_id}/riders ou GET /contract-groups/{contract_group_id}/riders
 * (via api.listContractRiders; dono por `resolveContractOwner`).
 * Array puro, sem paginacao, ordenado por numero e versao. Contrato inativo ou
 * membro de grupo (Compartilhado) responde 404; modalidade diferente de Horas
 * responde 422 (traduzido para "por enquanto, só contratos de Credito, Horas e Horas cumulativas").
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { listVerbosity, renderUnpagedList } = require('../_shared/format');
const { resolveContractOwner, ownerArgs, contractOwnerSchemaProps, GROUP_OWNER_SENTENCE } = require('../_shared/contractShared');
const { runContractRequest, ownerScope } = require('../_shared/contractWriteErrors');
const { formatRiderListItem, listTail } = require('./riderFormat');

const schema = {
  name: 'list_contract_riders',
  description: 'Listar os aditivos (adendos) de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API), em ordem de número e versão (1.0, 1.1, 2.0...): vigência (início → fim, ou data de cancelamento no aditivo de cancelamento), valor mensal, desconto, horas por ciclo e valor da hora excedente (Horas) ou crédito mensal, valor adicional mensal e valor da hora interna/externa/remota (Crédito), e dia de vencimento. Use o ID (#) do aditivo em get_contract_rider, get_contract_rider_pdf, update_contract_rider e delete_contract_rider (este último só em contrato individual; aditivo de grupo não é excluído pelo MCP). ' +
    `${GROUP_OWNER_SENTENCE} No grupo, cada aditivo mostra crédito mensal, desconto (R$) e valor adicional mensal, que valem para todos os subcontratos (o valor da hora de cada subcontrato está em get_contract_rider). ` +
    'Contrato inativo ou membro de grupo de contrato (Compartilhado) responde "não encontrado" — use o grupo (contract_group_id). Valores vêm "--" sem a permissão de ver valores. Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps()
    },
    required: []
  }
};

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const title = `Erro ao listar aditivos do ${owner.label}`;
  return runContractRequest(() => ctx.api.listContractRiders(owner.ownerId, ...ownerArgs(owner)), {
    title, ...ownerScope(owner), write: false,
    onSuccess: (response) => {
      const items = Array.isArray(response.data) ? response.data : [];
      const { verbosity, notice } = listVerbosity(ctx, items.length);
      const text = renderUnpagedList({
        title: `Aditivos do ${owner.label}`,
        items,
        renderItem: (r) => formatRiderListItem(r, verbosity),
        emptyMessage: `**Nenhum aditivo encontrado no ${owner.label}.**`,
        noun: 'aditivos',
        tail: listTail(notice, verbosity)
      });
      return textResponse(text);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar aditivos do contrato', execute) };
