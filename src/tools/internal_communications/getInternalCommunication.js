/**
 * Slice: get_internal_communication — retorna uma comunicacao interna especifica.
 *
 * Endpoint: GET /tickets/{ticket_number}/internal_communications/{id}
 *   (via api.getInternalCommunication).
 * Texto em Markdown (imagens coladas viram ![nome](url)), com teto de 40.000 caracteres,
 * e os anexos de `files[]` com link de download. A API assina as URLs (texto e anexos)
 * na hora da leitura, com validade de 72h.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireTicketNumber, requirePathIdField } = require('../_shared/validators');
const { htmlToMarkdown } = require('../_shared/htmlToMarkdown');
const { RESPONSE_ITEM_BUDGET } = require('../_shared/format');

const LINKS_VALIDITY_NOTE = '*Links válidos por 72 horas a partir desta consulta. Depois disso, chame get_internal_communication de novo para gerar links novos.*';

/**
 * Texto da comunicacao em Markdown, com teto de RESPONSE_ITEM_BUDGET e aviso (padrao get_ticket_answer).
 * @returns {{ text: string, cut: boolean }}
 */
function communicationContent(html) {
  if (!html) return { text: 'Conteúdo não disponível', cut: false };
  const md = htmlToMarkdown(String(html)).trim();
  if (!md) return { text: 'Conteúdo não disponível', cut: false };
  if (md.length <= RESPONSE_ITEM_BUDGET) return { text: md, cut: false };
  return {
    text: `${md.slice(0, RESPONSE_ITEM_BUDGET)}…\n\n*⚠️ Comunicação cortada em ${RESPONSE_ITEM_BUDGET.toLocaleString('pt-BR')} de ${md.length.toLocaleString('pt-BR')} caracteres; para o texto completo, abra o ticket no TiFlux.*`,
    cut: true
  };
}

/**
 * Texto livre de quem subiu o arquivo (nome, valor nao-URL) em uma linha so e sem
 * Markdown ativo: quebra de linha vira espaco e `\ * [ ] ` < >` sao escapados (com `[`/`]`
 * escapados, `(` e `_` nao abrem link nem enfeite: ficam como estao, e o nome continua legivel).
 */
function inlineText(value) {
  return String(value).replace(/[\r\n]+/g, ' ').replace(/[\\*[\]`<>]/g, '\\$&').trim();
}

/** `(`, `)` e espaco quebram o [Download](url) do Markdown: codifica so esses. */
function markdownUrl(url) {
  return url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
}

/** Tamanho legivel: abaixo de 1 KB em bytes (antes saia "0 KB"). */
function sizeLabel(size) {
  return size < 1024 ? `${size} B` : `${Math.round(size / 1024)} KB`;
}

/** Secao de anexos (files[] da view :show). So URL http(s) vira link clicavel. */
function filesSection(files) {
  if (!Array.isArray(files) || files.length === 0) return '';
  let out = `\n\n**📎 Arquivos Anexados (${files.length}):**\n`;
  files.forEach((file, idx) => {
    const fileName = inlineText(file.file_name || file.filename || `arquivo-${idx + 1}`);
    const fileId = file.id !== undefined && file.id !== null ? ` (file_id: ${file.id})` : '';
    const fileSize = file.size ? ` (${sizeLabel(file.size)})` : '';
    const fileType = file.content_type ? ` — ${inlineText(file.content_type)}` : '';
    let fileUrl = '';
    if (typeof file.url === 'string' && /^https?:\/\//i.test(file.url)) fileUrl = `\n   🔗 [Download](${markdownUrl(file.url)})`;
    else if (file.url) fileUrl = `\n   Link indisponível: ${inlineText(file.url)}`;
    out += `\n${idx + 1}. **${fileName}**${fileId}${fileSize}${fileType}${fileUrl}`;
  });
  return out;
}

/** Texto em Markdown tem imagem (![alt](url))? */
function hasImage(md) {
  return md.includes('![');
}

const schema = {
  name: 'get_internal_communication',
  description: 'Obter uma comunicação interna pelo ID, com o texto completo em Markdown, as imagens coladas no texto como ![nome](url) e os arquivos anexados com nome e link de download. Use esta tool para baixar imagens e anexos de uma comunicação: list_internal_communications só mostra quantos arquivos há. Os links valem 72 horas a partir da consulta: se venceram, chame esta tool de novo. Arquivos de comunicação interna não aparecem em get_ticket_files.',
  inputSchema: {
    type: 'object',
    properties: {
      ticket_number: {
        type: 'string',
        description: 'Número do ticket da comunicação interna'
      },
      communication_id: {
        type: 'string',
        description: 'ID da comunicação interna a ser obtida'
      }
    },
    required: ['ticket_number', 'communication_id']
  }
};

async function execute(args, { api }) {
  const ticket_number = requireTicketNumber(args);
  const communication_id = requirePathIdField(args, 'communication_id', { hint: 'Informe communication_id com o ID da comunicação interna. Para achar o ID, use list_internal_communications com o ticket_number.' });

  try {
    const response = await api.getInternalCommunication(ticket_number, communication_id);

    if (response.error) {
      return errorResponse(
        `**❌ Erro ao buscar comunicação interna**\n\n` +
        `**Ticket:** #${ticket_number}\n` +
        `**Comunicação ID:** ${communication_id}\n` +
        `**Código:** ${response.status}\n` +
        `**Mensagem:** ${response.error}\n\n` +
        `*Verifique se o ticket e a comunicação existem e se você tem permissão para visualizar.*`
      );
    }

    const communication = response.data;

    const { text: communicationText, cut } = communicationContent(communication.text);
    const files = filesSection(communication.files);
    const validity = files || hasImage(communicationText) ? `\n\n${LINKS_VALIDITY_NOTE}` : '';

    return textResponse(
      `**📋 Comunicação Interna #${communication.id}**\n\n` +
      `${communicationText}${files}${validity}\n\n` +
      (cut ? `*✅ Comunicação obtida da API TiFlux (texto cortado; veja o aviso acima)*` : `*✅ Texto completo obtido da API TiFlux*`)
    );
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar comunicação interna #${communication_id} do ticket #${ticket_number}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar comunicação interna', execute) };
