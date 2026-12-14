/**
 * Slice: get_contract_file — um arquivo anexado a um contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: GET /contracts/{contract_id}/files/{id} (via api.getContractFile).
 * Mesmo formato da listagem; a `url` assinada vale 72 h.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { escapeCell } = require('../_shared/markdown');
const { requirePositiveIdField, isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, contractSubresourceNotFoundHint } = require('../_shared/contractWriteErrors');
const { fileMeta, cleanUrl, URL_VALIDITY_NOTE } = require('./listContractFiles');

const schema = {
  name: 'get_contract_file',
  description: 'Buscar um arquivo anexado a um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API): nome, tipo, tamanho e link assinado para download (válido por 72 h). IDs em list_contract_files. Compartilhado (grupo de contrato): use o portal. Contrato inativo ou membro de grupo responde "não encontrado". Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      file_id: { type: 'number', description: 'ID do arquivo (list_contract_files). Inteiro positivo, obrigatório.' }
    },
    required: ['contract_id', 'file_id']
  }
};

function formatFile(f, contractId) {
  const { type, size } = fileMeta(f);
  return [
    `## ${escapeCell(f.file_name || '—')} (#${f.id ?? '—'}) — contrato #${contractId}`,
    '',
    `**Tipo:** ${type}`,
    `**Tamanho:** ${size}`,
    `**Link:** ${cleanUrl(f.url) || '—'}`,
    '',
    URL_VALIDITY_NOTE
  ].join('\n');
}

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const fileId = requirePositiveIdField(args, 'file_id');
  return runContractRequest(() => ctx.api.getContractFile(contractId, fileId), {
    title: `Erro ao buscar arquivo #${fileId} do contrato #${contractId}`,
    contractId, write: false,
    notFoundHint: contractSubresourceNotFoundHint(contractId, `Ou o arquivo #${fileId} não pertence a este contrato — confira com \`list_contract_files\`.`),
    onSuccess: (response) => textResponse(formatFile(isObjectPayload(response.data) ? response.data : {}, contractId))
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar arquivo do contrato', execute) };
