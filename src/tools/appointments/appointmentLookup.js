/**
 * Helpers compartilhados por update_appointment e delete_appointment:
 * conferencia do apontamento antes da escrita (a API nao tem GET unitario) e as recusas 403
 * da API (trecho fixo em ingles → frase em pt com o contorno), parametrizadas pelo verbo.
 *
 * Spec: .docs/specs/.done/2026-12-17-excluir-apontamento-ordem-chats-arquivados-atendente-inativo/
 */

const { errorResponse } = require('../_shared/errors');

const BEFORE_PAGE_LIMIT = 200;
const BEFORE_MAX_PAGES = 5;

/**
 * Le o apontamento atual na listagem do ticket (a API nao tem GET unitario).
 * Ausente com a lista terminada → {found:null, failed:false} (nao existe no ticket).
 * Ausente nas 5 paginas cheias → {failed:true, capped:true}: pode estar alem do teto, entao
 * nao afirma inexistencia. Erro da API → `response` com o erro bruto (status/error) para o slice.
 * Cada slice decide o que fazer com a falha: update segue sem "antes"; delete bloqueia (exceto no teto).
 * @returns {Promise<{found: object|null, failed: boolean, capped?: boolean, error?: string, response?: object}>}
 */
async function readBefore(api, ticketNumber, appointmentId) {
  const target = Number(appointmentId);
  try {
    for (let offset = 1; offset <= BEFORE_MAX_PAGES; offset++) {
      const response = await api.listAppointments(ticketNumber, { offset, limit: BEFORE_PAGE_LIMIT });
      if (response.error) return { found: null, failed: true, error: response.error, response };
      const page = response.data || [];
      const found = page.find(a => Number(a.id) === target);
      if (found) return { found, failed: false };
      if (page.length < BEFORE_PAGE_LIMIT) return { found: null, failed: false };
    }
  } catch (error) {
    return { found: null, failed: true, error: error.message };
  }
  return { found: null, failed: true, capped: true };
}

const NOT_FOUND_TAIL = {
  edit: 'Nenhuma alteração foi enviada.',
  delete: 'Nada foi excluído.'
};

/** Apontamento ausente na lista completa do ticket: erro sem chamar a escrita. */
function notFoundInTicketResponse(ticketNumber, appointmentId, verb = 'edit') {
  return errorResponse(
    `**❌ Apontamento #${appointmentId} não encontrado no ticket #${ticketNumber}**\n\n` +
    `${NOT_FOUND_TAIL[verb]}\n\n` +
    `*Use \`list_appointments\` do ticket #${ticketNumber} para achar o ID certo (o apontamento pode ser de outro ticket).*`
  );
}

// Recusas 403 (40301, razao em detail.error): trecho fixo da API → frase em pt (termos da UI).
// Os 3 primeiros trechos sao iguais em `appointment_denied.update.*` e `.destroy.*`; o ultimo muda o verbo.
const DENIED_REASONS = {
  edit: [
    ['ticket is already billed', 'Ticket faturado: o apontamento não pode mais ser alterado.'],
    ['ticket SLA is paused', 'O SLA do ticket está pausado: retome o SLA do ticket (update_ticket stopped:false) e tente de novo.'],
    ['permission to edit closed tickets', 'Ticket fechado: corrigir apontamento exige a permissão "Editar valores de tickets fechados". Peça ao administrador ou reabra o ticket.'],
    ['only edit your own appointments', 'Sem a permissão "Editar apontamentos de todos", você só corrige os próprios apontamentos. Peça a quem lançou ou ao administrador.']
  ],
  delete: [
    ['ticket is already billed', 'Ticket faturado: o apontamento não pode mais ser excluído.'],
    ['ticket SLA is paused', 'SLA do ticket pausado: retome o SLA (update_ticket stopped:false) e tente de novo.'],
    ['permission to edit closed tickets', 'Ticket fechado: excluir apontamento exige a permissão "Editar valores de tickets fechados". Peça ao administrador ou reabra o ticket.'],
    ['only delete your own appointments', 'Sem a permissão "Editar apontamentos de todos", você só exclui os próprios apontamentos. Peça a quem lançou ou ao administrador.']
  ]
};

function matchHint(table, text) {
  const hit = table.find(([fragment]) => text.includes(fragment));
  return hit ? hit[1] : null;
}

/** Frase em pt para a recusa 403 da API, ou null se o texto nao tem trecho conhecido. */
function deniedReason(text, verb = 'edit') {
  return matchHint(DENIED_REASONS[verb], text);
}

module.exports = {
  BEFORE_PAGE_LIMIT, BEFORE_MAX_PAGES,
  readBefore, notFoundInTicketResponse, deniedReason, matchHint, DENIED_REASONS
};
