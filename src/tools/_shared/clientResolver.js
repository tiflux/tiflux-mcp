/**
 * clientResolver.js — Helper compartilhado para resolucao client_name -> client_id.
 *
 * Encapsula a logica de busca de cliente por nome, seguindo o padrao de deskResolver.js.
 * Usa api.searchClients() para busca server-side por substring.
 *
 * Retorno:
 *   { error: false, clientId: number, client: object }  — 1 cliente encontrado
 *   { error: true,  response: MCPResponse }              — 0, N ou erro de API
 *
 * O shape de `response` e identico ao que errorResponse() produz (com
 * isError: true — a resolucao e pre-condicao da operacao), entao os
 * slices podem simplesmente fazer:
 *
 *   const resolved = await resolveClientName(api, client_name);
 *   if (resolved.error) return resolved.response;
 *   finalClientId = resolved.clientId;
 */

const { errorResponse } = require('./errors');

/**
 * Resolve um nome de cliente para client_id usando searchClients.
 *
 * @param {object} api - instancia de TiFluxAPI
 * @param {string} clientName - nome (parcial ou exato) do cliente
 * @param {object} [requestOptions] - transporte da busca (ex.: orcamento curto antes de um
 *   relatorio pesado). Sem ele, a busca usa o padrao do TiFluxAPI.
 * @returns {Promise<{error: boolean, clientId?: number, client?: object, response?: object}>}
 */
async function resolveClientName(api, clientName, requestOptions) {
  const clientSearchResponse = requestOptions
    ? await api.searchClients(clientName, requestOptions)
    : await api.searchClients(clientName);

  if (clientSearchResponse.error) {
    // Timeout: o nome nao esta errado, a busca e que nao respondeu a tempo — pedir o ID.
    const hint = clientSearchResponse.status === 'TIMEOUT'
      ? '*A busca do cliente pelo nome demorou demais. Informe client_id diretamente (search_client devolve o ID).*'
      : '*Verifique se o nome do cliente está correto ou use client_id diretamente.*';
    return {
      error: true,
      response: errorResponse(
        `**❌ Erro ao buscar cliente "${clientName}"**\n\n` +
        `**Erro:** ${clientSearchResponse.error}\n\n` +
        hint
      )
    };
  }

  const clients = clientSearchResponse.data || [];

  if (clients.length === 0) {
    return {
      error: true,
      response: errorResponse(
        `**❌ Cliente "${clientName}" não encontrado**\n\n` +
        `**Como resolver:** chame search_client com um trecho menor do nome para conferir a grafia, ou informe client_id diretamente.`
      )
    };
  }

  if (clients.length > 1) {
    let clientsList = '**Clientes encontrados:**\n';
    clients.forEach((client, index) => {
      clientsList += `${index + 1}. **ID:** ${client.id} | **Nome:** ${client.name}\n`;
    });

    return {
      error: true,
      response: errorResponse(
        `**⚠️ Múltiplos clientes encontrados para "${clientName}"**\n\n` +
        `${clientsList}\n` +
        `**Como resolver:** informe o client_id de uma das opções acima, ou refine o client_name até sobrar um só cliente.`
      )
    };
  }

  return {
    error: false,
    clientId: clients[0].id,
    client: clients[0]
  };
}

module.exports = { resolveClientName };
