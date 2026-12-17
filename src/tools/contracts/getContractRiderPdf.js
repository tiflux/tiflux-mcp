/**
 * Slice: get_contract_rider_pdf — PDF de um aditivo de contrato ou de grupo de contrato.
 *
 * Endpoint: GET /contracts/{contract_id}/riders/{id}/pdf ou GET /contract-groups/{contract_group_id}/riders/{id}/pdf (via
 * api.getContractRiderPdf, `responseType: 'buffer'`). A API devolve
 * `application/pdf` binario; os erros (403/404/422) vem em JSON.
 *
 * Saida (MCP 2025-11-25): `content[0]` = resumo em texto; `content[1]` =
 * EmbeddedResource com BlobResourceContents (`uri tiflux://contracts/{c}/riders/{r}.pdf`,
 * `mimeType application/pdf`, `blob` base64). O `capResult` do HandlerRegistry
 * deixa itens nao-texto intactos; o teto `PDF_MAX_BASE64_CHARS` fica abaixo do
 * limite de 6 MB da resposta sincrona da Lambda.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse, errorResponse } = require('../_shared/errors');
const { formatFileSize, escapeCell } = require('../_shared/markdown');
const { requirePositiveIdField, resolveContractOwner, ownerArgs, contractOwnerSchemaProps } = require('../_shared/contractShared');
const { runContractRequest, ownerScope, ownerNotFoundHint } = require('../_shared/contractWriteErrors');

/** ~4,5 MB de base64 (~3,4 MB de PDF) — abaixo do limite de 6 MB da Lambda. */
const PDF_MAX_BASE64_CHARS = 4_500_000;

/** Teto do nome de arquivo vindo do Content-Disposition. */
const FILE_NAME_MAX = 150;

const schema = {
  name: 'get_contract_rider_pdf',
  description: 'Baixar o PDF de um aditivo (adendo) de contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). Devolve um resumo em texto e o arquivo como recurso embutido (application/pdf, base64), pronto para o cliente MCP abrir ou salvar. O PDF traz organização, contratante, contrato, faturamento e os valores da modalidade (Horas: horas por ciclo, hora excedente, deslocamentos; Crédito: crédito mensal, valor adicional mensal e valor das horas; SaaS/Produto: itens com quantidade, valor unitário e total), no idioma do usuário. Sem a permissão de ver valores, os valores saem como "--" no PDF. IDs de aditivo em list_contract_riders. Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id. Contrato inativo ou membro de grupo responde "não encontrado" (membro: use contract_group_id). Requer "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractOwnerSchemaProps(),
      rider_id: { type: 'number', description: 'ID do aditivo (list_contract_riders). Inteiro positivo, obrigatório.' }
    },
    required: ['rider_id']
  }
};

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  return Buffer.from(typeof data === 'string' ? data : '', 'binary');
}

/** Nome do arquivo do header Content-Disposition (`filename="..."`), quando vier. */
function fileNameFrom(headers, owner, riderId) {
  const fallback = `${owner.isGroup ? 'grupo' : 'contrato'}_${owner.ownerId}_aditivo_${riderId}.pdf`;
  const disposition = headers?.['content-disposition'] || '';
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  if (!match) return fallback;
  // Header externo vai para o contexto do LLM: sem crase/quebra de linha, tamanho
  // limitado; o formatter exibe entre crases (Markdown inerte).
  const name = escapeCell(match[1].replace(/`/g, '')).slice(0, FILE_NAME_MAX);
  return name || fallback;
}

function buildPdfResult(response, owner, riderId) {
  const buffer = toBuffer(response.data);
  if (buffer.length === 0) {
    return errorResponse(`**❌ PDF do aditivo #${riderId} (${owner.label}) veio vazio**\n\n*Tente de novo; se persistir, baixe pelo portal do TiFlux.*`);
  }
  const blob = buffer.toString('base64');
  if (blob.length > PDF_MAX_BASE64_CHARS) {
    return errorResponse(
      `**❌ PDF do aditivo #${riderId} (${owner.label}) é grande demais para a resposta**\n\n` +
      `O arquivo tem ${formatFileSize(buffer.length)} e passa do limite de ~3,4 MB que o MCP consegue devolver.\n\n` +
      '*Baixe o PDF pelo portal do TiFlux (tela do contrato → aditivos).*'
    );
  }
  const fileName = fileNameFrom(response.headers, owner, riderId);
  const isPdf = buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  const lines = [
    `## PDF do aditivo #${riderId} — ${owner.label}`,
    '',
    `**Arquivo:** \`${fileName}\``,
    `**Tamanho:** ${formatFileSize(buffer.length)}`,
    '',
    '*O arquivo segue como recurso embutido (application/pdf). Sem a permissão de ver valores, os valores aparecem como "--" no PDF.*'
  ];
  if (!isPdf) lines.push('', '⚠️ *O conteúdo recebido não começa com a assinatura de PDF (%PDF-); o arquivo pode estar corrompido.*');
  const result = textResponse(lines.join('\n'));
  result.content.push({
    type: 'resource',
    resource: { uri: `tiflux://${owner.ownerType}/${owner.ownerId}/riders/${riderId}.pdf`, mimeType: 'application/pdf', blob }
  });
  return result;
}

async function execute(args, ctx) {
  const owner = resolveContractOwner(args);
  const riderId = requirePositiveIdField(args, 'rider_id');
  return runContractRequest(() => ctx.api.getContractRiderPdf(owner.ownerId, riderId, ...ownerArgs(owner)), {
    title: `Erro ao baixar o PDF do aditivo #${riderId} do ${owner.label}`,
    ...ownerScope(owner), write: false,
    notFoundHint: ownerNotFoundHint(owner, `Ou o aditivo #${riderId} não pertence a este ${owner.isGroup ? 'grupo' : 'contrato'} — confira com \`list_contract_riders\`.`),
    onSuccess: (response) => buildPdfResult(response, owner, riderId)
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao baixar o PDF do aditivo', execute), PDF_MAX_BASE64_CHARS };
