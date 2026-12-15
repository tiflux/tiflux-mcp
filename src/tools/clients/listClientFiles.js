/**
 * Slice: list_client_files — arquivos anexados ao cadastro de um cliente.
 *
 * Endpoint: GET /clients/{client_id}/files (via api.listClientFiles), com X-Total-Items.
 * Resposta: [{ id, file_name, content_type, size, url }]. A `url` e assinada e
 * temporaria; o compact omite a URL (use get_client_file para obte-la).
 * Upload e exclusao ficaram fora (upload na spec congelada 2026-08-27-upload-anexos-via-url).
 */

const { textResponse } = require('../_shared/response');
const { apiFailureResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { renderList, listVerbosity } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { fileMeta, cleanUrl } = require('../_shared/fileMeta');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { requirePathIdField, parsePageArgs, REQUIRED_FIELD_HINTS } = require('../_shared/validators');

const URL_NOTE = '_Links de download temporários: consulte de novo para obter um link novo._';
const COMPACT_URL_NOTE = '_Links omitidos no modo compacto: use `get_client_file` para o link de download._';

const schema = {
  name: 'list_client_files',
  description: 'Listar os arquivos anexados ao cadastro de um cliente: ID, nome, tipo, tamanho e link de download temporário (no modo compacto o link é omitido; use get_client_file). Só leitura: enviar ou excluir arquivo ou logo do cliente não é possível pelo MCP. client_id vem de search_client.',
  inputSchema: {
    type: 'object',
    properties: {
      client_id: { type: 'number', description: 'ID do cliente (search_client). Obrigatório.' },
      ...paginationSchemaProperties()
    },
    required: ['client_id']
  }
};

function formatFileItem(f, verbosity) {
  const { type, size } = fileMeta(f);
  const name = escapeCell(f.file_name || '—');
  if (verbosity === 'compact') return `#${f.id ?? '—'} ${name} | ${type} | ${size}\n`;
  const url = cleanUrl(f.url);
  const urlLine = url ? `  ${url}\n` : '';
  return `- **${name}** (#${f.id ?? '—'}) · ${type} · ${size}\n${urlLine}`;
}

function format(clientId, items, { total, offset, limit, verbosity, notice = '' } = {}) {
  const text = renderList({
    items,
    title: `Arquivos do cliente #${clientId}`,
    emptyMessage: `**Nenhum arquivo anexado ao cliente #${clientId}.**`,
    renderItem: (f) => formatFileItem(f, verbosity),
    total, offset, limit, unit: 'arquivos', verbosity
  });
  if (!items?.length) return text;
  return `${text}\n${verbosity === 'compact' ? COMPACT_URL_NOTE : URL_NOTE}${notice}`;
}

async function execute(args, ctx) {
  const clientId = requirePathIdField(args, 'client_id', { hint: REQUIRED_FIELD_HINTS.client_id });
  const page = parsePageArgs(args);

  try {
    const response = await ctx.api.listClientFiles(clientId, page);
    if (response.error) {
      const tail = Number(response.status) === 404
        ? '*Cliente não encontrado: confira o client_id com search_client.*'
        : '*Verifique se você tem permissão para ver o cadastro do cliente.*';
      return apiFailureResponse(`**❌ Erro ao listar arquivos do cliente #${clientId}**`, response, tail);
    }

    const items = Array.isArray(response.data) ? response.data : [];
    const { verbosity, notice } = listVerbosity(ctx, items.length);
    return textResponse(format(clientId, items, { total: response.total, offset: page.offset, limit: page.limit, verbosity, notice }));
  } catch (error) {
    return toolErrorResponse(`Erro ao listar arquivos do cliente #${clientId}`, error);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar arquivos do cliente', execute), format, URL_NOTE };
