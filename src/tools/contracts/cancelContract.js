/**
 * Slice: cancel_contract — cancela um contrato de Credito, Horas ou Horas cumulativas em uma data.
 *
 * Endpoint: POST /contracts/{id}/cancel (via api.cancelContract) → 200 objeto contrato.
 * Grava o aditivo de cancelamento, desliga a renovacao automatica e agenda a
 * inativacao dos deslocamentos para o dia seguinte. Desfazer:
 * delete_contract_rider (renovacao e deslocamentos nao voltam sozinhos).
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { pickFields, missingFields } = require('./contractBody');
const { format: formatContract } = require('./getContract');

const CANCEL_422 = [
  {
    key: '*', fragment: 'already a billing for this period',
    message: (msg) => {
      const date = /from the day '([^']+)'/.exec(msg)?.[1];
      return date
        ? `Já existe faturamento neste período: o contrato só pode ser cancelado a partir de **${date}**.`
        : 'Já existe faturamento neste período: escolha uma data de cancelamento posterior ao último dia faturado.';
    }
  },
  {
    key: '*', fragment: 'appointments for this contract in open tickets',
    message: 'Há apontamentos deste contrato em tickets abertos. Feche os tickets (ou mova os apontamentos) antes de cancelar.'
  },
  {
    key: '*', fragment: 'cannot be longer than the expiration date',
    message: 'A data de cancelamento não pode passar do vencimento do contrato nem da data de reajuste (fim do último aditivo).'
  },
  {
    key: 'period', fragment: 'Start date greater than readjustment date',
    message: 'A data de cancelamento precisa ficar entre o início e o fim do último aditivo.'
  }
];

const schema = {
  name: 'cancel_contract',
  description: 'Cancelar um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API) a partir de uma data. ATENÇÃO — confirme com o usuário antes de chamar: grava o aditivo de cancelamento, desliga a renovação automática e agenda a inativação dos deslocamentos para o dia seguinte. A data (cancel_date, YYYY-MM-DD) precisa ficar entre o início e o fim do último aditivo, não pode passar do vencimento e precisa ser igual ou posterior ao último dia faturado (o erro da API informa a data mínima). Não pode haver apontamentos do contrato em tickets abertos. Para desfazer: delete_contract_rider (exclui o aditivo de cancelamento; a renovação automática e os deslocamentos não voltam sozinhos). Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      cancel_date: { type: 'string', description: 'Data do cancelamento (YYYY-MM-DD). Obrigatória.' }
    },
    required: ['contract_id', 'cancel_date']
  }
};

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const body = bodyOrThrow(missingFields(args, ['cancel_date']).length > 0
    ? { error: '`cancel_date` é obrigatório (YYYY-MM-DD).' }
    : pickFields(args, { cancel_date: { type: 'date' } }));
  return runContractRequest(() => ctx.api.cancelContract(contractId, body), {
    title: `Erro ao cancelar o contrato #${contractId}`,
    contractId, specific: CANCEL_422,
    onSuccess: (response) => {
      const contract = isObjectPayload(response.data) ? response.data : { id: contractId };
      return textResponse([
        `**✅ Contrato #${contract.id ?? contractId} cancelado em ${body.cancel_date}**`,
        '',
        formatContract(contract, ctx.verbosity),
        '',
        '*Renovação automática desligada; deslocamentos serão inativados no dia seguinte. Para desfazer, use `delete_contract_rider` ' +
          '(a renovação e os deslocamentos não voltam sozinhos).*'
      ].join('\n'));
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao cancelar contrato', execute) };
