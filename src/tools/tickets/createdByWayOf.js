/**
 * Mapa de origens de ticket (created_by_way_of).
 *
 * A API v2 aceita inteiros (0..12) no FILTRO de `GET /tickets` para identificar
 * como o ticket foi criado. Este modulo centraliza:
 *   - CREATED_BY_WAY_OF_MAP: slug legivel (string) → numero da API
 *
 * Atencao a assimetria request/response: o filtro e numerico, mas o RESPONSE
 * devolve `created_by_way_of` como string ja legivel ("Tiflux Web", "Tiflux API",
 * "Whatsapp", "Email" — confirmado em payload real de producao em 2026-08-28).
 * Por isso nao existe aqui um mapa numero→label: `getTicket.js` exibe a string
 * da API direto, sem conversao.
 *
 * Decisao D3 da spec: o schema do MCP aceita slugs legiveis (ex: 'ai_agent',
 * 'ticket_group') em vez do numero cru, porque um numero errado filtra a
 * origem errada silenciosamente (API responde 200 com lista incorreta, sem erro).
 *
 * Tambem ha o mapa inverso rotulo da API → slug (LABEL_TO_SLUG), usado pela
 * contagem `group_by="origin"` para mostrar, em cada grupo, o slug do filtro
 * `created_by_way_of` que lista aqueles tickets.
 *
 * Consumidores: listTickets.js (schema + conversao slug→numero) e
 * groupByRender.js (rotulo → slug na dimensao origin).
 *
 * Regra de promover a _shared: exige >=3 consumidores. Aqui e 1 (em tickets/),
 * por isso este arquivo fica como modulo-local.
 */

const CREATED_BY_WAY_OF_MAP = {
  web: 0,
  agent: 1,
  chat_widget: 2,
  whatsapp: 3,
  email: 4,
  external_form: 5,
  mobile: 6,
  api: 7,
  chat: 8,
  recurrent_activity: 9,
  trigger: 10,
  ticket_group: 11,
  ai_agent: 12
};

// Rotulo que a API devolve (enum `created_by_way_of` do ticket, em `period` do
// group_by=origin e no campo do ticket) → slug do filtro.
const LABEL_TO_SLUG = {
  'Tiflux Web': 'web',
  'Tiflux Agent': 'agent',
  'Chat Widget': 'chat_widget',
  Whatsapp: 'whatsapp',
  Email: 'email',
  'External form': 'external_form',
  'Tiflux Mobile': 'mobile',
  'Tiflux API': 'api',
  Chat: 'chat',
  'Recurrent activity': 'recurrent_activity',
  Trigger: 'trigger',
  'Ticket Group': 'ticket_group',
  'AI Agent': 'ai_agent'
};

/**
 * Converte o rotulo da API (ex: "Whatsapp") no slug do filtro (ex: 'whatsapp').
 * Rotulo desconhecido (canal novo na API) ou vazio → null.
 *
 * @param {string|null} label
 * @returns {string|null}
 */
function labelToSlug(label) {
  if (label === undefined || label === null) return null;
  return Object.hasOwn(LABEL_TO_SLUG, String(label)) ? LABEL_TO_SLUG[String(label)] : null;
}

/**
 * Converte um slug legivel para o numero da API.
 * Retorna null se o slug nao estiver no mapa.
 *
 * @param {string} slug - ex: 'ai_agent', 'web'
 * @returns {number|null}
 */
function slugToNumber(slug) {
  if (slug === undefined || slug === null) return null;
  const num = CREATED_BY_WAY_OF_MAP[String(slug)];
  return num !== undefined ? num : null;
}

/**
 * Retorna a lista de slugs validos para uso no schema MCP.
 *
 * @returns {string[]}
 */
function validSlugs() {
  return Object.keys(CREATED_BY_WAY_OF_MAP);
}

module.exports = { CREATED_BY_WAY_OF_MAP, LABEL_TO_SLUG, slugToNumber, labelToSlug, validSlugs };
