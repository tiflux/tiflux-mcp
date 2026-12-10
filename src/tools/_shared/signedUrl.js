/**
 * Validade de URL assinada (AWS SigV4 em query string).
 *
 * A URL assinada carrega a propria validade: `X-Amz-Date` (instante da assinatura,
 * formato `YYYYMMDDTHHMMSSZ`) + `X-Amz-Expires` (segundos). So le a query string,
 * sem rede. Usado para avisar link vencido que o MCP nao consegue renovar
 * (ex.: anexo de chat gravado ja assinado na descricao do ticket).
 */

const AMZ_DATE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

/**
 * Valor de um parametro da query string, sem depender da ordem nem de encoding.
 * Nome comparado sem caixa; valor decodificado (`%3A` etc.).
 */
function queryParam(url, name) {
  const qIndex = url.indexOf('?');
  if (qIndex === -1) return null;
  const query = url.slice(qIndex + 1).split('#')[0];
  const wanted = name.toLowerCase();
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    let key;
    let value;
    try {
      key = decodeURIComponent(pair.slice(0, eq));
      value = decodeURIComponent(pair.slice(eq + 1));
    } catch {
      continue;
    }
    if (key.toLowerCase() === wanted) return value;
  }
  return null;
}

/**
 * Data de expiracao de uma URL assinada, ou `null` se a URL nao e assinada
 * (ou se a assinatura esta malformada). Exige a assinatura SigV4 completa
 * (`X-Amz-Algorithm=AWS4-HMAC-SHA256` + `X-Amz-Signature`), para que uma URL qualquer
 * com `X-Amz-Date`/`X-Amz-Expires` no texto nao seja tratada como link assinado.
 *
 * @param {string} url
 * @returns {Date|null}
 */
function signedUrlExpiry(url) {
  if (typeof url !== 'string' || !url) return null;
  // Markdown escapa `_` e `&` vira `&amp;` em HTML cru: normaliza antes de ler.
  const normalized = url.replace(/\\/g, '').replace(/&amp;/g, '&');
  if (queryParam(normalized, 'X-Amz-Algorithm') !== 'AWS4-HMAC-SHA256') return null;
  if (!queryParam(normalized, 'X-Amz-Signature')) return null;
  const date = queryParam(normalized, 'X-Amz-Date');
  const expires = queryParam(normalized, 'X-Amz-Expires');
  if (!date || !expires) return null;
  const m = AMZ_DATE.exec(date);
  if (!m || !/^\d+$/.test(expires)) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  const signedAt = Date.UTC(y, mo - 1, d, h, mi, s);
  if (Number.isNaN(signedAt)) return null;
  // Date.UTC normaliza estouro (mes 99 vira outro ano): data impossivel e malformada.
  const check = new Date(signedAt);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d ||
      check.getUTCHours() !== h || check.getUTCMinutes() !== mi || check.getUTCSeconds() !== s) return null;
  // X-Amz-Expires gigante (texto do cliente) daria Invalid Date e quebraria a formatacao.
  const expiry = new Date(signedAt + Number(expires) * 1000);
  return Number.isNaN(expiry.getTime()) ? null : expiry;
}

module.exports = { signedUrlExpiry };
