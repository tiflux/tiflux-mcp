/**
 * Slice: update_contract_subcontract — liga/desliga "Permitir apontar" de um subcontrato de grupo de contrato.
 *
 * Endpoint: PUT /contract-groups/{contract_group_id}/contracts/{id} (via api.updateContractGroupSubcontract)
 * → 200 com o grupo. A API so grava `allow_appointment`; nome e valores-hora seriam IGNORADOS em silencio,
 * entao o MCP os recusa localmente e aponta update_contract_rider (D6). Subcontrato inativo → 422.
 * Spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, groupSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');
const { pickFields, HOUR_VALUE_FIELDS } = require('./contractBody');
const { formatGroupSaved } = require('./contractGroupWrite');

const schema = {
  name: 'update_contract_subcontract',
  description: 'Liberar ou bloquear apontamentos (Permitir apontar) em um subcontrato de grupo de contrato (Compartilhado). Só muda allow_appointment: false bloqueia novos apontamentos no subcontrato, true libera. Nome e valor da hora NÃO mudam aqui (a API ignoraria): use update_contract_rider com contract_group_id e subcontracts:[{id, name?, internal_value?, external_value?, remote_value?}] no último aditivo, ou create_contract_rider para valer a partir de uma data. IDs dos subcontratos em get_contract_group. Subcontrato removido (inativo) é recusado. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_group_id: { type: 'number', description: 'ID do grupo de contrato (linha "· grupo" de list_contracts). Inteiro positivo, obrigatório.' },
      subcontract_id: { type: 'number', description: 'ID do subcontrato (get_contract_group). Inteiro positivo, obrigatório.' },
      allow_appointment: { type: 'boolean', description: 'Permitir apontar: true libera, false bloqueia novos apontamentos. Obrigatório.' }
    },
    required: ['contract_group_id', 'subcontract_id', 'allow_appointment']
  }
};

const SUBCONTRACT_UPDATE_422 = [
  {
    key: '*', fragment: 'inactive contract',
    message: 'O subcontrato está inativo (foi removido do grupo) e não aceita alteração. Confira os subcontratos ativos em `get_contract_group`.'
  }
];

function rejectIgnoredFields(args) {
  const ignored = ['name', ...HOUR_VALUE_FIELDS].filter(f => args[f] !== undefined);
  if (ignored.length === 0) return;
  bodyOrThrow(
    { error: `\`${ignored.join('`, `')}\` não muda por esta tool: ela só altera Permitir apontar (allow_appointment).` },
    'Nome e valor da hora do subcontrato mudam com update_contract_rider (contract_group_id + subcontracts:[{id, name?, internal_value?, external_value?, remote_value?}]) no último aditivo sem faturamento, ou com create_contract_rider.'
  );
}

async function execute(args, ctx) {
  const groupId = requirePositiveIdField(args, 'contract_group_id');
  const subcontractId = requirePositiveIdField(args, 'subcontract_id');
  rejectIgnoredFields(args);
  if (args.allow_appointment === undefined) bodyOrThrow({ error: '`allow_appointment` é obrigatório (true libera, false bloqueia apontamentos).' });
  const body = bodyOrThrow(pickFields(args, { allow_appointment: { type: 'bool' } }));
  return runContractRequest(() => ctx.api.updateContractGroupSubcontract(groupId, subcontractId, body), {
    title: `Erro ao alterar o subcontrato #${subcontractId} do grupo de contrato #${groupId}`,
    groupId, specific: SUBCONTRACT_UPDATE_422,
    notFoundHint: groupSubresourceNotFoundHint(groupId, `Ou o subcontrato #${subcontractId} não pertence a este grupo — confira com \`get_contract_group\`.`),
    onSuccess: (response) => {
      const state = body.allow_appointment ? 'liberado' : 'bloqueado';
      return textResponse(formatGroupSaved(`Apontamento ${state} no subcontrato #${subcontractId} do grupo de contrato #${groupId}`, response.data, ctx.verbosity));
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao alterar subcontrato', execute) };
