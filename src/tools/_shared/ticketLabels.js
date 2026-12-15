/**
 * ticketLabels.js — textos de ticket compartilhados entre slices:
 * - rotulos de `last_answer_type` (get_ticket e list_tickets; extraido do
 *   getTicket.js na spec 2026-12-03-listagens-analiticas);
 * - frase de lote das tools de escrita de ticket (update/cancel/close/reopen).
 */

// `last_answer_type` da API v2: quem respondeu por ultimo no ticket.
// `technical_answer`/`client_answer` vem de GET /tickets e GET /tickets/{n};
// `attendant`/`client` aparecem em outra serializacao da API e sao aceitos por seguranca.
const LAST_ANSWER_TYPE_LABELS = Object.freeze({
  technical_answer: 'atendente',
  client_answer: 'cliente',
  attendant: 'atendente',
  client: 'cliente'
});

/**
 * Rotulo legivel de `last_answer_type`. Valor fora do mapa sai como veio;
 * ausente (null/undefined/'') → null (o chamador omite a linha).
 * @param {string|null|undefined} value
 * @returns {string|null}
 */
function lastAnswerLabel(value) {
  if (value === null || value === undefined || value === '') return null;
  return Object.prototype.hasOwnProperty.call(LAST_ANSWER_TYPE_LABELS, value) ? LAST_ANSWER_TYPE_LABELS[value] : String(value);
}

// Frase de lote (A11): as tools de escrita atuam em UM ticket por chamada. Listar segue as páginas sozinho;
// escrever só depois do resumo (filtro errado + modelo barato = escrita em massa indevida). Cliente com botão
// de executar já confirma a escrita: perguntar por texto também viraria confirmação em dobro.
const TICKET_BATCH_HINT =
  'Atua em um ticket por chamada. Lote em 3 passos: 1) liste com list_tickets (limit até 200) e siga as páginas (offset 2, 3...) ' +
  "até cobrir o filtro inteiro, sem esperar o usuário pedir 'próximos'; " +
  '2) antes de executar, mostre um resumo: a ação, os filtros usados (mesa, cliente, período, estágio), ' +
  "o total ('são N tickets') e alguns exemplos (número e título); se o total ou os exemplos não baterem com o pedido, ajuste o filtro; " +
  '3) chame uma vez por ticket; falha em um não impede os demais. ' +
  'Confirmação: se a plataforma já confirma a escrita com botão de executar, chame e mostre o resumo junto, sem perguntar por texto; ' +
  'senão, peça a confirmação do resumo antes de chamar.';

module.exports = { LAST_ANSWER_TYPE_LABELS, lastAnswerLabel, TICKET_BATCH_HINT };
