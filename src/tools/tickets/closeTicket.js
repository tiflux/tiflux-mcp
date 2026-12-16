/**
 * Slice: close_ticket — fecha um ticket existente no TiFlux.
 *
 * Endpoint: PUT /tickets/{ticket_number}/close (via api.closeTicket).
 */

const { textResponse } = require('../_shared/response');
const { apiFailureResponse, apiRejectionTail, extractApiErrorDetail, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireTicketNumber } = require('../_shared/validators');
const { TICKET_BATCH_HINT } = require('../_shared/ticketLabels');

// A API para no 1o motivo (cadeia if/elsif no fechamento): avisa que outro pode vir e que o lote repete o bloqueio.
const CLOSE_BATCH_TAIL =
  '*A API informa um motivo por vez; outro pode aparecer depois deste. ' +
  'Num lote, os demais tickets da mesma mesa provavelmente têm o mesmo bloqueio: proponha ao usuário preparar os demais antes de fechar de novo.*';

// 422 de apontamento (mesa que exige apontamento): o lote inteiro da mesa vai ser recusado igual.
// Italico e depois de `Como resolver`: fica fora do motivo lido pelo Prisma (spec 2026-12-16).
const APPOINTMENT_REQUIRED_PATTERN = /at least one appointment to close this ticket/i;
const APPOINTMENT_REQUIRED_TAIL =
  '*Esta mesa exige apontamento para fechar: todo ticket dela sem apontamento vai ser recusado do mesmo jeito. ' +
  'Não tente fechar os outros tickets desta mesa agora. Diga ao usuário quantos faltam e peça o horário real de cada atendimento (create_appointment); feche depois de apontar.*';

function isAppointmentRequired(response) {
  const detail = extractApiErrorDetail(response);
  return APPOINTMENT_REQUIRED_PATTERN.test(String(response.error || '')) ||
    (detail != null && APPOINTMENT_REQUIRED_PATTERN.test(JSON.stringify(detail)));
}

/** Cauda do 422: `Detalhes` + recusa + a cauda do lote (a de apontamento ou a generica). */
function rejectionTail(response) {
  const batchTail = isAppointmentRequired(response) ? APPOINTMENT_REQUIRED_TAIL : CLOSE_BATCH_TAIL;
  return apiRejectionTail(response, 'O TiFlux recusou o fechamento pelos motivos acima.') + '\n\n' + batchTail;
}

const schema = {
  name: 'close_ticket',
  description:
    'Fechar um ticket específico no TiFlux. Pré-condições da API (a mesa decide quais valem): ' +
    'ao menos um apontamento (a mais comum; registre com create_appointment); o ticket não pode estar no estágio inicial; ' +
    'pode exigir responsável, item de catálogo e campos/checklist obrigatórios preenchidos (confira com get_ticket_checklists); ' +
    'e ao menos uma resposta de atendente (create_ticket_answer; resposta registrada como cliente não conta). ' +
    'Em mesa interna sem apontamento, exige ao menos uma comunicação interna (create_internal_communication); resposta ao cliente não conta. ' +
    'Se a API recusar (422), o erro traz o motivo em "Detalhes". ' +
    'A API recusa com UM motivo por vez: depois de corrigir, pode vir outro. ' +
    'Ordem para preparar: 1) tire do 1º estágio (update_ticket stage_name; o 1º estágio também recusa apontamento); ' +
    '2) lance o apontamento se a mesa exigir (create_appointment, com o horário real informado pelo usuário); ' +
    '3) defina responsável e item de catálogo se faltarem; 4) feche. ' +
    'Antes de fechar em lote, veja a coluna Apontamento da mesa em list_desks: se a mesa exige apontamento, ticket sem apontamento é recusado. Peça os horários reais ao usuário antes de tentar fechar. ' +
    'Em lote, os tickets da mesma mesa costumam ter o mesmo bloqueio: quando um falhar, diga o bloqueio ao usuário e proponha o preparo dos restantes (quantos são), não só do que falhou; prepare só depois da confirmação. ' +
    TICKET_BATCH_HINT,
  inputSchema: {
    type: 'object',
    properties: {
      ticket_number: { type: 'string', description: 'Número do ticket a ser fechado (ex: "123", "456")' }
    },
    required: ['ticket_number']
  }
};

async function execute(args, { api }) {
  const ticket_number = requireTicketNumber(args);

  try {
    const response = await api.closeTicket(ticket_number);

    if (response.error) {
      // 422: o ticket existe e uma pre-condicao barrou; a cauda mostra o `detail` (H26).
      // A cauda do lote e italico e vem depois de `Como resolver`: fica fora do motivo lido pelo Prisma.
      const tail = response.status === 422
        ? rejectionTail(response)
        : '*Verifique se o ticket existe e se você tem permissão para fechá-lo.*';
      // A5: dica acionavel (`Como resolver:`) para as recusas conhecidas; Código/Mensagem intactos.
      return apiFailureResponse(`**❌ Erro ao fechar ticket #${ticket_number}**`, response, tail, { hints: true });
    }

    return textResponse(
      `**✅ Ticket #${ticket_number} fechado com sucesso!**\n\n` +
      `**Mensagem:** ${response.data?.message || response.message || 'Ticket fechado'}\n\n` +
      `*O ticket foi fechado e marcado como resolvido.*`
    );
  } catch (error) {
    return toolErrorResponse(`Erro ao fechar ticket #${ticket_number}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao fechar ticket', execute) };
