/**
 * Slice: control_pre_appointment — botao "Play apontamento" do ticket.
 *
 * Endpoint: POST /tickets/{ticket_number}/pre-appointments?_action=play|stop
 * (via api.controlPreAppointment). `play` inicia o cronometro (201) e `stop` pausa (200);
 * os dois devolvem { id, init_time, end_time, user{id,name}, date }.
 *
 * O cronometro e do usuario dono da API key / token OAuth: nao da para iniciar o de
 * outro tecnico. Erros conhecidos (ServiceDesk::PreAppointmentsController):
 *   - play com cronometro ja aberto → 422 "There is already an opened pre appointment in ticket N"
 *   - stop sem cronometro aberto → 404 "Not found an opened pre appointment in ticket number N"
 * Bloqueios do model (ServiceDesk::PreAppointment#check_if_ticket_can_have_pre_appointment),
 * 422 42202 `detail.ticket`, valem para play e stop (o stop tambem valida):
 *   - "...in closed tickets" (ticket fechado) · "...with pending stage" (estagio Pendente)
 *   - "...with ticket SLA stopped" (SLA pausado) · "...in tickets without appointments"
 *     (a MESA nao permite apontamento — nao e "ticket sem apontamento")
 * A linha `**Mensagem:**` repassa o texto da API (contrato com o Prisma), sem traducao.
 */

const { textResponse } = require('../_shared/response');
const {
  apiFailureResponse, withValidationResponse, toolErrorResponse, extractApiErrorDetail,
  isTicketsLicenseError, ticketsLicenseErrorResponse
} = require('../_shared/errors');
const { requireTicketNumber, ValidationError } = require('../_shared/validators');
const { ticketNumberSchemaProperty } = require('../_shared/schemaProps');

const ACTIONS = Object.freeze(['play', 'stop']);

/** Bloqueios do ticket (422): trecho da mensagem da API → orientacao. */
const TICKET_BLOCKS = Object.freeze([
  [/in closed tickets/i, 'O ticket está fechado: não aceita cronômetro. Para lançar tempo nele, use create_appointment (se a mesa permitir) ou reabra o ticket (reopen_ticket).'],
  [/with pending stage/i, 'O ticket está no estágio Pendente (ainda não atendido): mova para outro estágio (update_ticket com stage_id ou stage_name) antes de usar o cronômetro.'],
  [/SLA stopped/i, 'O SLA do ticket está pausado: o cronômetro só funciona com o SLA rodando. Retome o SLA (update_ticket com stopped: false) e tente de novo.'],
  [/without appointments/i, 'A mesa deste ticket não permite apontamento (configuração da mesa), então o cronômetro não pode ser usado.']
]);

const schema = {
  name: 'control_pre_appointment',
  description: 'Iniciar (play) ou pausar (stop) o cronômetro de apontamento de um ticket, como o botão "Play apontamento" do TiFlux. Vale só para o usuário autenticado (dono da chave/login): não inicia o cronômetro de outro técnico. play com cronômetro já aberto no ticket dá erro (use stop); stop sem cronômetro aberto dá erro (use play). Não funciona em ticket fechado, no estágio Pendente, com SLA pausado ou em mesa que não permite apontamento. Para ver o tempo acumulado use list_pre_appointments; para lançar o apontamento definitivo use create_appointment.',
  inputSchema: {
    type: 'object',
    properties: {
      ticket_number: ticketNumberSchemaProperty('Número do ticket (obrigatório)'),
      action: {
        type: 'string',
        enum: [...ACTIONS],
        description: '"play" inicia o cronômetro; "stop" pausa o cronômetro aberto.'
      }
    },
    required: ['ticket_number', 'action']
  }
};

/** "HH:MM" → minutos desde 00:00, ou null. */
function toMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Duracao entre init_time e end_time (vira o dia se o fim for antes do inicio). */
function duration(init, end) {
  const a = toMinutes(init);
  const b = toMinutes(end);
  if (a === null || b === null) return null;
  const total = b >= a ? b - a : b + 24 * 60 - a;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function format(data, ticketNumber, action) {
  const p = data && typeof data === 'object' ? data : {};
  const running = !p.end_time;
  const head = action === 'play'
    ? `**▶️ Cronômetro iniciado no ticket #${ticketNumber}** (pré-apontamento #${p.id ?? '—'})`
    : `**⏸️ Cronômetro pausado no ticket #${ticketNumber}** (pré-apontamento #${p.id ?? '—'})`;
  const dur = running ? null : duration(p.init_time, p.end_time);
  const lines = [
    head,
    '',
    `• Data: ${p.date || '—'}`,
    `• Início: ${p.init_time || '—'}`,
    `• Fim: ${running ? 'em andamento' : p.end_time}`,
    ...(dur ? [`• Duração: ${dur}`] : []),
    `• Usuário: ${p.user?.name || '—'}`,
    '',
    running
      ? '*Para pausar, chame control_pre_appointment com action "stop". Tempo acumulado em list_pre_appointments.*'
      : '*Para lançar o apontamento definitivo, use create_appointment. Tempo acumulado em list_pre_appointments.*'
  ];
  return lines.join('\n');
}

/** Primeira mensagem do `detail.error` da API (404 traz o texto real ali). */
function detailMessage(response) {
  const detail = extractApiErrorDetail(response);
  const msgs = detail && Array.isArray(detail.error) ? detail.error : [];
  return msgs.length ? String(msgs[0]) : '';
}

function failure(response, ticketNumber, action) {
  if (isTicketsLicenseError(response)) {
    return ticketsLicenseErrorResponse(undefined, 'o cronômetro de apontamento');
  }
  const status = Number(response.status);
  const title = `**❌ Erro ao ${action === 'play' ? 'iniciar' : 'pausar'} o cronômetro do ticket #${ticketNumber}**`;
  const text = `${typeof response.error === 'string' ? response.error : ''} ${detailMessage(response)}`;

  const block = status === 422 && TICKET_BLOCKS.find(([pattern]) => pattern.test(text));
  if (block) return apiFailureResponse(title, response, `*${block[1]}*`);
  if (status === 422 && /already an opened pre appointment/i.test(text)) {
    return apiFailureResponse(title, response,
      '*Você já tem um cronômetro aberto neste ticket. Para encerrar, chame control_pre_appointment com action "stop".*');
  }
  if (status === 404) {
    // O transporte deixa "Recurso não encontrado" no `error`; o texto da API vem no detail.
    const msg = detailMessage(response);
    const shown = msg ? { ...response, error: msg } : response;
    if (/opened pre appointment/i.test(msg)) {
      return apiFailureResponse(title, shown,
        '*Você não tem cronômetro aberto neste ticket. Para iniciar, chame control_pre_appointment com action "play".*');
    }
    return apiFailureResponse(title, shown, '*Ticket não encontrado: confira o número (list_tickets).*');
  }
  if (status === 403) {
    return apiFailureResponse(title, response, '*Sem permissão para apontar neste ticket. Peça ao administrador a permissão de criar e editar apontamentos.*');
  }
  return apiFailureResponse(title, response, '', { hints: true });
}

async function execute(args, { api }) {
  const ticketNumber = requireTicketNumber(args);
  const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : args.action;
  if (!ACTIONS.includes(action)) {
    throw new ValidationError(`action inválida: ${JSON.stringify(args.action)}`, {
      hint: 'Use action "play" para iniciar ou "stop" para pausar o cronômetro.'
    });
  }

  try {
    const response = await api.controlPreAppointment(ticketNumber, action);
    if (response.error) return failure(response, ticketNumber, action);
    return textResponse(format(response.data, ticketNumber, action));
  } catch (error) {
    return toolErrorResponse(`Erro ao controlar o cronômetro do ticket #${ticketNumber}`, error);
  }
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao controlar o cronômetro de apontamento', execute),
  format,
  duration
};
