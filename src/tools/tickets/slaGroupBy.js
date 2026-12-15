/**
 * slaGroupBy.js — cumprimento de SLA dos tickets FECHADOS de um recorte de `list_tickets`
 * (`group_by` = "sla" | "responsible,sla" | "desk,sla"), contado pelo MCP.
 * Spec 2026-12-14-cumprimento-sla-por-responsavel-e-solicitantes.
 *
 * A API nao agrega SLA (`group_by=sla` da 422), mas cada item de GET /tickets traz o veredito
 * em `sla_info` (calculado pela propria API): `attend_sla_solution` (SLA de solucao) e
 * `attend_sla` (SLA de atendimento) — true = cumprido, false = nao cumprido, null = sem SLA.
 * O MCP le o recorte (recorteReader.js) e conta.
 *
 * Regras (espelham o relatorio "Cumprimento SLA" do produto, com uma divergencia declarada):
 *   - Cada SLA tem o proprio denominador: so tickets com veredito true/false.
 *   - Os dois vereditos null → "sem SLA" (mesa sem SLA): fora dos dois percentuais.
 *   - Solucao null com atendimento nao null → "sem prazo de solução" (o cancelamento do SLA no ticket
 *     apaga so o prazo de solucao): fora do % de solucao, conta no de atendimento. O relatorio
 *     do produto conta esse caso como nao cumprido; a saida avisa quando houver caso.
 *   - Responsavel = responsavel ATUAL do ticket (o unico que a API expoe). Chave = ID.
 */

const { readRecorte } = require('./recorteReader');

const SLA_GROUP_BY_VALUES = ['sla', 'responsible,sla', 'desk,sla'];

function isSlaGroupBy(groupBy) {
  return SLA_GROUP_BY_VALUES.includes(groupBy);
}

/**
 * Classifica o veredito de SLA de um ticket fechado.
 * @returns {{ solution: 'met'|'missed'|'none'|'disabled', attend: 'met'|'missed'|'none' }}
 */
function classifyTicket(ticket) {
  const sla = ticket?.sla_info || {};
  const verdict = (value) => {
    if (value === true) return 'met';
    if (value === false) return 'missed';
    return 'none';
  };
  const attend = verdict(sla.attend_sla);
  let solution = verdict(sla.attend_sla_solution);
  if (solution === 'none' && attend !== 'none') solution = 'disabled';
  return { solution, attend };
}

function emptyStats() {
  return { closed: 0, solMet: 0, solTotal: 0, attMet: 0, attTotal: 0, noSla: 0, disabled: 0 };
}

function addTicket(stats, { solution, attend }) {
  stats.closed += 1;
  if (solution === 'met' || solution === 'missed') {
    stats.solTotal += 1;
    if (solution === 'met') stats.solMet += 1;
  }
  if (solution === 'disabled') stats.disabled += 1;
  if (attend !== 'none') {
    stats.attTotal += 1;
    if (attend === 'met') stats.attMet += 1;
  }
  if (solution === 'none' && attend === 'none') stats.noSla += 1;
}

const textOrNull = (value) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
};

/** Grupo do ticket: `{ key, id, name }` (chave = ID; sem ID, o nome; sem nada, o grupo vazio). */
function groupOf(ticket, groupBy) {
  const entity = groupBy === 'desk,sla' ? ticket?.desk : ticket?.responsible;
  const id = entity?.id ?? null;
  const name = textOrNull(entity?.display_name || entity?.name);
  if (id !== null) return { key: `id:${id}`, id, name };
  return name === null ? { key: 'none', id: null, name: null } : { key: `name:${name}`, id: null, name };
}

/**
 * Agrega os tickets: total do recorte + uma linha por grupo (responsavel/mesa).
 * @returns {{ total: object, rows: object[] }} rows ordenadas por fechados desc, nome, ID
 */
function aggregateSla(tickets, groupBy) {
  const total = emptyStats();
  const groups = new Map();
  for (const ticket of tickets) {
    const verdict = classifyTicket(ticket);
    addTicket(total, verdict);
    if (groupBy === 'sla') continue;
    const { key, id, name } = groupOf(ticket, groupBy);
    let row = groups.get(key);
    if (!row) {
      row = { id, name, ...emptyStats() };
      groups.set(key, row);
    }
    addTicket(row, verdict);
  }
  const rows = [...groups.values()].sort((a, b) =>
    b.closed - a.closed ||
    (a.name === null) - (b.name === null) ||
    String(a.name ?? '').localeCompare(String(b.name ?? ''), 'pt-BR') ||
    (a.id ?? 0) - (b.id ?? 0));
  return { total, rows };
}

/**
 * Le o recorte (so fechados; quem chama garante filter_by=closed) e agrega o cumprimento de SLA.
 * @returns {Promise<{ error: true, response: object } | { error: false, total: object, rows: object[], warnings: string[], incomplete: boolean }>}
 */
async function computeSlaCompliance({ api, filters, groupBy, deadlineMs }) {
  const recorte = await readRecorte({
    api,
    filters,
    deadlineMs,
    tooMany: {
      purpose: 'calcular o cumprimento de SLA',
      reader: 'O cálculo de cumprimento de SLA',
      narrow: 'mesa, responsável, cliente, estágio, catálogo, prioridade'
    }
  });
  if (recorte.error) return recorte;
  const { total, rows } = aggregateSla(recorte.tickets, groupBy);
  return { error: false, total, rows, warnings: recorte.warnings, incomplete: recorte.incomplete };
}

module.exports = { SLA_GROUP_BY_VALUES, isSlaGroupBy, classifyTicket, aggregateSla, computeSlaCompliance };
