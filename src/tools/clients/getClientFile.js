/**
 * Slice: get_client_file — um arquivo anexado ao cadastro de um cliente.
 *
 * Endpoint: GET /clients/{client_id}/files/{id} (via api.getClientFile).
 * Mesmo formato da listagem; a `url` e assinada e temporaria.
 */

const { textResponse } = require('../_shared/response');
const { apiFailureResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { escapeCell } = require('../_shared/markdown');
const { fileMeta, cleanUrl } = require('../_shared/fileMeta');
const { requirePathIdField, REQUIRED_FIELD_HINTS } = require('../_shared/validators');
const { URL_NOTE } = require('./listClientFiles');

const schema = {
  name: 'get_client_file',
  description: 'Buscar um arquivo anexado ao cadastro de um cliente: nome, tipo, tamanho e link de download temporário. IDs dos arquivos em list_client_files.',
  inputSchema: {
    type: 'object',
    properties: {
      client_id: { type: 'number', description: 'ID do cliente (search_client). Obrigatório.' },
      id: { type: 'number', description: 'ID do arquivo (list_client_files). Obrigatório.' }
    },
    required: ['client_id', 'id']
  }
};

function format(f, clientId) {
  const { type, size } = fileMeta(f);
  return [
    `## ${escapeCell(f.file_name || '—')} (#${f.id ?? '—'}) — cliente #${clientId}`,
    '',
    `**Tipo:** ${type}`,
    `**Tamanho:** ${size}`,
    `**Link:** ${cleanUrl(f.url) || '—'}`,
    '',
    URL_NOTE
  ].join('\n');
}

async function execute(args, { api }) {
  const clientId = requirePathIdField(args, 'client_id', { hint: REQUIRED_FIELD_HINTS.client_id });
  const id = requirePathIdField(args, 'id', { hint: 'Informe id com o ID do arquivo. Para achar o ID, use list_client_files com o client_id.' });

  try {
    const response = await api.getClientFile(clientId, id);
    if (response.error) {
      const tail = Number(response.status) === 404
        ? `*O cliente #${clientId} não existe ou o arquivo #${id} não pertence a ele: confira com list_client_files.*`
        : '*Verifique se você tem permissão para ver o cadastro do cliente.*';
      return apiFailureResponse(`**❌ Erro ao buscar arquivo #${id} do cliente #${clientId}**`, response, tail);
    }
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    return textResponse(format(data, clientId));
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar arquivo #${id} do cliente #${clientId}`, error);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar arquivo do cliente', execute), format };
