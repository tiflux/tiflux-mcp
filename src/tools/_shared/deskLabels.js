/**
 * Rotulos do tipo de apontamento da mesa (`appointment_type`) e a regra de fechamento.
 *
 * Usado por get_ticket, get_desk e list_desks (spec 2026-12-16): os 3 mostravam o enum
 * cru da API (em ingles) ou repetiam o mapa. A regra de fechamento da API: mesa com
 * tipo diferente de `Without Appointments` exige ao menos 1 apontamento no ticket.
 */

const WITHOUT_APPOINTMENTS = 'Without Appointments';

const APPOINTMENT_TYPE_LABELS = Object.freeze({
  'Appointments with Valorization': 'com valorização',
  'Appointments with no Valorization': 'sem valorização',
  [WITHOUT_APPOINTMENTS]: 'sem apontamentos'
});

function isKnownType(type) {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(APPOINTMENT_TYPE_LABELS, type);
}

/** Rotulo pt-BR do tipo de apontamento; valor fora do enum sai como veio. */
function appointmentTypeLabel(type) {
  return isKnownType(type) ? APPOINTMENT_TYPE_LABELS[type] : type;
}

/**
 * A mesa exige apontamento para fechar ticket? `true`/`false` para os 3 valores do enum;
 * `null` para valor desconhecido (nao afirma nada).
 */
function appointmentRequiredToClose(type) {
  if (!isKnownType(type)) return null;
  return type !== WITHOUT_APPOINTMENTS;
}

/**
 * Rotulo com a regra de fechamento por extenso (get_desk e get_ticket):
 * "com valorização (todo ticket precisa de ao menos 1 apontamento para fechar)".
 * Valor desconhecido → valor cru, sem frase de exigencia.
 */
function appointmentTypeWithCloseRule(type) {
  const required = appointmentRequiredToClose(type);
  const label = appointmentTypeLabel(type);
  if (required === null) return label;
  return required
    ? `${label} (todo ticket precisa de ao menos 1 apontamento para fechar)`
    : `${label} (fechar não exige apontamento)`;
}

module.exports = { APPOINTMENT_TYPE_LABELS, appointmentTypeLabel, appointmentRequiredToClose, appointmentTypeWithCloseRule };
