/**
 * Helpers internos do modulo knowledges: titulo normalizado, nome das pastas,
 * nome dos grupos de atendentes e lista curta de IDs.
 *
 * Consumidores: createKnowledge (duplicata + nomes das pastas na confirmacao),
 * listKnowledges (coluna Pastas com nome), listKnowledgeFolders (casamento exato
 * do ultimo nivel de um caminho), getKnowledge (vinculos com nome do grupo),
 * e updateKnowledge (linhas de vinculo). Fica no modulo, nao em _shared: so a
 * base de conhecimento usa.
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

/**
 * Mapa id → nome de todos os grupos de atendentes visiveis (1 chamada, limit 200).
 * Mesmo contrato do loadFolderNames: falha da API ou excecao devolvem mapa vazio
 * e a linha cai para `#id`.
 * @param {object} api
 * @returns {Promise<Map<number, string>>}
 */
async function loadTechnicalGroupNames(api) {
  const names = new Map();
  try {
    const response = await api.listTechnicalGroups({ limit: 200, offset: 1 });
    if (response?.error || !Array.isArray(response?.data)) return names;
    for (const group of response.data) {
      if (group?.id !== undefined && group.name) names.set(Number(group.id), group.name);
    }
  } catch {
    // Nome do grupo e enfeite: sem ele, a linha mostra o ID.
  }
  return names;
}

/** Teto de IDs por linha de vinculo (acima dele, a linha avisa que esta incompleta). */
const MAX_IDS_PER_LINE = 50;

/**
 * Lista curta de vinculos: `#1, #2`; vazia → `nenhum`. Acima de 50 itens mostra os
 * 50 primeiros e avisa, por extenso, que a lista esta INCOMPLETA e que alterar deve
 * ser por add_/remove_ (montar a lista inteira a partir desta linha apagaria os IDs
 * ocultos). Usado igual por get_knowledge e update_knowledge.
 * @param {Array<number|string>} ids
 * @param {(id: number|string) => string} [label] - rotulo de cada ID (padrao `#id`)
 * @param {string} [field] - campo da API (ex.: `client_ids`), citado no aviso
 * @returns {string}
 */
function idList(ids, label = (id) => `#${id}`, field) {
  if (!Array.isArray(ids) || ids.length === 0) return 'nenhum';
  const shown = ids.slice(0, MAX_IDS_PER_LINE).map(label).join(', ');
  const rest = ids.length - MAX_IDS_PER_LINE;
  if (rest <= 0) return shown;
  const how = field
    ? `use add_${field}/remove_${field}, nunca ${field} com a lista inteira`
    : 'use add_*/remove_*, nunca a lista inteira';
  return `${shown} +${rest} (LISTA INCOMPLETA: mostrando ${MAX_IDS_PER_LINE} de ${ids.length}; para alterar, ${how})`;
}

module.exports = { normalizeTitle, folderLabel, loadFolderNames, loadTechnicalGroupNames, idList, MAX_IDS_PER_LINE };
