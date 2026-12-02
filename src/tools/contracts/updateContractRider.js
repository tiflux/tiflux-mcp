/**
 * Slice: update_contract_rider — edita os valores do ULTIMO aditivo de um
 * contrato de Credito, Horas ou Horas cumulativas (sem faturamento).
 *
 * Endpoint: PUT /contracts/{contract_id}/riders/{id} (via api.updateContractRider) → 200.
 * Campos: value, discount_value, description, qtd_hours, surplus_hour_value (Horas);
 * tax, internal_value, external_value, remote_value (Credito). Valor-hora de Credito
 * com apontamentos no aditivo e travado pela API (422 traduzido em UPDATE_RIDER_422).
 * As parcelas nao sao regeneradas.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, contractSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');
const { pickFields, CONTRACT_RIDER_RULES } = require('./contractBody');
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
  remote_value: CONTRACT_RIDER_RULES.remote_value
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
  description: 'Editar os valores do ÚLTIMO aditivo (adendo) de um contrato de Crédito, Horas ou Horas cumulativas, desde que ele não tenha faturamento: value, discount_value e description; em Horas e Horas cumulativas, qtd_hours e surplus_hour_value; em Crédito, tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota) — só os informados. Em Crédito, o valor da hora não muda em aditivo que já tem apontamentos (os apontamentos seriam recalculados): gere um novo aditivo com create_contract_rider. As parcelas já geradas não são recalculadas. O ciclo de acúmulo (Horas cumulativas) não muda aqui: gere um novo aditivo com create_contract_rider. Aditivo anterior ou já faturado é recusado — nesse caso gere um novo aditivo com create_contract_rider. get_contract_rider mostra se o aditivo é editável. Livre, Compartilhado, SaaS/Produto e Por atendimento ainda não são atendidos pela API. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      rider_id: { type: 'number', description: 'ID do último aditivo (list_contract_riders). Inteiro positivo, obrigatório.' },
      value: { type: 'number', description: 'Valor mensal (≥ 0; em Crédito: crédito mensal).' },
      discount_value: { type: 'number', description: 'Desconto em valor (≥ 0).' },
      description: { type: 'string', description: 'Descrição do aditivo (até 5000 caracteres).' },
      qtd_hours: { type: 'number', description: 'SÓ Horas e Horas cumulativas: horas por ciclo de fechamento (> 0).' },
      surplus_hour_value: { type: 'number', description: 'SÓ Horas e Horas cumulativas: valor da hora excedente (≥ 0).' },
      tax: { type: 'number', description: 'SÓ Crédito: valor adicional mensal (≥ 0).' },
      internal_value: { type: 'number', description: 'SÓ Crédito: valor da hora interna (≥ 0). Travado se o aditivo já tem apontamentos.' },
      external_value: { type: 'number', description: 'SÓ Crédito: valor da hora externa (≥ 0). Travado se o aditivo já tem apontamentos.' },
      remote_value: { type: 'number', description: 'SÓ Crédito: valor da hora remota (≥ 0). Travado se o aditivo já tem apontamentos.' }
    },
    required: ['contract_id', 'rider_id']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const riderId = requirePositiveIdField(args, 'rider_id');
  const body = bodyOrThrow(pickFields(args, EDITABLE_RULES));
  if (Object.keys(body).length === 0) {
    bodyOrThrow({ error: `Nenhum campo para alterar. Informe ao menos um entre: ${Object.keys(EDITABLE_RULES).join(', ')}.` });
  }
  return runContractRequest(() => ctx.api.updateContractRider(contractId, riderId, body), {
    title: `Erro ao editar o aditivo #${riderId} do contrato #${contractId}`,
    contractId, specific: UPDATE_RIDER_422,
    notFoundHint: contractSubresourceNotFoundHint(contractId, `Ou o aditivo #${riderId} não pertence a este contrato — confira com \`list_contract_riders\`.`),
    onSuccess: (response) => {
      const rider = isObjectPayload(response.data) ? response.data : { id: riderId };
      const heading = `✅ Aditivo ${riderLabel(rider)} (#${rider.id ?? riderId}) atualizado — contrato #${contractId}`;
      return textResponse(`${formatRiderDetail(rider, { verbosity: ctx.verbosity, heading })}\n\n*As parcelas já geradas não são recalculadas.*`);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao editar aditivo', execute) };
