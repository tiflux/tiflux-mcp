/**
 * Helpers das escritas de grupo de contrato (Compartilhado) — spec
 * 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos.
 *
 * - `preWriteRead`: leitura ANTES de uma escrita (aditivo ou grupo), sem retry e com timeout curto
 *   (PRE_WRITE_READ_OPTIONS). Falha aqui e de LEITURA: nada foi gravado.
 * - `groupSubcontractNames`: nomes dos subcontratos ativos do grupo (get_contract_group), para traduzir
 *   as chaves `contracts[N]` dos 422 em "subcontrato #id (nome)".
 * - `formatGroupSaved`: resposta das escritas que devolvem o grupo (create/update/full/cancel, subcontratos),
 *   reusando o formatter do get_contract_group.
 *
 * So logica de slice (BE-003): o transporte fica em `tiflux-api.js`.
 */

const { toolErrorResponse } = require('../_shared/errors');
const { isObjectPayload, PRE_WRITE_READ_OPTIONS } = require('../_shared/contractShared');
const { contractWriteErrorResponse } = require('../_shared/contractWriteErrors');
const { format: formatContractGroup } = require('./getContractGroup');

/**
 * Le o estado atual antes de gravar.
 * @param {Function} read - `() => Promise<response>`
 * @param {object} errorOpts - opcoes de `contractWriteErrorResponse` (title, groupId...)
 * @param {string} what - o que se leu (ex.: "o aditivo atual"), entra no titulo do erro
 * @returns {Promise<{data: *}|{response: object}>} `data` = payload cru; `response` = resposta MCP de erro
 */
async function preWriteRead(read, errorOpts, what) {
  const title = `${errorOpts.title}: não foi possível ler ${what} (nada foi gravado)`;
  try {
    const response = await read();
    if (response?.error) return { response: contractWriteErrorResponse(response, { ...errorOpts, write: false, title }) };
    return { data: response?.data ?? null };
  } catch (error) {
    return { response: toolErrorResponse(title, error) };
  }
}

/** `contracts[]` de um grupo ou aditivo de grupo (array, nunca null). */
function subcontractsOf(record) {
  return Array.isArray(record?.contracts) ? record.contracts : [];
}

/** Map id → nome dos subcontratos de um grupo/aditivo. */
function namesOf(record) {
  return new Map(subcontractsOf(record).map(c => [c.id, c.name]));
}

/** Lookup lazy dos nomes (so chamado quando o 422 cita `contracts[N]`). */
function groupSubcontractNames(api, groupId) {
  return async () => {
    const response = await api.getContractGroup(groupId, PRE_WRITE_READ_OPTIONS);
    return response?.error ? new Map() : namesOf(response?.data);
  };
}

/** "#501 (Filial SP), #502 (Filial RJ)". */
function subcontractList(ids, names) {
  return ids.map(id => (names.get(id) ? `#${id} (${names.get(id)})` : `#${id}`)).join(', ');
}

/** Resposta de escrita que devolve o grupo (view `:show`). */
function formatGroupSaved(heading, data, verbosity, notes = []) {
  const group = isObjectPayload(data) ? data : {};
  const tail = notes.length > 0 ? `\n\n${notes.join('\n')}` : '';
  return `**✅ ${heading}**\n\n${formatContractGroup(group, verbosity)}${tail}`;
}

module.exports = {
  preWriteRead,
  subcontractsOf,
  namesOf,
  groupSubcontractNames,
  subcontractList,
  formatGroupSaved
};
