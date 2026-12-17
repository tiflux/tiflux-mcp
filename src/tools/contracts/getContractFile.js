/**
 * Slice: get_contract_file — um arquivo anexado a um contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: GET /contracts/{contract_id}/files/{id} (via api.getContractFile).
 * Mesmo formato da listagem; a `url` assinada vale 72 h.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { escapeCell } = require('../_shared/markdown');
const { requirePositiveIdField, isObjectPayload, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, ownerScope, ownerNotFoundHint } = require('../_shared/contractWriteErrors');
const { fileMeta, cleanUrl, URL_VALIDITY_NOTE } = require('./listContractFiles');

const schema = {
  name: 'get_contract_file',
  description: 'Buscar um arquivo anexado a um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API): nome, tipo, tamanho e link assinado para download (válido por 72 h). IDs em list_contract_files. Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Contrato inativo ou membro de grupo responde "não encontrado". Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      file_id: { type: 'number', description: 'ID do arquivo (list_contract_files). Inteiro positivo, obrigatório.' }
    },
    required: ['file_id']
  }
};

function formatFile(f, ownerLabel) {
  const { type, size } = fileMeta(f);
  return [
    `## ${escapeCell(f.file_name || '—')} (#${f.id ?? '—'}) — ${ownerLabel}`,
    '',
    `**Tipo:** ${type}`,
    `**Tamanho:** ${size}`,
    `**Link:** ${cleanUrl(f.url) || '—'}`,
    '',
    URL_VALIDITY_NOTE
  ].join('\n');
}

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const fileId = requirePositiveIdField(args, 'file_id');
  return runContractRequest(() => ctx.api.getContractFile(owner.ownerId, fileId, ...ownerArgs(owner)), {
    title: `Erro ao buscar arquivo #${fileId} do ${owner.label}`,
    ...ownerScope(owner), write: false,
    notFoundHint: ownerNotFoundHint(owner, `Ou o arquivo #${fileId} não pertence a este contrato — confira com \`list_contract_files\`.`),
    onSuccess: (response) => textResponse(formatFile(isObjectPayload(response.data) ? response.data : {}, owner.label))
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar arquivo do contrato', execute) };
