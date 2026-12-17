/**
 * Formatter helpers compartilhados entre slices de tools MCP.
 *
 * Expandir conforme duplicacao real aparece ao migrar entidades.
 */

/**
 * Converte bytes em string legivel (ex: 1024 -> "1 KB", 1536000 -> "1.46 MB").
 * Portado do helper original em src/handlers/tickets.js (formatFileSize).
 */
function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return 'N/A';
  if (n === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(n) / Math.log(k)), sizes.length - 1));
  return Math.round(n / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
}

/**
 * Remove tags HTML de um texto para exibicao em Markdown.
 *
 * Implementacao em passada unica (sem regex): o replace global com
 * /<[^>]*>/g degrada para O(n^2) em input adversarial cheio de '<'
 * sem '>' (Sonar S5852). Um '<' sem fechamento e tratado como texto.
 */
function stripHtml(text) {
  if (!text) return '';
  let out = '';
  let tagStart = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (tagStart === -1) {
      if (ch === '<') tagStart = i;
      else out += ch;
    } else if (ch === '>') {
      tagStart = -1;
    }
  }
  // '<' sem '>' correspondente nao e tag — devolve o trecho como texto
  if (tagStart !== -1) out += text.slice(tagStart);
  return out;
}

const NAMED_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/**
 * Code point que nao vira caractere no decode (a entidade fica como veio): controles
 * C0/C1 (exceto \t \n \r), zero-width/marcas LRM-RLM (U+200B-200F), embeddings e
 * overrides bidi (U+202A-202E, U+2066-2069) e surrogates soltos (U+D800-DFFF).
 * Evita texto invertido/oculto no contexto do modelo vindo de conteudo de usuario.
 */
function isUnsafeCodePoint(code) {
  if (code === 0x09 || code === 0x0A || code === 0x0D) return false;
  return code < 0x20
    || (code >= 0x7F && code <= 0x9F)
    || (code >= 0x200B && code <= 0x200F)
    || (code >= 0x202A && code <= 0x202E)
    || (code >= 0x2066 && code <= 0x2069)
    || (code >= 0xD800 && code <= 0xDFFF);
}

/**
 * Decodifica as entidades HTML comuns que sobram depois do stripHtml
 * (&nbsp;, &gt;, &amp;, &#39;, &#x27;...). Entidade desconhecida ou numerica perigosa
 * (ver isUnsafeCodePoint) fica como veio.
 * Num trecho de texto puro (lido por LLM, nao renderizado), use stripHtml → decodeHtmlEntities
 * e NAO strip de novo: `&lt;`/`&gt;` decodificados sao texto do usuario (`se x < 10 e y > 5`,
 * `<seu-email>`); um 2o strip apagaria o que fica entre eles. Uma tag escrita como entidade
 * (`&lt;img onerror=...&gt;`) sai como texto literal, sem efeito para quem nao renderiza HTML.
 */
function decodeHtmlEntities(text) {
  if (!text) return '';
  return String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (match, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10FFFF && !isUnsafeCodePoint(code) ? String.fromCodePoint(code) : match;
    }
    const named = NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? match : named;
  });
}

/**
 * Sanitiza um valor para uso como celula de tabela Markdown.
 *
 * Valores vindos da API podem conter `|` (ex: nome de usuario "Ana | Admin") ou
 * quebras de linha — interpolados crus, criam/quebram colunas e desalinham a
 * tabela inteira. Escapa `|` e colapsa qualquer quebra de linha em espaco.
 */
function escapeCell(value) {
  return oneLine(String(value).replace(/\|/g, '\\|'));
}

/**
 * Colapsa quebras de linha em espaco (e apara). Para valores vindos da API
 * interpolados numa linha `**Rotulo:** valor` do Markdown: um `\n` no valor
 * criaria uma linha nova que o leitor (Assistente IA, por regex) tomaria por
 * outro campo (ex: nome "Ana\n🚨 **Status:** Fechado").
 */
function oneLine(value) {
  return String(value).replace(/[\r\n]+/g, ' ').trim();
}

module.exports = { formatFileSize, stripHtml, decodeHtmlEntities, escapeCell, oneLine };
