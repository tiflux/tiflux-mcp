/**
 * Helpers internos do modulo knowledges: titulo normalizado e nome das pastas.
 *
 * Consumidores: createKnowledge (duplicata + nomes das pastas na confirmacao),
 * listKnowledges (coluna Pastas com nome) e listKnowledgeFolders (casamento exato
 * do ultimo nivel de um caminho). Fica no modulo, nao em _shared: so a base de
 * conhecimento usa.
 */

const { normalizeText } = require('../_shared/fuzzyMatch');

/**
 * Titulo comparavel: sem caixa, sem acento e com espacos colapsados
 * ("  Manual   Boleto " → "manual boleto").
 * @param {string} title
 * @returns {string}
 */
function normalizeTitle(title) {
  return normalizeText(title).replace(/\s+/g, ' ');
}

/**
 * `Financeiro (#12)`; sem nome conhecido, so `#12`.
 * @param {number|string} id
 * @param {string} [name]
 * @returns {string}
 */
function folderLabel(id, name) {
  return name ? `${name} (#${id})` : `#${id}`;
}

/**
 * Mapa id → titulo de todas as pastas visiveis (1 chamada, limit 200). Falha da API
 * ou excecao devolvem mapa vazio: a listagem cai para o ID, sem quebrar.
 * @param {object} api
 * @returns {Promise<Map<number, string>>}
 */
async function loadFolderNames(api) {
  const names = new Map();
  try {
    const response = await api.listKnowledgeFolders({ limit: 200, offset: 1 });
    if (response?.error || !Array.isArray(response?.data)) return names;
    for (const folder of response.data) {
      if (folder?.id !== undefined && folder.title) names.set(Number(folder.id), folder.title);
    }
  } catch {
    // Nome da pasta e enfeite: sem ele, a coluna mostra o ID.
  }
  return names;
}

module.exports = { normalizeTitle, folderLabel, loadFolderNames };
