/**
 * Slice: update_contract_full — edicao completa de um contrato recem-criado (todas as modalidades menos Compartilhado).
 *
 * Endpoint: PUT /contracts/{id}/full (via api.updateContractFull) → 200 objeto contrato.
 * Mesmos campos do create, nenhum obrigatorio; `rider` pode ser null. So para
 * contrato ativo, com UM aditivo, sem faturamento, sem apontamentos e nao
 * vencido — nos demais casos, update_contract ou create_contract_rider.
 *
 * SaaS/Produto: `rider.items` e a lista COMPLETA (a API remove o item gravado que
 * nao vier). Guarda D1: com `rider.items`, le GET /contracts/{id} (`last_rider.items`)
 * e recusa sem gravar a lista que removeria item fora de `remove_item_ids`.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, isObjectPayload, PRE_WRITE_READ_OPTIONS } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { buildContractBody, contractBodySchemaProps } = require('./contractBody');
const { format: formatContract } = require('./getContract');
const { CONTRACT_BODY_422 } = require('./createContract');
const { buildRemoveItemIds, removeItemIdsSchema, guardItemRemoval } = require('./riderItems');

const FULL_422 = [
  {
    key: 'base', fragment: 'Full edit is only allowed',
    message: 'A edição completa só vale para contrato ativo com UM aditivo, sem faturamento e sem apontamentos. Use `update_contract` (cadastro, faturamento e dia de vencimento/valores do aditivo) ou gere um novo aditivo com `create_contract_rider`.'
  },
  ...CONTRACT_BODY_422
];

const schema = {
  name: 'update_contract_full',
  description: 'Edição completa de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API) (todos os campos do create_contract, inclusive cliente e o aditivo (adendo) 1.0), SÓ para contrato ativo com um único aditivo, sem faturamento, sem apontamentos e não vencido — tipicamente logo após criar. Nenhum campo é obrigatório (só os informados mudam); rider pode ser null; rider.start_date e rider.duration não aceitam null. Troca de client_id exige cliente ativo, da organização e do grupo técnico do agente; troca de contract_type_id só dentro da mesma modalidade (ex.: Livre ↔ Livre, Horas ↔ Horas). Em Crédito, rider aceita tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota); a API ignora rider.start_date (o início de Crédito não muda pela edição completa). Em Livre, rider aceita billing (0 antecipada, 1 postecipada), max_equipments e additional_equipment_value, closing_period sempre 1, e discount_value segue o tipo de desconto do contrato (se percentual, fração: 0.1 = 10%). Em Por atendimento, rider aceita qtd_tickets (franquia de atendimentos) e surplus_ticket_value (valor do atendimento excedente), billing só 1. permit_appointments_readjustment só em Livre e SaaS/Produto. Em Horas cumulativas, rider.accumulation_cycle segue as regras do create_contract. Em Horas cumulativas e Por atendimento, automatic_renewal true só é aceito se já estiver gravado assim. Em SaaS/Produto, rider.items é a lista COMPLETA dos itens (não envie rider.value): item com id é mantido/atualizado, sem id é criado, e item gravado que ficar fora da lista seria removido pela API — por isso o MCP lê os itens atuais antes e NÃO grava se faltar algum, listando os que seriam removidos; para remover de propósito, informe os IDs em remove_item_ids (confirme com o usuário). Para mudar só a quantidade de um item, leia os itens com get_contract e reenvie todos com o id. Com a integração Asaas ativa na organização, ligar automatic_billing exige o cadastro completo do cliente (endereço, CPF/CNPJ, e-mail financeiro e integração Asaas do cliente). Nos outros casos use update_contract (cadastro, faturamento e dia de vencimento/valores do aditivo) ou create_contract_rider (novo aditivo). Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      ...contractBodySchemaProps(),
      remove_item_ids: removeItemIdsSchema()
    },
    required: ['contract_id']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const body = bodyOrThrow(buildContractBody(args, { mode: 'full' }), 'Confira as faixas dos campos na descrição da tool.');
  const sentItems = body.rider?.items;
  const removeIds = bodyOrThrow(buildRemoveItemIds(args.remove_item_ids, Array.isArray(sentItems), 'rider.items'));
  const title = `Erro na edição completa do contrato #${contractId}`;
  if (Array.isArray(sentItems)) {
    const readError = await guardItemRemoval({
      read: () => ctx.api.getContract(contractId, PRE_WRITE_READ_OPTIONS),
      pickStored: (contract) => contract.last_rider?.items,
      sent: sentItems, removeIds, errorOpts: { title, contractId }
    });
    if (readError) return readError;
  }
  return runContractRequest(() => ctx.api.updateContractFull(contractId, body), {
    title,
    contractId, specific: FULL_422,
    onSuccess: (response) => {
      const contract = isObjectPayload(response.data) ? response.data : { id: contractId };
      return textResponse(`**✅ Contrato #${contract.id ?? contractId} atualizado (edição completa)**\n\n${formatContract(contract, ctx.verbosity)}`);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro na edição completa do contrato', execute) };
