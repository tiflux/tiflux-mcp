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
 *
 * Grupo de contrato (`contract_group_id`, spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos):
 * PUT /contract-groups/{id}/full com os campos do create de grupo. `subcontracts` e a lista COMPLETA (com id
 * edita, sem id cria) e a API APAGA o subcontrato ativo que ficar fora. Guarda D5 (espelho do
 * `remove_item_ids`): le o grupo antes e nao grava se faltar subcontrato ativo fora de `remove_subcontract_ids`.
 * Sem `subcontracts`, os subcontratos ficam como estao.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { isObjectPayload, PRE_WRITE_READ_OPTIONS, resolveContractOwner, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { ValidationError } = require('../_shared/validators');
const { buildContractBody, contractBodySchemaProps, buildContractGroupBody, subcontractsSchema, checkValue } = require('./contractBody');
const { preWriteRead, subcontractsOf, namesOf, subcontractList, formatGroupSaved } = require('./contractGroupWrite');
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
  description: 'Edição completa de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API) (todos os campos do create_contract, inclusive cliente e o aditivo (adendo) 1.0), SÓ para contrato ativo com um único aditivo, sem faturamento, sem apontamentos e não vencido — tipicamente logo após criar. Nenhum campo é obrigatório (só os informados mudam); rider pode ser null; rider.start_date e rider.duration não aceitam null. Troca de client_id exige cliente ativo, da organização e do grupo técnico do agente; troca de contract_type_id só dentro da mesma modalidade (ex.: Livre ↔ Livre, Horas ↔ Horas). Em Crédito, rider aceita tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota); a API ignora rider.start_date (o início de Crédito não muda pela edição completa). Em Livre, rider aceita billing (0 antecipada, 1 postecipada), max_equipments e additional_equipment_value, closing_period sempre 1, e discount_value segue o tipo de desconto do contrato (se percentual, fração: 0.1 = 10%). Em Por atendimento, rider aceita qtd_tickets (franquia de atendimentos) e surplus_ticket_value (valor do atendimento excedente), billing só 1. permit_appointments_readjustment só em Livre e SaaS/Produto. Em Horas cumulativas, rider.accumulation_cycle segue as regras do create_contract. Em Horas cumulativas e Por atendimento, automatic_renewal true só é aceito se já estiver gravado assim. Em SaaS/Produto, rider.items é a lista COMPLETA dos itens (não envie rider.value): item com id é mantido/atualizado, sem id é criado, e item gravado que ficar fora da lista seria removido pela API — por isso o MCP lê os itens atuais antes e NÃO grava se faltar algum, listando os que seriam removidos; para remover de propósito, informe os IDs em remove_item_ids (confirme com o usuário). Para mudar só a quantidade de um item, leia os itens com get_contract e reenvie todos com o id. Com a integração Asaas ativa na organização, ligar automatic_billing exige o cadastro completo do cliente (endereço, CPF/CNPJ, e-mail financeiro e integração Asaas do cliente). Nos outros casos use update_contract (cadastro, faturamento e dia de vencimento/valores do aditivo) ou create_contract_rider (novo aditivo). Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id; aceita os campos do create_contract de grupo (rider com value, tax, discount_value em R$, ciclos e start_date levado ao dia 1) e subcontracts como lista COMPLETA [{id?, name, allow_appointment?, internal_value, external_value, remote_value}]: com id edita, sem id cria, e subcontrato ativo fora da lista seria APAGADO pela API — por isso o MCP lê o grupo antes e NÃO grava se faltar algum, listando os que seriam apagados; para apagar de propósito, informe os IDs em remove_subcontract_ids (confirme com o usuário). Sem subcontracts, os subcontratos ficam como estão. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      ...contractBodySchemaProps(),
      remove_item_ids: removeItemIdsSchema(),
      subcontracts: subcontractsSchema('SÓ grupo de contrato (contract_group_id): lista COMPLETA dos subcontratos, ex.: [{"id":501,"name":"Filial SP","internal_value":150,"external_value":200,"remote_value":120},{"name":"Filial RJ","internal_value":150,"external_value":200,"remote_value":120}]. Com id edita; sem id cria (nome e os 3 valores-hora). Subcontrato ativo fora da lista seria apagado: o MCP só grava com o ID dele em remove_subcontract_ids.', 'group-full'),
      remove_subcontract_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'SÓ grupo, com subcontracts: IDs dos subcontratos ativos que devem ser APAGADOS (ficam fora de subcontracts). Confirme com o usuário antes.'
      }
    },
    required: []
  }
};

/** `remove_subcontract_ids` validado (inteiros ≥ 1, sem repetir); so com `subcontracts`. */
function buildRemoveSubcontractIds(raw, hasSubcontracts) {
  if (raw === undefined) return { body: [] };
  if (!hasSubcontracts) return { error: '`remove_subcontract_ids` só vale junto com `subcontracts` (lista completa dos subcontratos).' };
  if (!Array.isArray(raw)) return { error: '`remove_subcontract_ids` deve ser uma lista de IDs de subcontrato.' };
  const ids = [];
  for (const [i, v] of raw.entries()) {
    const r = checkValue(v, { type: 'int', min: 1 }, `remove_subcontract_ids[${i}]`);
    if (r.error) return r;
    if (!ids.includes(r.value)) ids.push(r.value);
  }
  return { body: ids };
}

/** D5: subcontrato ativo fora da lista e fora de `remove_subcontract_ids` → recusa sem gravar. */
function assertNoSilentSubcontractRemoval(group, sent, removeIds) {
  // Sem a lista `contracts` na leitura nao da para conferir o que seria apagado: recusa (fail-closed, como o D1).
  if (!Array.isArray(group?.contracts)) {
    throw new ValidationError('Nada foi gravado: não foi possível conferir os subcontratos atuais do grupo (a leitura não trouxe a lista).',
      { hint: 'Confira o grupo com get_contract_group e tente de novo.' });
  }
  const names = namesOf(group);
  const sentIds = new Set(sent.filter(c => c.id !== undefined).map(c => c.id));
  const contradicted = removeIds.filter(id => sentIds.has(id));
  if (contradicted.length > 0) {
    throw new ValidationError(`Nada foi gravado: ${subcontractList(contradicted, names)} está em subcontracts e em remove_subcontract_ids ao mesmo tempo.`,
      { hint: 'Deixe o subcontrato em só um dos dois: em subcontracts para manter, em remove_subcontract_ids para apagar.' });
  }
  const active = subcontractsOf(group).map(c => c.id).filter(id => id !== undefined && id !== null);
  const missing = active.filter(id => !sentIds.has(id) && !removeIds.includes(id));
  if (missing.length > 0) {
    throw new ValidationError(
      `Nada foi gravado: a edição completa APAGARIA ${missing.length === 1 ? 'o subcontrato' : 'os subcontratos'} ${subcontractList(missing, names)}, que ficou(aram) fora de subcontracts.`,
      { hint: `Para manter, inclua cada um em subcontracts com o id. Para apagar de propósito (confirme com o usuário), envie remove_subcontract_ids: [${missing.join(', ')}].` }
    );
  }
}

async function executeGroup(args, ctx, groupId) {
  if (args.remove_item_ids !== undefined) bodyOrThrow({ error: '`remove_item_ids` só vale em SaaS/Produto, não em grupo de contrato (para subcontratos, use remove_subcontract_ids).' });
  const body = bodyOrThrow(buildContractGroupBody(args, { mode: 'full' }), 'Confira as faixas dos campos na descrição da tool (grupo: rider sem valores-hora; subcontracts com nome e os 3 valores-hora).');
  const removeIds = bodyOrThrow(buildRemoveSubcontractIds(args.remove_subcontract_ids, Array.isArray(body.contracts)));
  const title = `Erro na edição completa do grupo de contrato #${groupId}`;
  let names = new Map();
  if (Array.isArray(body.contracts)) {
    const read = await preWriteRead(() => ctx.api.getContractGroup(groupId, PRE_WRITE_READ_OPTIONS), { title, groupId }, 'os subcontratos atuais');
    if (read.response) return read.response;
    assertNoSilentSubcontractRemoval(read.data, body.contracts, removeIds);
    names = namesOf(read.data);
  }
  return runContractRequest(() => ctx.api.updateContractGroupFull(groupId, body), {
    title, groupId, specific: FULL_422,
    subcontractRef: { mode: 'position', sent: (body.contracts || []).map(c => c.id), sentNames: (body.contracts || []).map(c => c.name), names },
    onSuccess: (response) => {
      const notes = removeIds.length > 0 ? [`*Subcontratos apagados a pedido (remove_subcontract_ids): ${subcontractList(removeIds, names)}.*`] : [];
      return textResponse(formatGroupSaved(`Grupo de contrato #${groupId} atualizado (edição completa)`, response.data, ctx.verbosity, notes));
    }
  });
}

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  if (owner.isGroup) return executeGroup(args, ctx, owner.ownerId);
  for (const field of ['subcontracts', 'remove_subcontract_ids']) {
    if (args[field] !== undefined) bodyOrThrow({ error: `\`${field}\` só vale em grupo de contrato: informe \`contract_group_id\` em vez de \`contract_id\`.` });
  }
  const contractId = owner.ownerId;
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
