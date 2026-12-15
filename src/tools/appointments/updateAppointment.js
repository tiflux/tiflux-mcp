/**
 * Slice: update_appointment — corrige um apontamento ja lancado num ticket (edicao parcial).
 *
 * Endpoint: PUT /tickets/{ticket_number}/appointments/{id} (via api.updateAppointment).
 * Spec: .docs/specs/2026-12-14-editar-apontamento-com-antes-e-depois/
 *
 * Fluxo:
 *   1. Validacao local: ao menos 1 campo; formato/tipo como no create; campo de texto/data/hora
 *      enviado em branco e recusado (omitir mantem o atual); conflitos SO entre os campos enviados.
 *      As regras que dependem do estado atual do apontamento (troca de tipo exige vinculo,
 *      deslocamento so no Externo, valor so no Avulso) ficam com a API, que valida sobre o
 *      apontamento resultante e responde por campo (decisao 2 da spec).
 *   2. "Antes": a API nao tem GET unitario; le GET /tickets/{n}/appointments (limit 200, ate 5
 *      paginas) e procura o id. Nao achou (lista acabou antes do teto) → erro sem PUT. Leitura falhou
 *      ou bateu no teto de 5 paginas cheias → segue sem "antes" (a API decide o 404).
 *   3. Resolucao por nome (contract_name/loose_service_name/shift_name) com o contexto do
 *      resultado: date/attendance_kind/contrato enviados ou, senao, os do apontamento atual.
 *   4. PUT so com os campos informados. 5. Resposta: "O que mudou" (diff) + "Como ficou".
 */

const { textResponse } = require('../_shared/response');
const {
  errorResponse, apiFailureResponse, toolErrorResponse, withValidationResponse,
  extractApiErrorCode, TICKETS_LICENSE_ERROR_CODE, ticketsLicenseErrorResponse
} = require('../_shared/errors');
const { requireTicketNumber, requirePathIdField, parseOptionalBoolean, ValidationError } = require('../_shared/validators');
const { resolveShiftName, resolveLooseServiceName, resolveContractName, resolveRiderContractId } = require('./valorizationResolver');
const {
  optionalInt, appointmentLines, resolvedLines, knownAppointment422Response,
  valorizationSummaryLine, diffAppointment
} = require('./appointmentFormat');
const createSchema = require('./createAppointment').schema;

const createProps = createSchema.inputSchema.properties;

const schema = {
  name: 'update_appointment',
  description: 'Corrigir um apontamento já lançado num ticket (horário, data, descrição, tipo de atendimento, contrato ou serviço avulso, deslocamento, garantia ou valor). Envie só o que muda; o resto fica como está. Para achar o appointment_id, use list_appointments do ticket. Não use create_appointment para corrigir: isso cria outro apontamento. Não envie campo em branco: para manter, omita. Ao trocar attendance_kind, informe o novo contrato ou serviço avulso. A resposta mostra o antes e o depois. A API recusa a correção em ticket faturado ou com SLA pausado; ticket fechado exige a permissão "Editar valores de tickets fechados"; apontamento de outra pessoa exige "Editar apontamentos de todos".',
  inputSchema: {
    type: 'object',
    properties: {
      ...createProps,
      ticket_number: {
        type: 'string',
        description: 'Número do ticket do apontamento (só dígitos; "#123" é aceito). Para achar o número, use list_tickets.'
      },
      appointment_id: {
        type: 'integer',
        description: 'ID do apontamento a corrigir. Para achar o ID, use list_appointments do ticket.'
      },
      description: {
        type: 'string',
        description: 'Nova descrição do apontamento. Omita para manter a atual (não envie em branco).'
      },
      attendance: {
        ...createProps.attendance,
        description: 'Novo tipo de atendimento: 1 = Externo (presencial), 2 = Remoto, 3 = Interno. Omita para manter o atual. Trocar o tipo remove o deslocamento do apontamento.'
      },
      attendance_kind: {
        ...createProps.attendance_kind,
        description: 'Novo tipo de serviço: 1 = Avulso, 2 = Contrato. Omita para manter o atual. Ao trocar, informe o novo vínculo: loose_service_id/loose_service_name (Avulso) ou contract_rider_id/contract_name (Contrato).'
      },
      value: {
        ...createProps.value,
        description: 'Novo valor manual. Só vale em apontamento de serviço avulso (attendance_kind=1, enviado ou o atual). Proibido com guarantee=true.'
      },
      contract_rider_id: {
        ...createProps.contract_rider_id,
        description: 'Novo aditivo de contrato, vigente na data do apontamento (a enviada ou a atual). Vale em apontamento de Contrato (attendance_kind=2, enviado ou o atual). Exclusivo com loose_service_id. Use contract_name para resolver por nome.'
      },
      loose_service_id: {
        ...createProps.loose_service_id,
        description: 'Novo serviço avulso. Vale em apontamento Avulso (attendance_kind=1, enviado ou o atual). Exclusivo com contract_rider_id. Use loose_service_name para resolver por nome.'
      },
      shift_id: {
        ...createProps.shift_id,
        description: 'Novo deslocamento (taxa de visita ao cliente). Só em atendimento Externo (attendance=1, enviado ou o atual). Exclusivo com shift_owner_ticket_number (nunca ambos). Use shift_name para resolver por nome.'
      },
      guarantee: {
        ...createProps.guarantee,
        description: 'Apontamento em garantia: true zera o valor e não fatura. Proibido junto com value.'
      }
    },
    required: ['ticket_number', 'appointment_id']
  }
};

// Campos que a pessoa pode alterar (os do create + resolucao por nome).
const UPDATABLE_FIELDS = [
  'date', 'init_time', 'end_time', 'description', 'external_user_name',
  'attendance', 'attendance_kind', 'contract_rider_id', 'loose_service_id',
  'shift_id', 'shift_owner_ticket_number', 'guarantee', 'value',
  'contract_name', 'loose_service_name', 'shift_name'
];
// Enviados em branco: date/init_time/end_time/description sao 422 na API; *_name em branco nao
// resolveria nada (viraria PUT vazio); value/guarantee em branco nao sao valor valido. So omitidos
// mantem o valor atual.
const NO_BLANK_FIELDS = [
  'date', 'init_time', 'end_time', 'description',
  'contract_name', 'loose_service_name', 'shift_name', 'value', 'guarantee'
];

const BEFORE_PAGE_LIMIT = 200;
const BEFORE_MAX_PAGES = 5;
const KIND_TO_INT = { Loose: 1, Contract: 2 };
const TIME_PATTERN = /^\d{2}:\d{2}$/;
const UNCERTAIN_STATUSES = new Set(['TIMEOUT', 'CONNECTION_ERROR']);

const present = v => v !== undefined && v !== null;

/** Validacao local de forma: nada para alterar, campos em branco, external_user_name. */
function validateShape(args) {
  if (!UPDATABLE_FIELDS.some(f => present(args[f]))) {
    throw new ValidationError('nada para alterar: informe ao menos um campo do apontamento', {
      hint: 'Envie só o que muda (ex.: init_time e end_time para corrigir o horário). Os campos omitidos ficam como estão.'
    });
  }
  for (const field of NO_BLANK_FIELDS) {
    if (present(args[field]) && String(args[field]).trim() === '') {
      throw new ValidationError(`${field} foi enviado em branco`, {
        hint: `Para manter o valor atual de ${field}, omita o campo. Para alterar, envie o novo valor.`
      });
    }
  }
  if (present(args.value) && (typeof args.value === 'boolean' || !Number.isFinite(Number(args.value)))) {
    throw new ValidationError('value deve ser um número', {
      hint: 'Use o valor em reais com ponto decimal (ex.: value: 250.5), ou omita o campo para manter o atual.'
    });
  }
  const ext = args.external_user_name;
  if (present(ext)) {
    if (String(ext).length > 255) return '`external_user_name` excede o máximo de 255 caracteres.';
    if (String(ext).includes('<') || String(ext).includes('>')) return '`external_user_name` não pode conter os caracteres `<` nem `>`.';
  }
  return null;
}

/**
 * Conflitos SO entre os campos enviados (nenhuma regra que dependa do estado atual).
 * @returns {string|null}
 */
function validateSentConflicts(p) {
  if ((p.shift_id || p.shift_name) && p.shift_owner_ticket_number) {
    return '`shift_id` e `shift_owner_ticket_number` são exclusivos entre si (nunca os dois). Use `shift_id` para novo deslocamento ou `shift_owner_ticket_number` para carona num deslocamento já cobrado.';
  }
  if (p.guarantee === true && present(p.value)) {
    return '`guarantee=true` (apontamento em garantia) não aceita `value` — o valor é forçado a zero pela API.';
  }
  if ((p.contract_rider_id || p.contract_name) && (p.loose_service_id || p.loose_service_name)) {
    return 'Contrato (`contract_rider_id`/`contract_name`) e serviço avulso (`loose_service_id`/`loose_service_name`) são exclusivos: o apontamento é de um tipo só.';
  }
  if (present(p.init_time) && present(p.end_time) && TIME_PATTERN.test(p.init_time) && TIME_PATTERN.test(p.end_time) && p.end_time < p.init_time) {
    return '`end_time` deve ser maior ou igual a `init_time`.';
  }
  return null;
}

/**
 * Le o apontamento atual na listagem do ticket (a API nao tem GET unitario).
 * Ausente com a lista terminada → {found:null, failed:false} (nao existe no ticket).
 * Ausente nas 5 paginas cheias → {failed:true, capped:true}: pode estar alem do teto, entao
 * nao afirma inexistencia; segue sem "antes" e a API decide o 404.
 * @returns {Promise<{found: object|null, failed: boolean, capped?: boolean}>}
 */
async function readBefore(api, ticketNumber, appointmentId) {
  const target = Number(appointmentId);
  try {
    for (let offset = 1; offset <= BEFORE_MAX_PAGES; offset++) {
      const response = await api.listAppointments(ticketNumber, { offset, limit: BEFORE_PAGE_LIMIT });
      if (response.error) return { found: null, failed: true, error: response.error };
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

function notFoundInTicketResponse(ticketNumber, appointmentId) {
  return errorResponse(
    `**❌ Apontamento #${appointmentId} não encontrado no ticket #${ticketNumber}**\n\n` +
    `Nenhuma alteração foi enviada.\n\n` +
    `*Use \`list_appointments\` do ticket #${ticketNumber} para achar o ID certo (o apontamento pode ser de outro ticket).*`
  );
}

/**
 * contract.id que filtra os deslocamentos de shift_name: o do contrato resolvido por nome,
 * o do aditivo enviado por ID ou, se o apontamento continua Contrato sem contrato novo, o atual.
 */
async function shiftRiderContractId(api, ticketNumber, date, { resolved, contract_rider_id, attendanceKind, before }) {
  if (resolved.contract?.source === 'name') return resolved.contract.contractRider.contract?.id;
  if (contract_rider_id) return resolveRiderContractId(api, ticketNumber, date, contract_rider_id);
  if (attendanceKind === 2) return before.contract?.id;
  return undefined;
}

/** Resolve contract_name/loose_service_name/shift_name com o contexto do apontamento resultante. */
async function resolveByName(api, ticketNumber, p, before) {
  const v = before?.valorization || {};
  const date = p.date || before?.date;
  const resolved = {};
  let { contract_rider_id, loose_service_id, shift_id } = p;

  if (!contract_rider_id && p.contract_name) {
    const r = await resolveContractName(api, ticketNumber, date, p.contract_name);
    if (r.error) return { response: r.response };
    contract_rider_id = r.contractRiderId;
    resolved.contract = { source: 'name', id: contract_rider_id, contractRider: r.contractRider };
  } else if (contract_rider_id) {
    resolved.contract = { source: 'id', id: contract_rider_id };
  }

  if (!loose_service_id && p.loose_service_name) {
    const r = await resolveLooseServiceName(api, ticketNumber, date, p.loose_service_name);
    if (r.error) return { response: r.response };
    loose_service_id = r.looseServiceId;
    resolved.looseService = { source: 'name', id: loose_service_id, looseService: r.looseService };
  } else if (loose_service_id) {
    resolved.looseService = { source: 'id', id: loose_service_id };
  }

  if (!shift_id && p.shift_name) {
    // Contexto do resultado: tipo enviado ou o atual; contrato enviado ou o atual (so se continua Contrato).
    const attendanceKind = p.attendance_kind ?? KIND_TO_INT[v.attendance_kind];
    const riderContractId = await shiftRiderContractId(api, ticketNumber, date, { resolved, contract_rider_id, attendanceKind, before: v });
    const r = await resolveShiftName(api, ticketNumber, p.shift_name, { attendanceKind, riderContractId });
    if (r.error) return { response: r.response };
    shift_id = r.shiftId;
    resolved.shift = { source: 'name', id: shift_id, shift: r.shift };
  } else if (shift_id) {
    resolved.shift = { source: 'id', id: shift_id };
  }

  return { ids: { contract_rider_id, loose_service_id, shift_id }, resolved };
}

function buildBody(p, ids) {
  const body = {};
  for (const field of ['date', 'init_time', 'end_time', 'description', 'external_user_name', 'attendance', 'attendance_kind', 'shift_owner_ticket_number', 'guarantee', 'value']) {
    if (present(p[field])) body[field] = p[field];
  }
  for (const [field, value] of Object.entries(ids)) {
    if (present(value)) body[field] = value;
  }
  return body;
}

// Recusas 403 (40301, razao em detail.error): trecho fixo da API → frase em pt (termos da UI).
const DENIED_REASONS = [
  ['ticket is already billed', 'Ticket faturado: o apontamento não pode mais ser alterado.'],
  ['ticket SLA is paused', 'O SLA do ticket está pausado: retome o SLA do ticket (update_ticket stopped:false) e tente de novo.'],
  ['permission to edit closed tickets', 'Ticket fechado: corrigir apontamento exige a permissão "Editar valores de tickets fechados". Peça ao administrador ou reabra o ticket.'],
  ['only edit your own appointments', 'Sem a permissão "Editar apontamentos de todos", você só corrige os próprios apontamentos. Peça a quem lançou ou ao administrador.']
];

// 403 generico do CanCan (sem razao propria): a API nao diz a causa. Casos comuns: apontamento de
// outra pessoa sem "Editar apontamentos de todos", falta da permissao de apontamentos ou do acesso a mesa.
const GENERIC_DENIED_FRAGMENT = 'not authorized';
const GENERIC_DENIED_HINT = 'O TiFlux não informou o motivo. Causas comuns: o apontamento é de outra pessoa e você não tem a permissão "Editar apontamentos de todos"; falta a permissão de apontamentos; ou você não tem acesso à mesa do ticket. Confira com o administrador (ou peça a quem lançou o apontamento).';

// Dicas de 422 que vem do model (fora da Swagger) ou da mesa sem valorizacao. So na linha de dica.
const UNPROCESSABLE_HINTS = [
  ['already have appointments booked', 'O atendente do apontamento já tem outro apontamento nesse intervalo. Escolha outro horário ou confira com list_appointments.'],
  ['cycle of this revision date is already billed', 'Ticket revisado: o ciclo do contrato na data de revisão já foi faturado. Use outro contrato.'],
  ["appointment_type 'Appointments with no Valorization'", 'Esta mesa não tem valorização: só dá para corrigir data, horário, descrição e executor externo (external_user_name). Omita attendance, attendance_kind, contrato, serviço avulso, deslocamento, garantia e valor.']
];

function matchHint(table, text) {
  const hit = table.find(([fragment]) => text.includes(fragment));
  return hit ? hit[1] : null;
}

function updateApiErrorResponse(response, ticketNumber, appointmentId) {
  const title = `**❌ Erro ao atualizar o apontamento #${appointmentId} no ticket #${ticketNumber}**`;
  const text = typeof response.error === 'string' ? response.error : '';

  if (extractApiErrorCode(response) === TICKETS_LICENSE_ERROR_CODE) {
    return ticketsLicenseErrorResponse('**❌ Sem licença para apontamentos**', 'o uso de apontamentos');
  }

  if (UNCERTAIN_STATUSES.has(response.status)) {
    return apiFailureResponse(title, response,
      `*A operação pode ter sido aplicada; confira com \`list_appointments\` do ticket #${ticketNumber} antes de repetir.*`);
  }

  if (response.status === 403) {
    const reason = matchHint(DENIED_REASONS, text);
    if (reason) return apiFailureResponse(title, response, `**Como resolver:** ${reason}`);
    if (text.includes(GENERIC_DENIED_FRAGMENT)) {
      return apiFailureResponse(title, response, `**Como resolver:** ${GENERIC_DENIED_HINT}`);
    }
  }

  if (response.status === 404) {
    return apiFailureResponse(title, response,
      `*O apontamento #${appointmentId} não existe no ticket #${ticketNumber} (ou o ticket não existe). Use \`list_appointments\` do ticket para achar o ID certo.*`);
  }

  if (response.status === 422) {
    const known = knownAppointment422Response(response, ticketNumber);
    if (known) return known;
    const hint = matchHint(UNPROCESSABLE_HINTS, text);
    return apiFailureResponse(title, response,
      (hint ? `**Como resolver:** ${hint}\n\n` : '') +
      '*O TiFlux recusou a alteração pelos motivos acima. A API valida o apontamento resultante (o atual mais o que foi enviado).*');
  }

  return apiFailureResponse(title, response,
    `*Verifique se o apontamento #${appointmentId} existe no ticket #${ticketNumber} e se você tem permissão para alterá-lo.*`);
}

/**
 * Formata a resposta 200: "O que mudou" (antes × depois) + "Como ficou".
 *
 * @param {object} after - apontamento devolvido pelo PUT (view :index)
 * @param {{ticketNumber: string, appointmentId: string, before: object|null, sentFields: string[], resolved: object}} ctx
 * @returns {string}
 */
function formatUpdatedAppointment(after, { ticketNumber, appointmentId, before, sentFields, resolved = {}, beforeCapped = false }) {
  let text = `**✅ Apontamento #${after.id || appointmentId} atualizado no ticket #${ticketNumber}**\n\n`;

  if (before) {
    const changes = diffAppointment(before, after);
    text += '**O que mudou:**\n';
    text += changes.length
      ? changes.map(line => `• ${line}`).join('\n') + '\n\n'
      : '• Nada mudou: os valores enviados já eram os atuais.\n\n';
  } else {
    text += `**Campos enviados:** ${sentFields.join(', ')}\n`;
    text += beforeCapped
      ? `*O apontamento não estava entre os ${BEFORE_PAGE_LIMIT * BEFORE_MAX_PAGES} primeiros do ticket, então não dá para comparar o antes e o depois.*\n\n`
      : '*Não foi possível ler o apontamento antes da alteração, então não dá para comparar o antes e o depois.*\n\n';
  }

  text += '**Como ficou:**\n' +
    appointmentLines(after) +
    valorizationSummaryLine(after) +
    resolvedLines(resolved);

  text += `\n*✅ Apontamento atualizado via API TiFlux*`;
  return text;
}

async function execute(args, { api }) {
  const ticket_number = requireTicketNumber(args);
  const appointment_id = requirePathIdField(args, 'appointment_id', {
    hint: 'Informe appointment_id com o ID numérico do apontamento. Para achar o ID, use list_appointments do ticket.'
  });

  const shapeError = validateShape(args);
  if (shapeError) return errorResponse(`**❌ Regra de negócio violada**\n\n${shapeError}`);

  const p = {
    date: args.date,
    init_time: args.init_time,
    end_time: args.end_time,
    description: args.description,
    external_user_name: args.external_user_name,
    guarantee: parseOptionalBoolean(args.guarantee, 'guarantee'),
    value: args.value,
    contract_name: args.contract_name,
    loose_service_name: args.loose_service_name,
    shift_name: args.shift_name,
    attendance: optionalInt(args, 'attendance'),
    attendance_kind: optionalInt(args, 'attendance_kind'),
    contract_rider_id: optionalInt(args, 'contract_rider_id'),
    loose_service_id: optionalInt(args, 'loose_service_id'),
    shift_id: optionalInt(args, 'shift_id'),
    shift_owner_ticket_number: optionalInt(args, 'shift_owner_ticket_number')
  };

  const conflict = validateSentConflicts(p);
  if (conflict) return errorResponse(`**❌ Regra de negócio violada**\n\n${conflict}`);

  try {
    const beforeRead = await readBefore(api, ticket_number, appointment_id);
    if (!beforeRead.found && !beforeRead.failed) return notFoundInTicketResponse(ticket_number, appointment_id);
    const before = beforeRead.found;

    const r = await resolveByName(api, ticket_number, p, before);
    if (r.response) return r.response;

    const body = buildBody(p, r.ids);
    const response = await api.updateAppointment(ticket_number, appointment_id, body);
    if (response.error) return updateApiErrorResponse(response, ticket_number, appointment_id);

    return textResponse(formatUpdatedAppointment(response.data || {}, {
      ticketNumber: ticket_number,
      appointmentId: appointment_id,
      before,
      sentFields: Object.keys(body),
      resolved: r.resolved,
      beforeCapped: Boolean(beforeRead.capped)
    }));
  } catch (error) {
    return toolErrorResponse(`Erro ao atualizar apontamento no ticket #${ticket_number}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao atualizar apontamento', execute),
  formatUpdatedAppointment,
  UPDATABLE_FIELDS
};
