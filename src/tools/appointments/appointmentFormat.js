/**
 * appointmentFormat.js — helper do modulo appointments compartilhado por
 * create_appointment e update_appointment (spec 2026-12-14-editar-apontamento-com-antes-e-depois).
 *
 * Extraido do createAppointment.js SEM mudar texto: linhas do apontamento, eco do
 * que foi resolvido por nome (D3 da spec 2026-09-24), detectores de 422 e o parse
 * de inteiros opcionais. Novo aqui: o resumo da valorizacao ("Como ficou") e o
 * diff antes/depois do update.
 */

const { errorResponse, extractApiErrorDetail } = require('../_shared/errors');
const { parseIntStrict } = require('../_shared/validators');
const { currencyBRL } = require('../_shared/format');
const { ATTENDANCE_LABELS, ATTENDANCE_KIND_LABELS } = require('./appointmentFilters');
const { riderLabel } = require('./valorizationCompact');

// Dica curta por inteiro opcional malformado: valores aceitos ou a tool que lista o ID.
const INT_FIELD_HINTS = {
  attendance: 'Informe attendance como número inteiro: 1 (Externo), 2 (Remoto) ou 3 (Interno).',
  attendance_kind: 'Informe attendance_kind como número inteiro: 1 (Avulso) ou 2 (Contrato).',
  contract_rider_id: 'Informe contract_rider_id com o ID numérico do aditivo de contrato. Para achar o ID, use get_ticket_service_types (ou informe contract_name).',
  loose_service_id: 'Informe loose_service_id com o ID numérico do serviço avulso. Para achar o ID, use get_ticket_service_types (ou informe loose_service_name).',
  shift_id: 'Informe shift_id com o ID numérico do deslocamento. Para achar o ID, use get_ticket_shifts (ou informe shift_name).',
  shift_owner_ticket_number: 'Informe shift_owner_ticket_number com o número do ticket que já cobrou o deslocamento (só dígitos). Para achar o número, use list_tickets.'
};

function optionalInt(args, field) {
  if (args[field] === undefined || args[field] === null) return undefined;
  return parseIntStrict(args[field], field, { hint: INT_FIELD_HINTS[field] });
}

/**
 * Linha de eco do contrato resolvido (D3 da spec 2026-09-24). Sem chamada extra —
 * usa so o que ja foi resolvido em memoria durante execute().
 *
 * @param {{source: 'name'|'id', id: number, contractRider?: object}} [contract]
 * @returns {string}
 */
function contractResolvedLine(contract) {
  if (!contract) return '';
  if (contract.source === 'name' && contract.contractRider) {
    const cr = contract.contractRider;
    const name = (cr.contract && cr.contract.name) || '—';
    const contractId = cr.contract ? cr.contract.id : '—';
    return `**Contrato:** ${name} (#${contractId}, aditivo ${cr.id})\n`;
  }
  return `**Contrato:** aditivo ${contract.id}\n`;
}

/** Linha de eco do servico avulso resolvido (D3). Mesma logica de contractResolvedLine. */
function looseServiceResolvedLine(looseService) {
  if (!looseService) return '';
  if (looseService.source === 'name' && looseService.looseService) {
    return `**Serviço avulso:** ${looseService.looseService.name} (ID ${looseService.looseService.id})\n`;
  }
  return `**Serviço avulso:** ID ${looseService.id}\n`;
}

/** Linha de eco do deslocamento resolvido (D3). Mesma logica de contractResolvedLine. */
function shiftResolvedLine(shift) {
  if (!shift) return '';
  if (shift.source === 'name' && shift.shift) {
    return `**Deslocamento:** ${shift.shift.name} (ID ${shift.shift.id})\n`;
  }
  return `**Deslocamento:** ID ${shift.id}\n`;
}

/** As 3 linhas de eco do que foi resolvido (contrato, servico avulso, deslocamento). */
function resolvedLines(resolved = {}) {
  return contractResolvedLine(resolved.contract) +
    looseServiceResolvedLine(resolved.looseService) +
    shiftResolvedLine(resolved.shift);
}

/**
 * Linhas do apontamento: data, horario, descricao, atendente e (se houver) executor externo.
 *
 * @param {object} appointment - apontamento devolvido pela API
 * @returns {string}
 */
function appointmentLines(appointment) {
  const date = appointment.date || 'N/A';
  const initTime = appointment.init_time || '?';
  const endTime = appointment.end_time || '?';
  const desc = appointment.description || '';
  const userName = appointment.user?.name || 'Usuário não informado';

  let text =
    `**Data:** ${date}\n` +
    `**Horário:** ${initTime} - ${endTime}\n` +
    `**Descrição:** ${desc}\n` +
    `**Atendente:** ${userName}\n`;

  if (appointment.external_user_name) {
    text += `**Executor externo:** ${appointment.external_user_name}\n`;
  }
  return text;
}

/**
 * True quando a resposta e 422 e `detail.contract_rider_id` (string ou array)
 * contem o trecho informado. Base dos detectores de erro de aditivo abaixo.
 *
 * @param {object} response - resposta de erro da API
 * @param {string} fragment - trecho fixo (em ingles) da mensagem da API
 * @returns {boolean}
 */
function contractRiderErrorIncludes(response, fragment) {
  if (response.status !== 422) return false;
  const detail = extractApiErrorDetail(response);
  if (!detail) return false;
  return [detail.contract_rider_id].flat().some(
    msg => typeof msg === 'string' && msg.includes(fragment)
  );
}

/**
 * Detecta o 422 de contrato com "Permitir apontar" desligado
 * (`allow_appointment:false`): `detail.contract_rider_id` contendo
 * "does not allow appointments" (texto fixo em ingles da API). O aditivo desse
 * contrato tambem some de get_ticket_service_types. Null quando o 422 tem outra
 * causa — nunca engolir 422 desconhecido.
 *
 * @param {object} response - resposta de erro da API
 * @param {string|number} ticketNumber
 * @returns {object|null}
 */
function contractAppointmentNotAllowedResponse(response, ticketNumber) {
  if (!contractRiderErrorIncludes(response, 'does not allow appointments')) return null;

  return errorResponse(
    `**❌ Contrato não permite apontamento**\n\n` +
    `O aditivo informado em \`contract_rider_id\` pertence a um contrato com "Permitir apontar" desligado, ` +
    `então o apontamento no ticket #${ticketNumber} foi recusado.\n\n` +
    `**Como resolver:**\n` +
    `• Escolha outro aditivo (os que aceitam apontamento aparecem em \`get_ticket_service_types\`).\n` +
    `• Ou libere o apontamento no contrato com \`update_contract\` (\`allow_appointment: true\`), ` +
    `o que exige a permissão "Gerenciar contratos".`
  );
}

/**
 * Detecta o 422 de aditivo cancelado ou fora de vigencia (item 5).
 * Casa: status 422 + detail.contract_rider_id contendo "is cancelled or no longer valid".
 * Null quando o 422 tem outra causa — nunca engolir 422 desconhecido.
 *
 * A5: a lista de get_ticket_service_types pode vazar aditivos fora de vigencia mesmo
 * com o filtro date= ativo. Por isso a mensagem orienta conferir start_date/cancel_date
 * do aditivo escolhido, e nao apenas culpar o fluxo do usuario.
 *
 * @param {object} response - resposta de erro da API
 * @param {string|number} ticketNumber
 * @returns {object|null}
 */
function contractRiderPeriodResponse(response, ticketNumber) {
  if (!contractRiderErrorIncludes(response, 'is cancelled or no longer valid')) return null;

  return errorResponse(
    `**❌ Aditivo de contrato cancelado ou fora de vigência**\n\n` +
    `O aditivo informado em \`contract_rider_id\` não é válido para a data do apontamento no ticket #${ticketNumber}.\n\n` +
    `**Possíveis causas:**\n` +
    `• O aditivo foi cancelado (\`cancel_date\` anterior à data do apontamento).\n` +
    `• A data do apontamento é anterior ao início da vigência do aditivo (\`start_date\`).\n\n` +
    `**Atenção:** a lista de \`get_ticket_service_types\` pode incluir aditivos fora de vigência ` +
    `mesmo com o filtro \`date=\` ativo (comportamento da API). Confirme \`start_date\` e \`cancel_date\` ` +
    `do aditivo escolhido antes de usar \`contract_rider_id\`.`
  );
}

/**
 * Detecta o 422 de mesa com valorizacao obrigatoria (attendance/attendance_kind
 * "can't be blank") e devolve mensagem orientada. Null quando o 422 tem outra causa.
 *
 * @param {object} response - resposta de erro da API
 * @param {string|number} ticketNumber
 * @returns {object|null}
 */
function valorizationRequiredResponse(response, ticketNumber) {
  if (response.status !== 422) return null;

  const detail = extractApiErrorDetail(response);
  if (!detail) return null;

  const isBlank = field =>
    [detail[field]].flat().some(msg => typeof msg === 'string' && msg.includes("can't be blank"));

  if (!isBlank('attendance_kind') && !isBlank('attendance')) return null;

  return errorResponse(
    `**❌ Esta mesa exige informações de valorização**\n\n` +
    `A mesa do ticket #${ticketNumber} está configurada com valorização de apontamentos, então ` +
    `\`attendance\` e \`attendance_kind\` são obrigatórios.\n\n` +
    `• \`attendance\`: 1 = Externo (presencial), 2 = Remoto, 3 = Interno\n` +
    `• \`attendance_kind\`: 1 = Avulso (exige \`loose_service_id\`), 2 = Contrato (exige \`contract_rider_id\`)`
  );
}

/**
 * Primeiro detector de 422 do create que casar (contrato sem "Permitir apontar",
 * aditivo fora de vigencia, valorizacao obrigatoria), ou null.
 */
function knownAppointment422Response(response, ticketNumber) {
  return contractAppointmentNotAllowedResponse(response, ticketNumber) ||
    contractRiderPeriodResponse(response, ticketNumber) ||
    valorizationRequiredResponse(response, ticketNumber);
}

// --- "Como ficou" e diff antes/depois (update_appointment) ---

const DIFF_DESCRIPTION_MAX = 200;

function valOf(appointment) {
  const v = appointment?.valorization;
  return v && typeof v === 'object' ? v : {};
}

function attendanceText(v) {
  if (!v.attendance) return '—';
  return ATTENDANCE_LABELS[v.attendance] || v.attendance;
}

function kindText(v) {
  if (!v.attendance_kind) return '—';
  return ATTENDANCE_KIND_LABELS[v.attendance_kind] || v.attendance_kind;
}

function contractText(v) {
  if (!v.contract) return '—';
  const rider = riderLabel(v, 'short');
  const riderSuffix = rider ? ' · ' + rider : '';
  return `${v.contract.name || '—'} (#${v.contract.id ?? '—'})${riderSuffix}`;
}

function looseServiceText(v) {
  if (!v.loose_service) return '—';
  return `${v.loose_service.name || '—'} (#${v.loose_service.id ?? '—'})`;
}

function shiftText(v) {
  if (!v.shift) return '—';
  return `${v.shift.name || '—'} (${currencyBRL(v.shift.value)})`;
}

function rideText(v) {
  if (!v.shift_owner_ticket) return '—';
  return `ticket #${v.shift_owner_ticket.ticket_number ?? '—'}`;
}

function guaranteeText(v) {
  if (v.guarantee === undefined || v.guarantee === null) return '—';
  return v.guarantee ? 'Sim' : 'Não';
}

function valueText(v) {
  if (v.value === undefined || v.value === null || v.value === '') return '—';
  const manual = v.manual_value === true ? ' (manual)' : '';
  return currencyBRL(v.value) + manual;
}

/**
 * Linha "Valorização" do "Como ficou": atendimento · tipo · vinculo · deslocamento/carona · garantia · valor.
 * Vazia quando o apontamento nao tem valorizacao (mesa sem valorizacao → `valorization: null`).
 */
function valorizationSummaryLine(appointment) {
  const v = appointment?.valorization;
  if (!v || typeof v !== 'object') return '';
  const parts = [attendanceText(v), kindText(v)];
  if (v.contract) parts.push(`Contrato ${contractText(v)}`);
  if (v.loose_service) parts.push(`Serviço avulso ${looseServiceText(v)}`);
  if (v.shift) parts.push(`Deslocamento ${shiftText(v)}`);
  if (v.shift_owner_ticket) parts.push(`Carona do ${rideText(v)}`);
  if (v.guarantee === true) parts.push('garantia');
  parts.push(`valor ${valueText(v)}`);
  return `**Valorização:** ${parts.join(' · ')}\n`;
}

function cut(text, max) {
  const s = text || '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

// Campos comparados no diff: rotulo + extrator de texto comparavel/exibivel.
const DIFF_FIELDS = [
  ['Data', a => a.date || '—'],
  ['Horário', a => `${a.init_time || '?'} - ${a.end_time || '?'}`],
  ['Executor externo', a => a.external_user_name || '—'],
  ['Atendimento', a => attendanceText(valOf(a))],
  ['Tipo de serviço', a => kindText(valOf(a))],
  ['Contrato', a => contractText(valOf(a))],
  ['Serviço avulso', a => looseServiceText(valOf(a))],
  ['Deslocamento', a => shiftText(valOf(a))],
  ['Carona', a => rideText(valOf(a))],
  ['Garantia', a => guaranteeText(valOf(a))],
  ['Valor', a => valueText(valOf(a))]
];

/**
 * Diff antes × depois de um apontamento (mesma view `:index` na listagem e no PUT).
 * Campo igual nao aparece. A descricao sai cortada em 200 chars por lado.
 *
 * @param {object} before - apontamento lido antes do PUT
 * @param {object} after - apontamento devolvido pelo PUT
 * @returns {string[]} linhas "Rotulo: antes → depois"
 */
function diffAppointment(before, after) {
  const lines = [];
  for (const [label, read] of DIFF_FIELDS) {
    const b = read(before);
    const a = read(after);
    if (b !== a) lines.push(`${label}: ${b} → ${a}`);
    // A descricao entra logo depois do horario, como na tela.
    if (label === 'Horário' && (before.description || '') !== (after.description || '')) {
      lines.push(`Descrição alterada: "${cut(before.description, DIFF_DESCRIPTION_MAX)}" → "${cut(after.description, DIFF_DESCRIPTION_MAX)}"`);
    }
  }
  return lines;
}

module.exports = {
  INT_FIELD_HINTS,
  optionalInt,
  contractResolvedLine,
  looseServiceResolvedLine,
  shiftResolvedLine,
  resolvedLines,
  appointmentLines,
  contractRiderErrorIncludes,
  contractAppointmentNotAllowedResponse,
  contractRiderPeriodResponse,
  valorizationRequiredResponse,
  knownAppointment422Response,
  valorizationSummaryLine,
  diffAppointment,
  DIFF_DESCRIPTION_MAX
};
