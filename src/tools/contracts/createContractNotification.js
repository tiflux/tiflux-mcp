/**
 * Slice: create_contract_notification — aviso por e-mail de vencimento e/ou
 * reajuste de um contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: POST /contracts/{contract_id}/notifications (via
 * api.createContractNotification) → 201 `{id, email, period, cancellation, readjust}`.
 * `cancellation` e o aviso de VENCIMENTO do contrato (nao de cancelamento);
 * `readjust` avisa o fim do ultimo aditivo (reajuste). Omitidos, a API aplica
 * true — o slice nao envia default proprio.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, isObjectPayload, formatNotificationItem } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { pickFields, missingFields } = require('./contractBody');

const NOTIFICATION_RULES = {
  email: { type: 'string', nonBlank: true, trim: true, maxLength: 255 },
  period: { type: 'int', min: 1, max: 999999999 },
  cancellation: { type: 'bool' },
  readjust: { type: 'bool' }
};

const schema = {
  name: 'create_contract_notification',
  description: 'Cadastrar um aviso por e-mail de vencimento e/ou reajuste em um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API): o e-mail recebe o aviso `period` dias antes. cancellation = aviso de VENCIMENTO do contrato (não é de cancelamento); readjust = aviso de reajuste (fim do último aditivo). Os dois valem true quando omitidos. E-mail e antecedência não podem ser alterados depois (exclua e recrie). Os avisos existentes aparecem em get_contract, com o ID (#). Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      email: { type: 'string', description: 'E-mail que recebe o aviso (até 255 caracteres). Obrigatório.' },
      period: { type: 'number', description: 'Antecedência em dias (inteiro ≥ 1). Obrigatório.' },
      cancellation: { type: 'boolean', description: 'Avisar o VENCIMENTO do contrato (padrão true na API).' },
      readjust: { type: 'boolean', description: 'Avisar o reajuste — fim do último aditivo (padrão true na API).' }
    },
    required: ['contract_id', 'email', 'period']
  }
};

/** Resumo de um aviso salvo (create/update). */
function formatNotificationSaved(heading, contractId, data) {
  const n = isObjectPayload(data) ? data : {};
  return [
    `**✅ ${heading}**`,
    '',
    `**Contrato:** #${contractId}`,
    formatNotificationItem(n).trimEnd(),
    '',
    '*"vencimento" = aviso de fim da vigência do contrato; "reajuste" = aviso de fim do último aditivo.*'
  ].join('\n');
}

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const missing = missingFields(args, ['email', 'period']);
  const body = bodyOrThrow(missing.length > 0
    ? { error: `Campos obrigatórios ausentes: ${missing.join(', ')}.` }
    : pickFields(args, NOTIFICATION_RULES));
  return runContractRequest(() => ctx.api.createContractNotification(contractId, body), {
    title: `Erro ao cadastrar aviso no contrato #${contractId}`,
    contractId,
    onSuccess: (response) => textResponse(formatNotificationSaved(`Aviso #${response.data?.id ?? '—'} cadastrado`, contractId, response.data))
  });
}

module.exports = {
  name: schema.name, schema,
  execute: withValidationResponse('Erro ao cadastrar aviso de contrato', execute),
  formatNotificationSaved, NOTIFICATION_RULES
};
