/**
 * Slice: create_contract_subcontract — inclui um subcontrato num grupo de contrato (Compartilhado).
 *
 * Endpoint: POST /contract-groups/{contract_group_id}/contracts (via api.createContractGroupSubcontract)
 * → 201 com o grupo (view `:show`). O subcontrato entra no aditivo atual do grupo, com inicio no dia 1 do
 * mes; os 3 valores-hora sao obrigatorios e `allow_appointment` vale true por padrao. Nome repetido entre
 * os subcontratos ativos → 422 traduzido. Spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, groupSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');
const { pickFields, missingFields, HOUR_VALUE_FIELDS, CONTRACT_RIDER_RULES } = require('./contractBody');
const { formatGroupSaved } = require('./contractGroupWrite');

const SUBCONTRACT_RULES = {
  name: { type: 'string', nonBlank: true, trim: true, maxLength: 255 },
  allow_appointment: { type: 'bool' },
  internal_value: CONTRACT_RIDER_RULES.internal_value,
  external_value: CONTRACT_RIDER_RULES.external_value,
  remote_value: CONTRACT_RIDER_RULES.remote_value
};

const schema = {
  name: 'create_contract_subcontract',
  description: 'Incluir um subcontrato num grupo de contrato (modalidade Compartilhado; linha "· grupo" de list_contracts). Ex.: "inclui a filial RJ no grupo 4142" = contract_group_id 4142, name "Filial RJ" e os 3 valores-hora. Obrigatórios: contract_group_id, name (sem repetir o de outro subcontrato ativo do grupo) e internal_value, external_value e remote_value (valor da hora interna, externa e remota, ≥ 0); allow_appointment (Permitir apontar) vale true quando omitido. O subcontrato entra no aditivo atual do grupo, com início no dia 1 do mês, e usa o crédito mensal, o valor adicional e o desconto do grupo. A resposta mostra o grupo com a lista de subcontratos. Grupo cancelado ou inativo é recusado. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_group_id: { type: 'number', description: 'ID do grupo de contrato (linha "· grupo" de list_contracts). Inteiro positivo, obrigatório.' },
      name: { type: 'string', description: 'Nome do subcontrato (até 255 caracteres, sem repetir no grupo). Obrigatório.' },
      internal_value: { type: 'number', description: 'Valor da hora interna (≥ 0). Obrigatório.' },
      external_value: { type: 'number', description: 'Valor da hora externa (≥ 0). Obrigatório.' },
      remote_value: { type: 'number', description: 'Valor da hora remota (≥ 0). Obrigatório.' },
      allow_appointment: { type: 'boolean', description: 'Permitir apontar neste subcontrato (padrão true).' }
    },
    required: ['contract_group_id', 'name', 'internal_value', 'external_value', 'remote_value']
  }
};

/** Mensagens dos 422 do subcontrato (o nome repetido e coberto pelo GROUP_422 comum). */
const SUBCONTRACT_422 = [
  {
    key: '*', fragment: 'cancelled contract',
    message: (_m, ctx) => `${ctx.subject} está cancelado e não aceita subcontrato novo.`
  }
];

async function execute(args, ctx) {
  const groupId = requirePositiveIdField(args, 'contract_group_id');
  const missing = missingFields(args, ['name', ...HOUR_VALUE_FIELDS]);
  const body = bodyOrThrow(missing.length > 0
    ? { error: `Campos obrigatórios ausentes: ${missing.join(', ')}. O subcontrato precisa de nome e dos 3 valores-hora.` }
    : pickFields(args, SUBCONTRACT_RULES));
  return runContractRequest(() => ctx.api.createContractGroupSubcontract(groupId, body), {
    title: `Erro ao incluir subcontrato no grupo de contrato #${groupId}`,
    groupId, specific: SUBCONTRACT_422,
    notFoundHint: groupSubresourceNotFoundHint(groupId),
    onSuccess: (response) => textResponse(formatGroupSaved(
      `Subcontrato "${body.name}" incluído no grupo de contrato #${groupId}`, response.data, ctx.verbosity,
      ['*O subcontrato entrou no aditivo atual do grupo, com início no dia 1 do mês, e usa o crédito mensal, o valor adicional e o desconto do grupo.*']
    ))
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao incluir subcontrato', execute), SUBCONTRACT_RULES };
