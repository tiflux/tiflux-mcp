/**
 * Slice: update_contract_notification — liga/desliga os gatilhos de um aviso de
 * vencimento/reajuste de contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: PUT /contracts/{contract_id}/notifications/{id} (via
 * api.updateContractNotification) → 200. So `cancellation` e `readjust` sao
 * editaveis; e-mail e antecedencia nao (excluir e recriar). `email`/`period`
 * nos argumentos sao ignorados e a resposta avisa.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, ownerScope } = require('../_shared/contractWriteErrors');
const { pickFields } = require('./contractBody');
const { formatNotificationSaved, NOTIFICATION_RULES } = require('./createContractNotification');

const EDITABLE_RULES = { cancellation: NOTIFICATION_RULES.cancellation, readjust: NOTIFICATION_RULES.readjust };

const schema = {
  name: 'update_contract_notification',
  description: 'Alterar os gatilhos de um aviso de vencimento/reajuste de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API): cancellation (aviso de VENCIMENTO do contrato) e readjust (aviso de reajuste). E-mail e antecedência NÃO mudam por aqui — para trocá-los, exclua o aviso (delete_contract_notification) e crie outro (create_contract_notification). O ID do aviso aparece em get_contract ("Avisos de vencimento e reajuste", número após "#"). Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      notification_id: { type: 'number', description: 'ID do aviso (get_contract). Inteiro positivo, obrigatório.' },
      cancellation: { type: 'boolean', description: 'Avisar o VENCIMENTO do contrato.' },
      readjust: { type: 'boolean', description: 'Avisar o reajuste (fim do último aditivo).' }
    },
    required: ['notification_id']
  }
};

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const notificationId = requirePositiveIdField(args, 'notification_id');
  const body = bodyOrThrow(pickFields(args, EDITABLE_RULES));
  const ignored = ['email', 'period'].filter(f => args[f] !== undefined);
  if (Object.keys(body).length === 0) {
    bodyOrThrow({ error: 'Nenhum campo para alterar. Informe cancellation e/ou readjust (true/false).' },
      ignored.length > 0 ? 'E-mail e antecedência não são editáveis: exclua o aviso com delete_contract_notification e crie outro com create_contract_notification.' : undefined);
  }
  return runContractRequest(() => ctx.api.updateContractNotification(owner.ownerId, notificationId, body, ...ownerArgs(owner)), {
    title: `Erro ao alterar o aviso #${notificationId} do ${owner.label}`,
    ...ownerScope(owner),
    notFoundHint: `*O aviso #${notificationId} não existe no ${owner.label} (ou o ${owner.isGroup ? 'grupo' : 'contrato'} não existe/é de outra organização). Confira os avisos em \`${owner.isGroup ? 'get_contract_group' : 'get_contract'}\`.*`,
    onSuccess: (response) => {
      let text = formatNotificationSaved(`Aviso #${notificationId} atualizado`, owner, response.data);
      if (ignored.length > 0) {
        text += `\n\n⚠️ *Ignorado: ${ignored.join(', ')} — e-mail e antecedência não são editáveis. Para trocá-los, exclua e recrie o aviso.*`;
      }
      return textResponse(text);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao alterar aviso de contrato', execute) };
