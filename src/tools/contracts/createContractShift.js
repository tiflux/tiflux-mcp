/**
 * Slice: create_contract_shift — cadastra um deslocamento em contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: POST /contracts/{contract_id}/shifts (via api.createContractShift)
 * → 201 `{id, name, qtd_per_period, value}`. O cliente e o do contrato; o nome
 * e unico entre os deslocamentos ativos.
 *
 * Permissao: "Gerenciar contratos" (clientes do grupo tecnico do agente) OU
 * "Gerenciar deslocamentos". Alterar/excluir exigem SO "Gerenciar deslocamentos".
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { isObjectPayload, formatShiftItem, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow, ownerScope } = require('../_shared/contractWriteErrors');
const { pickFields, missingFields } = require('./contractBody');
const { ownerLine } = require('./createContractNotification');

const SHIFT_RULES = {
  name: { type: 'string', nonBlank: true, trim: true, maxLength: 255 },
  value: { type: 'number', min: 0 },
  qtd_per_period: { type: 'int', min: 0, max: 2147483647 }
};

const SHIFT_422 = [
  {
    key: 'name', fragment: 'already have a shift with that name',
    message: 'Já existe um deslocamento ativo com esse nome para o cliente do contrato. Use outro nome ou altere o existente (update_contract_shift).'
  }
];

const CREATE_PERMISSION_HINT =
  '*Criar deslocamento exige "Gerenciar contratos" (para clientes do seu grupo técnico) ou "Gerenciar deslocamentos", + Licença Tickets.*';

const schema = {
  name: 'create_contract_shift',
  description: 'Cadastrar um deslocamento em um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API) (cliente = o do contrato): nome (único entre os deslocamentos ativos), valor por deslocamento excedente e quantidade inclusa por período. Os deslocamentos existentes aparecem em get_contract, com o ID (#). Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Requer "Gerenciar contratos" (clientes do seu grupo técnico) ou "Gerenciar deslocamentos" + Licença Tickets; alterar e excluir exigem "Gerenciar deslocamentos".',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      name: { type: 'string', description: 'Nome do deslocamento (ex.: "Centro"). Obrigatório.' },
      value: { type: 'number', description: 'Valor por deslocamento excedente (≥ 0). Obrigatório.' },
      qtd_per_period: { type: 'number', description: 'Quantidade inclusa por período (inteiro ≥ 0; 0 = nenhum incluso). Obrigatório.' }
    },
    required: ['name', 'value', 'qtd_per_period']
  }
};

/** Resumo de um deslocamento salvo (create/update). */
function formatShiftSaved(heading, owner, data) {
  const s = isObjectPayload(data) ? data : {};
  return [`**✅ ${heading}**`, '', ownerLine(owner), formatShiftItem(s).trimEnd()].join('\n');
}

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const missing = missingFields(args, ['name', 'value', 'qtd_per_period']);
  const body = bodyOrThrow(missing.length > 0
    ? { error: `Campos obrigatórios ausentes: ${missing.join(', ')}.` }
    : pickFields(args, SHIFT_RULES));
  return runContractRequest(() => ctx.api.createContractShift(owner.ownerId, body, ...ownerArgs(owner)), {
    title: `Erro ao cadastrar deslocamento no ${owner.label}`,
    ...ownerScope(owner), specific: SHIFT_422, permissionHint: CREATE_PERMISSION_HINT,
    onSuccess: (response) => textResponse(formatShiftSaved(`Deslocamento #${response.data?.id ?? '—'} cadastrado`, owner, response.data))
  });
}

module.exports = {
  name: schema.name, schema,
  execute: withValidationResponse('Erro ao cadastrar deslocamento', execute),
  SHIFT_RULES, SHIFT_422, formatShiftSaved
};
