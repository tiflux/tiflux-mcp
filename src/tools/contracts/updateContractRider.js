/**
 * Slice: update_contract_rider — edita os valores do ULTIMO aditivo de um
 * contrato de qualquer modalidade menos Compartilhado (sem faturamento).
 *
 * Endpoint: PUT /contracts/{contract_id}/riders/{id} (via api.updateContractRider) → 200.
 * Campos: value, discount_value, description, qtd_hours, surplus_hour_value (Horas);
 * tax, internal_value, external_value, remote_value (Credito); max_equipments,
 * additional_equipment_value (Livre); qtd_tickets, surplus_ticket_value (Por atendimento). Valor-hora de Credito
 * com apontamentos no aditivo e travado pela API (422 traduzido em UPDATE_RIDER_422).
 * As parcelas nao sao regeneradas.
 *
 * SaaS/Produto: so `items` (lista COMPLETA; a API remove o item gravado que nao vier),
 * `discount_value` e `description`. Guarda D1: com `items`, le
 * GET /contracts/{contract_id}/riders/{id} e recusa sem gravar a lista que removeria
 * item fora de `remove_item_ids`.
 *
 * Grupo de contrato (`contract_group_id`, spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos):
 * PUT /contract-groups/{id}/riders/{rider_id} com value, tax, discount_value, description e
 * `subcontracts[{id, name?, valores-hora?}]` (→ `contracts`). A API so regrava os subcontratos listados
 * (o ausente nao recebe o valor/adicional novo), entao o MCP le o aditivo antes e completa a lista com
 * todos os subcontratos dele, so com o `id` (D4). Incluir/remover subcontrato fica nas tools de
 * subcontrato (D3).
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { ValidationError } = require('../_shared/validators');
const { requirePositiveIdField, isObjectPayload, PRE_WRITE_READ_OPTIONS, resolveContractOwner, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, contractSubresourceNotFoundHint, groupSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');
const {
  pickFields, CONTRACT_RIDER_RULES, MODALITY_RIDER_RULES, VALUE_WITH_ITEMS_ERROR, modalityRiderSchemaProps,
  rejectGroupForeignFields, buildSubcontracts, subcontractsSchema
} = require('./contractBody');
const { preWriteRead, subcontractsOf, namesOf } = require('./contractGroupWrite');
const { buildRiderItems, buildRemoveItemIds, riderItemsSchema, removeItemIdsSchema, guardItemRemoval } = require('./riderItems');
const { formatRiderDetail, riderLabel } = require('./riderFormat');

const EDITABLE_RULES = {
  value: CONTRACT_RIDER_RULES.value,
  discount_value: CONTRACT_RIDER_RULES.discount_value,
  description: CONTRACT_RIDER_RULES.description,
  qtd_hours: CONTRACT_RIDER_RULES.qtd_hours,
  surplus_hour_value: CONTRACT_RIDER_RULES.surplus_hour_value,
  tax: CONTRACT_RIDER_RULES.tax,
  internal_value: CONTRACT_RIDER_RULES.internal_value,
  external_value: CONTRACT_RIDER_RULES.external_value,
  remote_value: CONTRACT_RIDER_RULES.remote_value,
  ...MODALITY_RIDER_RULES
};

const HOUR_VALUE_LOCKED_MESSAGE =
  'O valor da hora (interna, externa ou remota) de um aditivo de Crédito que já tem apontamentos não pode ser alterado — os apontamentos ' +
  'antigos seriam recalculados. **Como resolver:** gere um novo aditivo com `create_contract_rider` com os valores-hora novos.';

const UPDATE_RIDER_422 = [
  {
    key: 'id', fragment: 'Only the last rider can be edited',
    message: 'Só o ÚLTIMO aditivo pode ser editado. Veja qual é em list_contract_riders; para mudar valores a partir de agora, gere um novo aditivo com create_contract_rider.'
  },
  // 422 no campo do valor-hora alterado. A API responde em ingles; o fragmento em portugues fica por garantia.
  { key: '*', fragment: 'cannot be changed in a rider with appointments', message: HOUR_VALUE_LOCKED_MESSAGE },
  { key: '*', fragment: 'não pode ser alterado em adendo com apontamentos', message: HOUR_VALUE_LOCKED_MESSAGE }
];

const schema = {
  name: 'update_contract_rider',
  description: 'Editar os valores do ÚLTIMO aditivo (adendo) de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API), desde que ele não tenha faturamento: value, discount_value e description; em Horas e Horas cumulativas, qtd_hours e surplus_hour_value; em Livre, max_equipments e additional_equipment_value (discount_value segue o tipo de desconto do contrato; se percentual, fração: 0.1 = 10%); em Por atendimento, qtd_tickets (franquia de atendimentos) e surplus_ticket_value (valor do atendimento excedente) — ex.: "aumenta a franquia para 30 atendimentos" = qtd_tickets 30 no último aditivo sem faturamento (se faturado, create_contract_rider); em Crédito, tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota) — só os informados. Em SaaS/Produto, aceita só items, discount_value e description: items é a lista COMPLETA dos itens do aditivo (não envie value, o valor é a soma); item com id é mantido/atualizado, sem id é criado, e item gravado fora da lista seria removido pela API — por isso o MCP lê os itens atuais antes e NÃO grava se faltar algum, listando os que seriam removidos; para remover de propósito, informe os IDs em remove_item_ids (confirme com o usuário). Para corrigir uma quantidade ("aumenta 2 licenças"): leia os itens com get_contract_rider (ou get_contract, último aditivo), mude a quantidade e reenvie a lista completa com os id. Em Crédito, o valor da hora não muda em aditivo que já tem apontamentos (os apontamentos seriam recalculados): gere um novo aditivo com create_contract_rider. As parcelas já geradas não são recalculadas. O ciclo de acúmulo (Horas cumulativas) não muda aqui: gere um novo aditivo com create_contract_rider. Aditivo anterior ou já faturado é recusado — nesse caso gere um novo aditivo com create_contract_rider. get_contract_rider mostra se o aditivo é editável. Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id; no grupo aceita value (crédito mensal), tax (valor adicional mensal) e discount_value (sempre em R$), que valem para todos os subcontratos, description e subcontracts: [{id, name?, internal_value?, external_value?, remote_value?}] para renomear ou mudar o valor da hora de cada subcontrato. Ex.: "muda a hora remota do subcontrato Filial SP para R$ 120" = leia o aditivo com get_contract_rider (contract_group_id), ache o id da Filial SP e envie subcontracts:[{id, remote_value:120}]. O MCP lê o aditivo antes e envia todos os subcontratos dele, para o valor novo do grupo chegar a todos. Subcontrato com apontamentos no aditivo não muda nome nem valores-hora (gere um novo aditivo). Para incluir ou remover subcontrato, use create_contract_subcontract e delete_contract_subcontract. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      rider_id: { type: 'number', description: 'ID do último aditivo (list_contract_riders). Inteiro positivo, obrigatório.' },
      value: { type: 'number', description: 'Valor mensal (≥ 0; em Crédito: crédito mensal).' },
      discount_value: { type: 'number', description: 'Desconto em valor (≥ 0).' },
      description: { type: 'string', description: 'Descrição do aditivo (até 5000 caracteres).' },
      items: riderItemsSchema('SÓ SaaS/Produto: lista COMPLETA dos itens deste aditivo, ex.: [{"id":881,"name":"Licença Pro","qtd":12,"value":30}]. id = item deste aditivo (get_contract_rider mostra "#id"); sem id, o item é criado.'),
      remove_item_ids: removeItemIdsSchema(),
      qtd_hours: { type: 'number', description: 'SÓ Horas e Horas cumulativas: horas por ciclo de fechamento (> 0).' },
      surplus_hour_value: { type: 'number', description: 'SÓ Horas e Horas cumulativas: valor da hora excedente (≥ 0).' },
      tax: { type: 'number', description: 'SÓ Crédito: valor adicional mensal (≥ 0).' },
      internal_value: { type: 'number', description: 'SÓ Crédito: valor da hora interna (≥ 0). Travado se o aditivo já tem apontamentos.' },
      external_value: { type: 'number', description: 'SÓ Crédito: valor da hora externa (≥ 0). Travado se o aditivo já tem apontamentos.' },
      remote_value: { type: 'number', description: 'SÓ Crédito: valor da hora remota (≥ 0). Travado se o aditivo já tem apontamentos.' },
      ...modalityRiderSchemaProps(),
      subcontracts: subcontractsSchema('SÓ grupo de contrato (contract_group_id): subcontratos a renomear ou com valor da hora novo, ex.: [{"id":501,"remote_value":120}]. id = subcontrato do aditivo (get_contract_rider). Não inclui nem remove subcontrato (use create_contract_subcontract / delete_contract_subcontract).', 'rider-update')
    },
    required: ['rider_id']
  }
};

/** Campos editaveis + `items` (SaaS/Produto; `value` junto e recusado). */
function buildBody(args) {
  const picked = pickFields(args, EDITABLE_RULES);
  if (picked.error) return picked;
  const body = picked.body;
  if (args.items !== undefined) {
    if (args.value !== undefined) return { error: VALUE_WITH_ITEMS_ERROR };
    const items = buildRiderItems(args.items);
    if (items.error) return items;
    body.items = items.body;
  }
  if (Object.keys(body).length === 0) {
    return { error: `Nenhum campo para alterar. Informe ao menos um entre: ${[...Object.keys(EDITABLE_RULES), 'items'].join(', ')}.` };
  }
  return { body };
}

const GROUP_EDITABLE_RULES = {
  value: CONTRACT_RIDER_RULES.value,
  tax: CONTRACT_RIDER_RULES.tax,
  discount_value: CONTRACT_RIDER_RULES.discount_value,
  description: CONTRACT_RIDER_RULES.description
};

/** Corpo do PUT de aditivo de grupo (sem completar os subcontratos ainda). */
function buildGroupBody(args) {
  if (args.remove_item_ids !== undefined) return { error: '`remove_item_ids` só vale em SaaS/Produto, não em grupo de contrato.' };
  const foreign = rejectGroupForeignFields(args);
  if (foreign) return foreign;
  const picked = pickFields(args, GROUP_EDITABLE_RULES);
  if (picked.error) return picked;
  const body = picked.body;
  if (args.subcontracts !== undefined) {
    const subs = buildSubcontracts(args.subcontracts, 'rider-update');
    if (subs.error) return subs;
    body.contracts = subs.body;
  }
  if (Object.keys(body).length === 0) {
    return { error: 'Nenhum campo para alterar. No grupo, informe ao menos um entre: value, tax, discount_value, description, subcontracts.' };
  }
  return { body };
}

/** D4: lista enviada + os subcontratos do aditivo que faltarem (so `id`), na ordem do aditivo. */
function completeSubcontracts(sent, rider) {
  // Sem a lista `contracts` na leitura nao da para completar: o subcontrato ausente perderia o valor novo
  // do grupo. Recusa sem gravar (fail-closed, como a guarda de update_contract_full).
  if (!Array.isArray(rider?.contracts)) {
    throw new ValidationError('Nada foi gravado: não foi possível conferir os subcontratos do aditivo (a leitura não trouxe a lista).',
      { hint: 'Confira o aditivo com get_contract_rider (contract_group_id) e tente de novo.' });
  }
  const list = Array.isArray(sent) ? [...sent] : [];
  const ids = new Set(list.map(c => c.id));
  for (const c of subcontractsOf(rider)) {
    if (c?.id !== undefined && c?.id !== null && !ids.has(c.id)) list.push({ id: c.id });
  }
  return list;
}

async function executeGroup(args, ctx, groupId, riderId) {
  const body = bodyOrThrow(buildGroupBody(args));
  const title = `Erro ao editar o aditivo #${riderId} do grupo de contrato #${groupId}`;
  const notFoundHint = groupSubresourceNotFoundHint(groupId, `Ou o aditivo #${riderId} não pertence a este grupo — confira com \`list_contract_riders\`.`);
  const read = await preWriteRead(
    () => ctx.api.getContractRider(groupId, riderId, PRE_WRITE_READ_OPTIONS, 'contract-groups'),
    { title, groupId, notFoundHint }, 'o aditivo atual'
  );
  if (read.response) return read.response;
  body.contracts = completeSubcontracts(body.contracts, read.data);
  return runContractRequest(() => ctx.api.updateContractRider(groupId, riderId, body, 'contract-groups'), {
    title, groupId, specific: UPDATE_RIDER_422, notFoundHint,
    subcontractRef: { mode: 'position', sent: body.contracts.map(c => c.id), names: namesOf(read.data) },
    onSuccess: (response) => {
      const rider = isObjectPayload(response.data) ? response.data : { id: riderId };
      const heading = `✅ Aditivo ${riderLabel(rider)} (#${rider.id ?? riderId}) atualizado — grupo de contrato #${groupId}`;
      return textResponse(`${formatRiderDetail(rider, { verbosity: ctx.verbosity, heading })}\n\n` +
        '*Crédito mensal, valor adicional e desconto do aditivo valem para todos os subcontratos. As parcelas já geradas não são recalculadas.*');
    }
  });
}

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const riderId = requirePositiveIdField(args, 'rider_id');
  if (owner.isGroup) return executeGroup(args, ctx, owner.ownerId, riderId);
  if (args.subcontracts !== undefined) {
    bodyOrThrow({ error: '`subcontracts` só vale em grupo de contrato: informe `contract_group_id` em vez de `contract_id`.' });
  }
  const contractId = owner.ownerId;
  const body = bodyOrThrow(buildBody(args));
  const removeIds = bodyOrThrow(buildRemoveItemIds(args.remove_item_ids, Array.isArray(body.items)));
  const title = `Erro ao editar o aditivo #${riderId} do contrato #${contractId}`;
  const notFoundHint = contractSubresourceNotFoundHint(contractId, `Ou o aditivo #${riderId} não pertence a este contrato — confira com \`list_contract_riders\`.`);
  if (Array.isArray(body.items)) {
    const readError = await guardItemRemoval({
      read: () => ctx.api.getContractRider(contractId, riderId, PRE_WRITE_READ_OPTIONS),
      pickStored: (rider) => rider.items,
      sent: body.items, removeIds, errorOpts: { title, contractId, notFoundHint }
    });
    if (readError) return readError;
  }
  return runContractRequest(() => ctx.api.updateContractRider(contractId, riderId, body), {
    title,
    contractId, specific: UPDATE_RIDER_422,
    notFoundHint,
    onSuccess: (response) => {
      const rider = isObjectPayload(response.data) ? response.data : { id: riderId };
      const heading = `✅ Aditivo ${riderLabel(rider)} (#${rider.id ?? riderId}) atualizado — contrato #${contractId}`;
      return textResponse(`${formatRiderDetail(rider, { verbosity: ctx.verbosity, heading })}\n\n*As parcelas já geradas não são recalculadas.*`);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao editar aditivo', execute), completeSubcontracts };
