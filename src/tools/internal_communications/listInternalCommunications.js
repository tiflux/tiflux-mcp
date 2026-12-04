/**
 * Slice: list_internal_communications — lista comunicacoes internas de um ticket.
 *
 * Endpoint: GET /tickets/{ticket_number}/internal_communications (via api.listInternalCommunications).
 * Formato da resposta: paginacao heuristica (data.length === limit ? proxima : ultima)
 * e truncamento HTML em 150 chars por comunicacao.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireTicketNumber } = require('../_shared/validators');
const { footer, pagination, dateTime, pageCountLabel } = require('../_shared/format');
const { paginationSchemaProperties } = require('../_shared/schemaProps');

const schema = {
  name: 'list_internal_communications',
  description: 'Listar comunicações internas existentes em um ticket específico',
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

  communications.forEach((comm, index) => {
    const commId = comm.id || 'N/A';
    const authorName = comm.user?.name || 'Autor não informado';
    const createdAt = comm.created_at ? dateTime(comm.created_at, verbosity) : 'Data não informada';

    let content = '';
    if (comm.text) {
      content = comm.text.replace(/<[^>]*>/g, '').trim();
      if (content.length > 150) {
        content = content.substring(0, 150) + '...';
      }
    } else {
      content = 'Conteúdo não disponível';
    }

    let filesInfo = '';
    if (comm.files_count && comm.files_count > 0) {
      filesInfo = ` 📎 ${comm.files_count} arquivo(s)`;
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
