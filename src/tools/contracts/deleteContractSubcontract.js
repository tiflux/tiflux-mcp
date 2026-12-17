/**
 * Slice: delete_contract_subcontract — remove um subcontrato de grupo de contrato (Compartilhado).
 *
 * Endpoint: DELETE /contract-groups/{contract_group_id}/contracts/{id} (via api.deleteContractGroupSubcontract)
 * → 204. NAO apaga: cancela o ultimo aditivo do subcontrato com a data de HOJE (o historico e os apontamentos
 * ficam). O ultimo subcontrato ativo e recusado (422). Prefixo `delete_` = destrutivo no Prisma.
 * Spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { dateOnly } = require('../_shared/format');
const { requirePositiveIdField } = require('../_shared/contractShared');
const { runContractRequest, groupSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');

const schema = {
  name: 'delete_contract_subcontract',
  description: 'Remover um subcontrato de um grupo de contrato (Compartilhado): o subcontrato é CANCELADO com a data de hoje (não é apagado; o histórico e os apontamentos já feitos ficam), e deixa de receber apontamentos e aditivos do grupo. Ex.: "tira a filial POA do grupo 4142" = ache o id da Filial POA em get_contract_group e chame com contract_group_id 4142 e subcontract_id. ATENÇÃO — confirme com o usuário antes de chamar. O último subcontrato ativo do grupo não pode ser removido (para encerrar o grupo, use cancel_contract com contract_group_id). Subcontrato já removido é recusado. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_group_id: { type: 'number', description: 'ID do grupo de contrato (linha "· grupo" de list_contracts). Inteiro positivo, obrigatório.' },
      subcontract_id: { type: 'number', description: 'ID do subcontrato a remover (get_contract_group). Inteiro positivo, obrigatório.' }
    },
    required: ['contract_group_id', 'subcontract_id']
  }
};

// So `base` vem do subcontrato (ultimo aditivo dele ja cancelado). `errors: [cancelled]` e `active: [inactive]`
// vem da checagem do GRUPO, antes de achar o subcontrato: caem no COMMON ("O grupo de contrato #N esta cancelado").
const SUBCONTRACT_DELETE_422 = [
  {
    key: 'base', fragment: 'cancelled contract',
    message: 'O subcontrato já foi removido (está cancelado). Confira os subcontratos ativos em `get_contract_group`.'
  }
];

/** Hoje (America/Sao_Paulo) em DD/MM/AAAA. */
function todayBR() {
  const [y, m, d] = dateOnly(new Date().toISOString()).split('-');
  return `${d}/${m}/${y}`;
}

async function execute(args, ctx) {
  const groupId = requirePositiveIdField(args, 'contract_group_id');
  const subcontractId = requirePositiveIdField(args, 'subcontract_id');
  return runContractRequest(() => ctx.api.deleteContractGroupSubcontract(groupId, subcontractId), {
    title: `Erro ao remover o subcontrato #${subcontractId} do grupo de contrato #${groupId}`,
    groupId, specific: SUBCONTRACT_DELETE_422,
    notFoundHint: groupSubresourceNotFoundHint(groupId, `Ou o subcontrato #${subcontractId} não pertence a este grupo — confira com \`get_contract_group\`.`),
    onSuccess: () => textResponse(
      `**✅ Subcontrato #${subcontractId} cancelado em ${todayBR()} no grupo de contrato #${groupId}**\n\n` +
      '*O subcontrato não foi apagado: o último aditivo dele foi cancelado com a data de hoje. O histórico e os apontamentos já feitos continuam; ' +
      'ele não recebe mais apontamentos nem aditivos do grupo. Confira com `get_contract_group`.*'
    )
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao remover subcontrato', execute) };
