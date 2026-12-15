/**
 * requestorGroupBy.js — contagem de tickets por solicitante e total de solicitantes UNICOS
 * de um recorte de `list_tickets` (`group_by="requestor"`), contada pelo MCP.
 * Spec 2026-12-14-cumprimento-sla-por-responsavel-e-solicitantes.
 *
 * A API nao agrupa por solicitante, mas cada item de GET /tickets traz `requestor`
 * ({ id, name, email }). O MCP le o recorte (recorteReader.js) e conta. Chave = e-mail (sem caixa),
 * senao ID, senao nome (ver requestorKey); homonimos com e-mails/IDs diferentes ficam separados;
 * ticket sem solicitante sai em "(sem solicitante)", fora do total de unicos.
 * Vale para qualquer filter_by (sem filter_by a API devolve so abertos; listTickets avisa).
 */

const { readRecorte } = require('./recorteReader');

const textOrNull = (value) => {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text === '' ? null : text;
};

// Chave do solicitante: o E-MAIL (sem caixa) quando houver, senao o ID, senao o nome. A API
// devolve muitos tickets com solicitante "avulso" (id null, so nome/e-mail — na base de teste,
// 510 de 1.318 no ano): por ID, a mesma pessoa viraria duas linhas (com e sem cadastro).
// Homonimos com e-mails (ou IDs) diferentes ficam em linhas separadas.
function requestorKey(requestor) {
  const email = textOrNull(requestor?.email);
  if (email) return `email:${email.toLowerCase()}`;
  const id = requestor?.id ?? null;
  if (id !== null) return `id:${id}`;
  const name = textOrNull(requestor?.name);
  return name ? `name:${name}` : null;
}

/**
 * Mesmo solicitante cadastrado com e sem e-mail no ticket (chaves `email:` e `id:`): a linha
 * `id:N` vai para a linha de e-mail com o mesmo ID, quando houver exatamente uma (com duas ou
 * mais, nao da para saber qual e a pessoa: fica separada).
 */
function mergeIdOnlyRows(groups) {
  for (const [key, row] of groups) {
    if (!key.startsWith('id:')) continue;
    const targets = [...groups.entries()].filter(([k, r]) => k.startsWith('email:') && r.id === row.id);
    if (targets.length !== 1) continue;
    const target = targets[0][1];
    target.count += row.count;
    target.name = target.name ?? row.name;
    groups.delete(key);
  }
}

/**
 * Conta os tickets por solicitante.
 * @returns {{ rows: Array<{ id, name, email, count }>, unique: number, none: number, total: number }}
 *   rows sem a linha "(sem solicitante)" (contada em `none`), da maior contagem para a menor
 */
function aggregateRequestors(tickets) {
  const groups = new Map();
  let none = 0;
  for (const ticket of tickets) {
    const requestor = ticket?.requestor;
    const key = requestorKey(requestor);
    if (key === null) {
      none += 1;
      continue;
    }
    let row = groups.get(key);
    if (!row) {
      row = { id: null, name: null, email: textOrNull(requestor.email), count: 0 };
      groups.set(key, row);
    }
    // Mesmo e-mail com e sem cadastro: a linha fica com o ID e o nome de quem tiver.
    row.id = row.id ?? requestor.id ?? null;
    row.name = row.name ?? textOrNull(requestor.name);
    row.count += 1;
  }
  mergeIdOnlyRows(groups);
  const rows = [...groups.values()].sort((a, b) =>
    b.count - a.count ||
    String(a.name ?? a.email ?? '').localeCompare(String(b.name ?? b.email ?? ''), 'pt-BR') ||
    (a.id ?? 0) - (b.id ?? 0));
  return { rows, unique: rows.length, none, total: tickets.length };
}

/**
 * Le o recorte e conta por solicitante.
 * @returns {Promise<{ error: true, response: object } | { error: false, rows: object[], unique: number, none: number, total: number, warnings: string[], incomplete: boolean }>}
 */
async function countRequestors({ api, filters, deadlineMs }) {
  const recorte = await readRecorte({
    api,
    filters,
    deadlineMs,
    tooMany: {
      purpose: 'contar solicitantes',
      reader: 'A contagem por solicitante',
      narrow: 'mesa, filter_by, cliente, responsável, estágio, catálogo'
    }
  });
  if (recorte.error) return recorte;
  return { error: false, ...aggregateRequestors(recorte.tickets), warnings: recorte.warnings, incomplete: recorte.incomplete };
}

module.exports = { aggregateRequestors, countRequestors };
