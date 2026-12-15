/**
 * Helpers de exibicao de arquivo anexado (contrato, cliente): tipo/tamanho e URL
 * assinada limpa. Extraido do list_contract_files quando o 3o slice precisou
 * (list_client_files / get_client_file).
 */

const { formatFileSize, escapeCell } = require('./markdown');

/** Tipo (content_type) e tamanho formatado; ausentes → "—". */
function fileMeta(f) {
  const type = f.content_type ? escapeCell(f.content_type) : '—';
  const size = typeof f.size === 'number' ? formatFileSize(f.size) : '—';
  return { type, size };
}

/** URL assinada sem quebras de linha (nao passa por escapeCell: `|` corromperia o link). */
function cleanUrl(url) {
  return url ? String(url).replace(/[\r\n]+/g, '') : '';
}

module.exports = { fileMeta, cleanUrl };
