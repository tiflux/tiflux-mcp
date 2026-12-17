/**
 * Slice: list_contract_files — arquivos anexados a um contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: GET /contracts/{contract_id}/files (via api.listContractFiles).
 * Array puro na ordem de upload, sem paginacao. A `url` e assinada e vale 72 h;
 * o modo compact omite a URL (use get_contract_file para obte-la).
 * O upload (POST) ficou fora desta spec (spec congelada 2026-08-27-upload-anexos-via-url).
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { listVerbosity, renderUnpagedList } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { fileMeta, cleanUrl } = require('../_shared/fileMeta');
const { resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, ownerScope } = require('../_shared/contractWriteErrors');
const { listTail } = require('./riderFormat');

const URL_VALIDITY_NOTE = '_Links assinados, válidos por 72 h — consulte de novo para obter um link novo._';

const schema = {
  name: 'list_contract_files',
  description: 'Listar os arquivos anexados a um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API), na ordem de upload: ID, nome, tipo, tamanho e link assinado para download (válido por 72 h; no modo compacto o link é omitido — use get_contract_file). Use o ID (#) em get_contract_file e delete_contract_file. Envio de arquivo novo não é suportado pelo MCP (use o portal). Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Contrato inativo ou membro de grupo responde "não encontrado". Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps()
    },
    required: []
  }
};

function formatFileItem(f, verbosity) {
  const { type, size } = fileMeta(f);
  const name = escapeCell(f.file_name || '—');
  if (verbosity === 'compact') return `#${f.id ?? '—'} ${name} | ${type} | ${size}\n`;
  const url = cleanUrl(f.url);
  const urlLine = url ? '  ' + url + '\n' : '';
  return `- **${name}** (#${f.id ?? '—'}) · ${type} · ${size}\n${urlLine}`;
}

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  return runContractRequest(() => ctx.api.listContractFiles(owner.ownerId, ...ownerArgs(owner)), {
    title: `Erro ao listar arquivos do ${owner.label}`,
    ...ownerScope(owner), write: false,
    onSuccess: (response) => {
      const items = Array.isArray(response.data) ? response.data : [];
      const { verbosity, notice } = listVerbosity(ctx, items.length);
      const note = verbosity === 'compact' ? '_Links omitidos no modo compacto — use `get_contract_file` para o link (válido por 72 h)._' : URL_VALIDITY_NOTE;
      const text = renderUnpagedList({
        title: `Arquivos do ${owner.label}`,
        items,
        renderItem: (f) => formatFileItem(f, verbosity),
        emptyMessage: `**Nenhum arquivo anexado ao ${owner.label}.**`,
        noun: 'arquivos',
        tail: listTail(notice, verbosity, note)
      });
      return textResponse(text);
    }
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar arquivos do contrato', execute), formatFileItem, cleanUrl, fileMeta, URL_VALIDITY_NOTE };
