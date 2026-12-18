/**
 * Slice: delete_appointment — exclui um apontamento de um ticket pelo ID.
 *
 * Endpoint: DELETE /tickets/{ticket_number}/appointments/{id} (via api.deleteAppointment) → 204.
 * Spec: .docs/specs/.done/2026-12-17-excluir-apontamento-ordem-chats-arquivados-atendente-inativo/
 *
 * Fluxo:
 *   1. Confere antes (readBefore, como no update_appointment): ausente com a lista terminada → erro
 *      sem DELETE. Leitura falhou (erro da API ou excecao) → erro sem DELETE (fail-closed, decisao
 *      do dono em 2026-12-18, achado 1 da revisao do PR #183). So no teto de 5 paginas cheias segue
 *      para o DELETE sem resumo e a API decide o 404.
 *   2. DELETE sem retry (NO_RETRY no transporte). Timeout/rede → resultado incerto.
 *   3. 204 → confirmacao + resumo do que foi apagado + "duracao do ticket recalculada".
 */

const { textResponse } = require('../_shared/response');
const {
  apiFailureResponse, errorResponse, toolErrorResponse, withValidationResponse,
  extractApiErrorCode, extractApiErrorDetail, TICKETS_LICENSE_ERROR_CODE, ticketsLicenseErrorResponse
} = require('../_shared/errors');
const { requireTicketNumber, requirePathIdField } = require('../_shared/validators');
const { valorizationSummaryLine } = require('./appointmentFormat');
const { durationMinutes, formatMinutes } = require('./appointmentMath');
const { readBefore, notFoundInTicketResponse, deniedReason } = require('./appointmentLookup');

const DESCRIPTION_MAX = 300;
const UNCERTAIN_STATUSES = new Set(['TIMEOUT', 'CONNECTION_ERROR']);
// 422 do before_destroy (`at_least_one_appointment`): ticket fechado com 1 apontamento so.
const LAST_APPOINTMENT_FRAGMENT = 'closed ticket must have at least one appointment';
const GENERIC_DENIED_FRAGMENT = 'not authorized';

const schema = {
  name: 'delete_appointment',
  description: 'Excluir um apontamento de um ticket pelo ID. Use só quando o usuário pedir para apagar/excluir; para corrigir horário, data ou contrato, use update_appointment. Para achar o appointment_id, chame list_appointments do ticket e confirme com o usuário qual apontamento apagar (data e horário). Exclui um por chamada. A API recusa em ticket faturado ou com SLA pausado, e não exclui o último apontamento de ticket fechado. Ticket fechado exige "Editar valores de tickets fechados"; apontamento de outra pessoa exige "Editar apontamentos de todos". Se não conseguir conferir o apontamento no ticket antes, nada é excluído: tente de novo. Não dá para desfazer. A resposta repete o que foi apagado (data, horário, duração, atendente).',
  inputSchema: {
    type: 'object',
    properties: {
      ticket_number: {
        type: 'string',
        description: 'Número do ticket do apontamento (só dígitos; "#123" é aceito). Para achar o número, use list_tickets.'
      },
      appointment_id: {
        type: 'integer',
        description: 'ID do apontamento a excluir. Para achar o ID, use list_appointments do ticket.'
      }
    },
    required: ['ticket_number', 'appointment_id']
  }
};

function cut(text, max) {
  const s = text || '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** Resumo do apontamento apagado (data, horario, duracao, atendente, valorizacao, descricao). */
function deletedSummary(appointment) {
  const initTime = appointment.init_time || '?';
  const endTime = appointment.end_time || '?';
  const minutes = durationMinutes(appointment.init_time, appointment.end_time);
  let text =
    `**Data:** ${appointment.date || 'N/A'}\n` +
    `**Horário:** ${initTime} - ${endTime}` + (minutes ? ` (duração ${formatMinutes(minutes)})` : '') + '\n' +
    `**Atendente:** ${appointment.user?.name || 'Usuário não informado'}\n`;
  if (appointment.external_user_name) text += `**Executor externo:** ${appointment.external_user_name}\n`;
  text += valorizationSummaryLine(appointment);
  if (appointment.description) text += `**Descrição:** ${cut(appointment.description, DESCRIPTION_MAX)}\n`;
  return text;
}

function formatDeleted({ ticketNumber, appointmentId, before }) {
  let text = `**✅ Apontamento #${appointmentId} excluído do ticket #${ticketNumber}**\n\n`;
  if (before) {
    text += '**O que foi apagado:**\n' + deletedSummary(before) + '\n';
  } else {
    text += '*Não foi possível ler o apontamento antes da exclusão, então o resumo do que foi apagado não está disponível.*\n\n';
  }
  text += 'A duração do ticket foi recalculada. Não há como desfazer.';
  return text;
}

function isTicketNotFound(response) {
  const detail = extractApiErrorDetail(response);
  const text = `${JSON.stringify(detail || {})} ${response.error || ''}`;
  return text.includes('ServiceDesk::Ticket');
}

/**
 * Conferencia previa falhou (erro da API ou excecao, fora o teto): nada e excluido.
 * 404 na listagem = ticket inexistente/sem acesso (mesmo texto do 404 de ticket do DELETE).
 */
function readFailedResponse(beforeRead, ticketNumber, appointmentId) {
  const title = `**❌ Não foi possível conferir o apontamento #${appointmentId} no ticket #${ticketNumber}**`;
  const response = beforeRead.response;
  if (response && extractApiErrorCode(response) === TICKETS_LICENSE_ERROR_CODE) {
    return ticketsLicenseErrorResponse('**❌ Sem licença para apontamentos**', 'o uso de apontamentos');
  }
  if (response?.status === 404) {
    return apiFailureResponse(title, response,
      `Nada foi excluído.\n\n*O ticket #${ticketNumber} não existe ou você não tem acesso a ele. Confira o número com list_tickets.*`);
  }
  const tail = 'Nada foi excluído: a exclusão só é enviada depois de conferir o apontamento na lista do ticket.\n\n' +
    `*Tente de novo em instantes, ou confira com \`list_appointments\` do ticket #${ticketNumber} se o apontamento existe.*`;
  if (response) return apiFailureResponse(title, response, tail);
  return errorResponse(`${title}\n\n**Erro:** ${beforeRead.error || 'falha desconhecida'}\n\n${tail}`);
}

function deleteApiErrorResponse(response, ticketNumber, appointmentId) {
  const title = `**❌ Erro ao excluir o apontamento #${appointmentId} do ticket #${ticketNumber}**`;
  const text = typeof response.error === 'string' ? response.error : '';

  if (extractApiErrorCode(response) === TICKETS_LICENSE_ERROR_CODE) {
    return ticketsLicenseErrorResponse('**❌ Sem licença para apontamentos**', 'o uso de apontamentos');
  }

  if (UNCERTAIN_STATUSES.has(response.status)) {
    return apiFailureResponse(title, response,
      `*Resultado incerto: a exclusão pode ter sido aplicada. Confira com \`list_appointments\` do ticket #${ticketNumber} antes de repetir.*`);
  }

  if (response.status === 403) {
    const reason = deniedReason(text, 'delete');
    if (reason) return apiFailureResponse(title, response, `**Como resolver:** ${reason}`);
    if (text.includes(GENERIC_DENIED_FRAGMENT)) {
      return apiFailureResponse(title, response,
        '**Como resolver:** O TiFlux não informou o motivo. Causas comuns: o apontamento é de outra pessoa e você não tem a permissão "Editar apontamentos de todos"; falta a permissão de apontamentos; ou você não tem acesso à mesa do ticket. Confira com o administrador.');
    }
  }

  if (response.status === 404) {
    if (isTicketNotFound(response)) {
      return apiFailureResponse(title, response,
        `*O ticket #${ticketNumber} não existe ou você não tem acesso a ele. Confira o número com list_tickets.*`);
    }
    return apiFailureResponse(title, response,
      `*O apontamento #${appointmentId} não existe no ticket #${ticketNumber} (pode já ter sido excluído). Nada foi excluído. Use \`list_appointments\` do ticket para achar o ID certo.*`);
  }

  if (response.status === 422 && text.includes(LAST_APPOINTMENT_FRAGMENT)) {
    return apiFailureResponse(title, response,
      '**Como resolver:** Este é o último apontamento de um ticket fechado: não pode ser excluído. Para trocar, corrija com `update_appointment` ou reabra o ticket (`reopen_ticket`) e exclua depois.');
  }

  return apiFailureResponse(title, response,
    `*Verifique se o apontamento #${appointmentId} existe no ticket #${ticketNumber} e se você tem permissão para excluí-lo.*`);
}

async function execute(args, { api }) {
  const ticket_number = requireTicketNumber(args);
  const appointment_id = requirePathIdField(args, 'appointment_id', {
    hint: 'Informe appointment_id com o ID numérico do apontamento. Para achar o ID, use list_appointments do ticket.'
  });

  try {
    const beforeRead = await readBefore(api, ticket_number, appointment_id);
    if (!beforeRead.found && !beforeRead.failed) return notFoundInTicketResponse(ticket_number, appointment_id, 'delete');
    if (beforeRead.failed && !beforeRead.capped) return readFailedResponse(beforeRead, ticket_number, appointment_id);

    const response = await api.deleteAppointment(ticket_number, appointment_id);
    if (response?.error) return deleteApiErrorResponse(response, ticket_number, appointment_id);

    return textResponse(formatDeleted({ ticketNumber: ticket_number, appointmentId: appointment_id, before: beforeRead.found }));
  } catch (error) {
    return toolErrorResponse(`Erro ao excluir apontamento do ticket #${ticket_number}`, error);
  }
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao excluir apontamento', execute),
  formatDeleted
};
