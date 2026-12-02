/**
 * Slice: update_contract_full — edicao completa de um contrato de Credito, Horas ou Horas cumulativas recem-criado.
 *
 * Endpoint: PUT /contracts/{id}/full (via api.updateContractFull) → 200 objeto contrato.
 * Mesmos campos do create, nenhum obrigatorio; `rider` pode ser null. So para
 * contrato ativo, com UM aditivo, sem faturamento, sem apontamentos e nao
 * vencido — nos demais casos, update_contract ou create_contract_rider.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { buildContractBody, contractBodySchemaProps } = require('./contractBody');
const { format: formatContract } = require('./getContract');
const { CONTRACT_BODY_422 } = require('./createContract');

const FULL_422 = [
  {
    key: 'base', fragment: 'Full edit is only allowed',
    message: 'A edição completa só vale para contrato ativo com UM aditivo, sem faturamento e sem apontamentos. Use `update_contract` (cadastro, faturamento e dia de vencimento/valores do aditivo) ou gere um novo aditivo com `create_contract_rider`.'
  },
  ...CONTRACT_BODY_422
];

const schema = {
  name: 'update_contract_full',
  description: 'Edição completa de um contrato de Crédito, Horas ou Horas cumulativas (todos os campos do create_contract, inclusive cliente e o aditivo 1.0), SÓ para contrato ativo com um único aditivo, sem faturamento, sem apontamentos e não vencido — tipicamente logo após criar. Nenhum campo é obrigatório (só os informados mudam); rider pode ser null; rider.start_date e rider.duration não aceitam null. Troca de client_id exige cliente ativo, da organização e do grupo técnico do agente; troca de contract_type_id só dentro da mesma modalidade (Crédito ↔ Crédito, Horas ↔ Horas, Horas cumulativas ↔ Horas cumulativas). Em Crédito, rider aceita tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota); a API ignora rider.start_date (o início de Crédito não muda pela edição completa). Em Horas cumulativas, rider.accumulation_cycle segue as regras do create_contract e automatic_renewal true só é aceito se já estiver gravado assim. Com a integração Asaas ativa na organização, ligar automatic_billing exige o cadastro completo do cliente (endereço, CPF/CNPJ, e-mail financeiro e integração Asaas do cliente). Nos outros casos use update_contract (cadastro, faturamento e dia de vencimento/valores do aditivo) ou create_contract_rider (novo aditivo). Livre, Compartilhado, SaaS/Produto e Por atendimento ainda não são atendidos pela API. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      ...contractBodySchemaProps()
    },
    required: ['contract_id']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const body = bodyOrThrow(buildContractBody(args, { mode: 'full' }), 'Confira as faixas dos campos na descrição da tool.');
  return runContractRequest(() => ctx.api.updateContractFull(contractId, body), {
    title: `Erro na edição completa do contrato #${contractId}`,
    contractId, specific: FULL_422,
    onSuccess: (response) => {
      const contract = isObjectPayload(response.data) ? response.data : { id: contractId };
      return textResponse(`**✅ Contrato #${contract.id ?? contractId} atualizado (edição completa)**\n\n${formatContract(contract, ctx.verbosity)}`);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro na edição completa do contrato', execute) };
