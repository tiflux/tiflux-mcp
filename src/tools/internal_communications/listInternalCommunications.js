/**
 * Slice: list_internal_communications — lista comunicacoes internas de um ticket.
 *
 * Endpoint: GET /tickets/{ticket_number}/internal_communications (via api.listInternalCommunications).
 * Formato da resposta: paginacao heuristica (data.length === limit ? proxima : ultima)
 * e trecho em texto puro de 150 chars por comunicacao (<img> vira [imagem]).
 * A view :index traz so files_count; imagens e anexos com link ficam no get.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireTicketNumber } = require('../_shared/validators');
const { footer, pagination, dateTime, pageCountLabel } = require('../_shared/format');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { stripHtml, decodeHtmlEntities } = require('../_shared/markdown');

const FILES_HINT = ' (use get_internal_communication para baixar)';

/** Fim da tag que abre em `start` (indice do `>`), ignorando `>` dentro de aspas; -1 se nao fecha. */
function tagEnd(html, start) {
  let quote = null;
  for (let j = start; j < html.length; j++) {
    const c = html[j];
    if (quote) { if (c === quote) quote = null; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return j;
  }
  return -1;
}

/** Inicio do proximo `<img` (sem caixa) a partir de `from`; -1 se nao ha. Sem toLowerCase do texto inteiro. */
function nextImg(html, from) {
  for (let j = html.indexOf('<', from); j !== -1; j = html.indexOf('<', j + 1)) {
    if (html.slice(j + 1, j + 4).toLowerCase() === 'img') return j;
  }
  return -1;
}

/**
 * Marca cada <img ...> como [imagem] antes de remover as tags (passada unica, sem regex).
 * Indices sempre sobre o proprio html (toLowerCase do texto todo muda o comprimento em
 * alguns caracteres, ex.: 'İ'), e `>` dentro de atributo entre aspas nao fecha a tag.
 */
function markImages(html) {
  let out = '';
  let i = 0;
  while (i < html.length) {
    const start = nextImg(html, i);
    if (start === -1) { out += html.slice(i); break; }
    const end = tagEnd(html, start);
    if (end === -1) { out += html.slice(i); break; }
    out += `${html.slice(i, start)} [imagem] `;
    i = end + 1;
  }
  return out;
}

/** Trecho em texto puro (150 chars), com [imagem] no lugar de cada imagem colada e entidades (&nbsp;, &gt;) decodificadas. */
function communicationExcerpt(html) {
  if (!html) return 'Conteúdo não disponível';
  // strip → decode (sem 2o strip): `&lt;`/`&gt;` decodificados sao texto do usuario
  // (`se x &lt; 10 e y &gt; 5`); re-strip apagaria o que fica entre eles. Trecho e texto para LLM.
  let content = decodeHtmlEntities(stripHtml(markImages(String(html)))).replace(/\s+/g, ' ').trim();
  if (content.length > 150) content = content.substring(0, 150) + '...';
  return content;
}

const schema = {
  name: 'list_internal_communications',
  description: 'Listar comunicações internas existentes em um ticket específico. Mostra quantos arquivos cada comunicação tem e marca [imagem] no trecho; para ver e baixar imagens e anexos, use get_internal_communication com o ID.',
  inputSchema: {
    type: 'object',
    properties: {
      ticket_number: {
        type: 'string',
        description: 'Número do ticket para listar as comunicações internas'
      },
      ...paginationSchemaProperties()
    },
    required: ['ticket_number']
  }
};

function formatCommunicationsList(ticket_number, communications, offset, limit, verbosity, total) {
  let text = `**📋 Comunicações Internas do Ticket #${ticket_number}** (${pageCountLabel(communications.length, total)})\n\n`;

  let hintShown = false;
  communications.forEach((comm, index) => {
    const commId = comm.id || 'N/A';
    const authorName = comm.user?.name || 'Autor não informado';
    const createdAt = comm.created_at ? dateTime(comm.created_at, verbosity) : 'Data não informada';

    const content = communicationExcerpt(comm.text);

    let filesInfo = '';
    if (comm.files_count && comm.files_count > 0) {
      // Dica uma vez por pagina, na 1a comunicacao com arquivo (sem repetir).
      filesInfo = ` 📎 ${comm.files_count} arquivo(s)${hintShown ? '' : FILES_HINT}`;
      hintShown = true;
    }

    text += `**${index + 1}. Comunicação #${commId}**\n` +
            `   👤 **Autor:** ${authorName}\n` +
            `   📅 **Data:** ${createdAt}${filesInfo}\n` +
            `   💬 **Conteúdo:** ${content}\n\n`;
  });

  const currentOffset = parseInt(offset) || 1;
  const currentLimit = parseInt(limit) || 20;
  const v = verbosity || 'rich';
  const paginationInfo = pagination({ offset: currentOffset, limit: currentLimit, count: communications.length, total, unit: 'comunicações' }, v);
  const footerStr = footer(v);
  const sep = footerStr ? '\n' : '';
  return `${text}${paginationInfo}${sep}${footerStr}`;
}

async function execute(args, { api, verbosity }) {
  const { offset = 1, limit = 20 } = args;

  const ticket_number = requireTicketNumber(args);

  try {
    const response = await api.listInternalCommunications(ticket_number, offset, limit);

    if (response.error) {
      return errorResponse(
        `**❌ Erro ao listar comunicações internas**\n\n` +
        `**Ticket:** #${ticket_number}\n` +
        `**Código:** ${response.status}\n` +
        `**Mensagem:** ${response.error}\n\n` +
        `*Verifique se o ticket existe e se você tem permissão para visualizar comunicações internas.*`
      );
    }

    const communications = response.data || [];

    if (communications.length === 0) {
      return textResponse(
        `**📋 Nenhuma comunicação interna encontrada**\n\n` +
        `**Ticket:** #${ticket_number}\n` +
        `**Página:** ${offset}\n\n` +
        `*Este ticket ainda não possui comunicações internas ou você chegou ao final da lista.*`
      );
    }

    return textResponse(formatCommunicationsList(ticket_number, communications, offset, limit, verbosity, response.total));
  } catch (error) {
    return toolErrorResponse(`Erro ao listar comunicações internas do ticket #${ticket_number}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar comunicações internas do ticket', execute), format: formatCommunicationsList };
