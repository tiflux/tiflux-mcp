/**
 * Slice: get_contract_rider — detalhe de um aditivo de contrato (qualquer modalidade) ou de grupo de contrato.
 *
 * Endpoint: GET /contracts/{contract_id}/riders/{id} ou GET /contract-groups/{contract_group_id}/riders/{id}
 * (via api.getContractRider). No grupo, o detalhe traz a tabela de subcontratos (`contracts[]`).
 * Alem dos campos da listagem traz `editable` (e o ultimo aditivo),
 * `has_billing` e `has_appointments`. Aditivo de outro contrato → 404
 * `Couldn't find ContractRider`.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { footer } = require('../_shared/format');
const { requirePositiveIdField, isObjectPayload, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, ownerScope, ownerNotFoundHint } = require('../_shared/contractWriteErrors');
const { formatRiderDetail } = require('./riderFormat');

const schema = {
  name: 'get_contract_rider',
  description: 'Buscar o detalhe de um aditivo (adendo) de contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API): vigência, valor mensal, desconto, horas por ciclo de fechamento e hora excedente (Horas), crédito mensal, valor adicional mensal e valor da hora interna/externa/remota (Crédito) ou os itens (SaaS/Produto: nome, "#id", quantidade, valor unitário e total, com o valor mensal como soma dos itens), dia de vencimento, ciclos de faturamento/fechamento/reajuste, vigência e vencimento do contrato, se é editável (só o último aditivo, sem faturamento, aceita update_contract_rider), se tem faturamento e apontamentos, o que mudou no aditivo seguinte ("Mudou no aditivo seguinte"; nos itens, "no aditivo seguinte: quantidade mudou" ou "removido no aditivo seguinte") e descrição (até 1000 caracteres). IDs de aditivo em list_contract_riders. Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. No grupo, o detalhe mostra crédito mensal, valor adicional mensal e desconto do grupo (valem para todos os subcontratos) e a tabela de subcontratos: nome, Permitir apontar e valor da hora interna/externa/remota de cada um. Contrato inativo ou membro de grupo responde "não encontrado" (membro: use contract_group_id). Valores vêm "--" sem a permissão de ver valores. Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      rider_id: { type: 'number', description: 'ID do aditivo (list_contract_riders). Inteiro positivo, obrigatório.' }
    },
    required: ['rider_id']
  }
};

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const riderId = requirePositiveIdField(args, 'rider_id');
  const call = owner.isGroup
    ? () => ctx.api.getContractRider(owner.ownerId, riderId, {}, ...ownerArgs(owner))
    : () => ctx.api.getContractRider(owner.ownerId, riderId);
  return runContractRequest(call, {
    title: `Erro ao buscar aditivo #${riderId} do ${owner.label}`,
    ...ownerScope(owner), write: false,
    notFoundHint: ownerNotFoundHint(owner, `Ou o aditivo #${riderId} não pertence a este ${owner.isGroup ? 'grupo' : 'contrato'} — confira com \`list_contract_riders\`.`),
    onSuccess: (response) => {
      const rider = isObjectPayload(response.data) ? response.data : {};
      const v = ctx.verbosity || 'rich';
      const text = formatRiderDetail(rider, { verbosity: v, ...ownerScope(owner) });
      const foot = footer(v);
      return textResponse(foot ? `${text}\n\n${foot}` : text);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar aditivo', execute) };
