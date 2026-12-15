/**
 * Error response helpers para slices de tools MCP.
 *
 * Cada slice tem sua propria mensagem contextual — este helper nao tenta
 * centralizar o texto do erro, so o shape da resposta MCP.
 *
 * `isError: true` e o contrato MCP para "a tool nao conseguiu executar a
 * operacao pedida" (erro da API v2, excecao interna, validacao, resolucao
 * ambigua/ausente). Resultado vazio de uma operacao que funcionou NAO e erro.
 *
 * Usage:
 *   return errorResponse(`**❌ Erro ao buscar ticket #${n}**\n\n` +
 *                        `**Código:** ${response.status}\n...`);
 */

const { isValidationError } = require('./validators');

function errorResponse(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * Marca interna de "esta resposta e uma falha de validacao de input".
 *
 * A validacao volta ao agente como resposta `isError` (nao como excecao), entao os
 * bootstraps nao a veem mais no `catch`. A marca deixa o bootstrap reconhecer o caso
 * e logar o warn `errorType: 'validation'` com a correlacao que so ele tem
 * (requestId; no Server, tambem sessionId e apiKeyHash).
 *
 * Symbol + nao-enumeravel: nao aparece no JSON enviado ao cliente MCP nem em
 * comparacoes de objeto. Guarda so a mensagem do erro, nunca os argumentos
 * (podem conter dado de cliente).
 */
const VALIDATION_FAILURE = Symbol('tiflux.validationFailure');

function markValidationFailure(response, message) {
  Object.defineProperty(response, VALIDATION_FAILURE, { value: message, enumerable: false });
  return response;
}

/**
 * Mensagem da falha de validacao carregada por um resultado de tool, ou `null`
 * quando o resultado nao e uma falha de validacao (sucesso, erro da API, erro interno).
 * @param {object} result - retorno de `registry.execute`
 * @returns {string|null}
 */
function validationFailure(result) {
  return result?.[VALIDATION_FAILURE] ?? null;
}

// Alias mantido por compatibilidade com usos existentes.
const apiErrorResponse = errorResponse;

/**
 * Resposta de erro para excecoes internas (bloco catch).
 * Padroniza o rodape "Erro: <msg> / Verifique sua conexao", recebendo apenas
 * o titulo contextual de cada slice.
 *
 * @param {string} title - titulo em Markdown (ex: "**❌ Erro interno ao remover arquivo do ticket #123**")
 * @param {Error} error - excecao capturada
 */
function internalErrorResponse(title, error) {
  return errorResponse(
    `${title}\n\n` +
    `**Erro:** ${error.message}\n\n` +
    `*Verifique sua conexão e configurações da API.*`
  );
}

/**
 * Resposta de erro do bloco catch de um slice, distinguindo input invalido de
 * falha interna — o agente que le o texto precisa saber se basta corrigir a
 * chamada ou se o problema e de infraestrutura.
 *
 * - `ValidationError` → `**❌ <title>**` + paragrafo `**Problema:**` + paragrafo
 *   `**Como resolver:**` (quando o erro traz `hint`). Sem rodape de "conexao".
 *   Cada parte em paragrafo proprio (`\n\n`): o consumidor extrai a linha
 *   `Como resolver:` por regex.
 * - Qualquer outro erro → exatamente o `internalErrorResponse`, com o titulo
 *   "Erro interno ..." (erro interno de verdade continua parecendo erro interno).
 *
 * @param {string} title - titulo em texto puro, sem Markdown e sem "interno"
 *   (ex: "Erro ao criar ticket"). O helper aplica `**❌ ...**` e, para erro
 *   interno, troca o "Erro" inicial por "Erro interno".
 * @param {Error} error - excecao capturada
 */
function toolErrorResponse(title, error) {
  if (!isValidationError(error)) {
    return internalErrorResponse(`**❌ ${title.replace(/^Erro /, 'Erro interno ')}**`, error);
  }
  const parts = [`**❌ ${title}**`, `**Problema:** ${error.message}`];
  if (error.hint) parts.push(`**Como resolver:** ${error.hint}`);
  return markValidationFailure(errorResponse(parts.join('\n\n')), error.message);
}

/**
 * Embrulha o `execute` de um slice para que a validacao de input feita ANTES do
 * `try` (requireField/parseIntStrict no topo do slice) tambem volte no formato
 * "Problema / Como resolver". Sem isso o `ValidationError` sobe ao bootstrap e o
 * agente recebe erro de protocolo (JSON-RPC), que ele nao consegue ler e corrigir.
 * Qualquer erro que nao seja de validacao e relancado como esta.
 *
 * Observabilidade: a resposta sai marcada (ver `validationFailure`) e quem loga o
 * warn `errorType: 'validation'` e o bootstrap, que tem requestId/apiKeyHash.
 *
 * @param {string} title - titulo em texto puro (ex: "Erro ao fechar ticket"), sem o
 *   identificador: quando a validacao falha ele pode nem ter sido informado
 * @param {Function} execute - `execute(args, ctx)` do slice
 * @returns {Function} execute com a mesma assinatura
 */
function withValidationResponse(title, execute) {
  return async function executeWithValidationResponse(args, ctx) {
    try {
      // `tools/call` sem `arguments` chega como undefined: normaliza para {} e a
      // falta do campo obrigatorio vira "Problema" em vez de TypeError de protocolo.
      return await execute(args ?? {}, ctx);
    } catch (error) {
      if (!isValidationError(error)) throw error;
      return toolErrorResponse(title, error);
    }
  };
}

/**
 * Dicas acionaveis para mensagens conhecidas da API v2 (422 de "mesa exige X").
 * A API responde em ingles e sem dizer qual tool resolve; cada entrada casa uma
 * regex sobre `response.error` e devolve a dica em pt-BR. Cresce conforme as
 * auditorias por modulo encontrarem novas mensagens.
 */
const API_ERROR_HINTS = [
  {
    pattern: /requires a priority/i,
    hint: 'A mesa exige prioridade: chame list_desk_priorities com o desk_id e informe priority_id.'
  },
  {
    pattern: /requires a services catalog item/i,
    hint: 'A mesa exige item de catálogo: chame search_catalog_item com o desk_id (lista os itens; use search para filtrar) e informe services_catalogs_item_id.'
  },
  {
    // Texto confirmado no api_rails (locale service_desk/ticket.stage_id.cant_update_to_first_stage).
    pattern: /Can't update ticket to first stage/i,
    hint: 'A API não move o ticket para o 1º estágio por update: escolha outro estágio (search_stage) ou transfira o ticket de mesa.'
  },
  {
    pattern: /Requestor e-mail can not be blank/i,
    hint: 'A mesa exige solicitante: informe requestor_email (ou requestor_name/requestor_id; use search_requestor).'
  },
  // A5 — fechamento/cancelamento/abertura. Textos confirmados no api_rails (locales
  // en.yml de service_desk/ticket e ticket.rb). A generica "Can not be blank" NAO
  // entra: o campo ja aparece em `Detalhes:` e a dica afirmaria um campo errado.
  {
    pattern: /at least one appointment to close this ticket/i,
    hint: 'A mesa exige apontamento para fechar: lance um apontamento com create_appointment e feche de novo.'
  },
  {
    pattern: /at least one ticket answer to (close|cancel) this ticket/i,
    hint: 'A mesa exige uma resposta de atendente: registre-a com create_ticket_answer (resposta registrada como cliente não conta) e tente de novo.'
  },
  {
    // Mesa interna sem apontamento (changelog API v2 2026-11-27): exige comunicacao interna, nao resposta ao cliente.
    pattern: /at least one internal communication to close this ticket/i,
    hint: 'A mesa é interna: registre uma comunicação interna com create_internal_communication e feche de novo.'
  },
  {
    pattern: /Can't close ticket in first stage/i,
    hint: 'O ticket está no 1º estágio: mova-o para outro estágio com update_ticket (stage_name) antes de fechar.'
  },
  // Apontamento (create_appointment). Textos do api_rails (locales cant_add_appointment e
  // you_already_have_appointments / user_already_have_appointments).
  {
    pattern: /Can't add appointment in first stage/i,
    hint: 'O ticket está no 1º estágio, que não aceita apontamento: mova-o com update_ticket (stage_name) e aponte de novo.'
  },
  {
    pattern: /already have appointments booked/i,
    hint: 'Esse intervalo colide com outro apontamento seu (em qualquer ticket). Peça ao usuário o horário real; não desloque o horário por conta própria.'
  },
  {
    pattern: /cannot be closed without a responsible/i,
    hint: 'Defina o responsável com update_ticket (responsible_id ou responsible_name) e feche de novo.'
  },
  {
    pattern: /not possible to close (a|this) ticket without a catalog item/i,
    hint: 'Defina o item de catálogo com update_ticket (services_catalogs_item_id ou catalog_item_name; os itens saem de search_catalog_item com o desk_id do ticket) e feche de novo.'
  },
  {
    pattern: /required checklists not filled/i,
    hint: 'Preencha os checklists obrigatórios: veja-os com get_ticket_checklists e preencha com update_ticket_checklist_item.'
  },
  {
    pattern: /close ticket with (stopped|paused) SLA/i,
    hint: 'O SLA está pausado: retome com update_ticket { stopped: false } e feche de novo.'
  },
  {
    pattern: /(close|cancel) ticket with active equipment loans/i,
    hint: 'O ticket tem empréstimo de equipamento ativo: devolva o empréstimo pela interface do TiFlux e tente de novo.'
  },
  {
    pattern: /has pre appointment\(s\)/i,
    hint: 'O ticket tem pré-apontamento pendente: veja-os com list_pre_appointments e conclua ou remova antes de fechar.'
  },
  {
    pattern: /requires at least one 'file' to open a ticket/i,
    hint: 'A mesa exige anexo na abertura: envie ao menos um arquivo em files_base64 no create_ticket.'
  },
  // Conversao de pre-ticket (create_ticket com pre_ticket_id). Textos confirmados no
  // api_rails (TicketsController#find_convertible_pre_ticket/apply_pre_ticket_params e
  // validacao do model na corrida de conversao). `hint` pode ser funcao do match.
  {
    pattern: /pre-ticket \d+ not found or you don't have permission/i,
    hint: 'Pré-ticket não encontrado: confira o ID em list_pre_tickets (pré-tickets já arquivados aparecem com archived: true).'
  },
  {
    pattern: /pre-ticket \d+ already converted into ticket #(\d+)/i,
    hint: (match) => `O pré-ticket já virou o ticket #${match[1]}: use get_ticket ${match[1]} em vez de converter de novo.`
  },
  {
    pattern: /pre-ticket \d+ is archived/i,
    hint: 'Pré-ticket arquivado sem ticket: não dá para converter. Abra um ticket novo com create_ticket (title, description, cliente e mesa).'
  },
  {
    pattern: /pre-ticket \d+ attachments are still being processed/i,
    hint: 'O pré-ticket (vindo de e-mail) ainda está gravando os anexos: tente converter de novo em alguns minutos.'
  },
  {
    pattern: /You do not have permission to convert pre-tickets/i,
    hint: 'Converter pré-ticket exige a permissão "Gerenciar pré-tickets" no seu usuário: peça a um administrador.'
  },
  {
    pattern: /Resource group can not be blank/i,
    hint: 'A mesa exige grupo de recurso ou equipamento na abertura: pergunte ao usuário e chame create_ticket de novo com equipment_group_id (grupos em list_equipment_groups) ou equipment_id (equipamentos do cliente em list_equipments).'
  }
];

/**
 * Dicas do `API_ERROR_HINTS` que casam com o erro da API (uma resposta pode
 * acumular mais de uma exigencia da mesa).
 * @param {{error?: string}} response
 * @returns {string} dicas unidas por espaco, ou '' quando nenhuma casa
 */
function apiErrorHint(response) {
  // O 422 traz o `detail` dentro da string `error`; o 404 o expoe como campo de topo (H22).
  const errorText = typeof response?.error === 'string' ? response.error : '';
  const detail = response?.detail && typeof response.detail === 'object' ? JSON.stringify(response.detail) : '';
  const text = `${errorText} ${detail}`;
  return API_ERROR_HINTS
    .map(({ pattern, hint }) => {
      const match = text.match(pattern);
      if (!match) return null;
      return typeof hint === 'function' ? hint(match) : hint;
    })
    .filter(Boolean)
    .join(' ');
}

/**
 * Resposta de erro para falha vinda da API v2 (`response.error` presente).
 * Padroniza o corpo "Código / Mensagem"; titulo e cauda contextual variam por slice.
 *
 * As linhas `**Código:**` e `**Mensagem:**` sao CONTRATO com consumidores (o
 * orquestrador do Prisma extrai o JSON depois de `Mensagem:`) — nao mudam.
 * Com `{ hints: true }` e uma mensagem mapeada em `API_ERROR_HINTS`, entra um
 * paragrafo `**Como resolver:**` logo apos a mensagem; sem match (ou sem a
 * opcao), a saida e identica a de sempre.
 *
 * @param {string} title - titulo em Markdown (ex: "**❌ Erro ao buscar cliente #123**")
 * @param {{status: number|string, error: string}} response - resposta da API com erro
 * @param {string} [tail] - dica contextual em Markdown (ex: "*Verifique se o cliente existe.*")
 * @param {{hints?: boolean}} [options]
 */
function apiFailureResponse(title, response, tail = '', { hints = false } = {}) {
  const hint = hints ? apiErrorHint(response) : '';
  return errorResponse(
    `${title}\n\n` +
    `**Código:** ${response.status}\n` +
    `**Mensagem:** ${response.error}\n\n` +
    (hint ? `**Como resolver:** ${hint}\n\n` : '') +
    `${tail}`
  );
}

/**
 * Extrai o `error_code` numerico do erro da API v2 a partir do shape real do
 * transporte.
 *
 * IMPORTANTE: fora do 404, `TiFluxAPI._convertErrorToResponse` NAO expoe o corpo
 * parseado — ele serializa o corpo bruto dentro da **string**
 * `response.error` (ex: `Erro HTTP 403: {"error_code":40301,...}`). Logo,
 * `response.data?.error_code` e sempre `undefined` em producao. Este helper
 * cobre os dois caminhos: `data.error_code` (se o transporte um dia passar a
 * expor o corpo) e o JSON embutido na mensagem de erro.
 *
 * @param {{error?: string, status?: number|string, data?: object}} response
 * @returns {number|undefined} codigo numerico (ex: 40301) ou undefined
 */
function extractApiErrorCode(response) {
  if (!response) return undefined;

  // 404: o transporte expoe o corpo parseado como campo de topo (H22).
  const top = response.errorCode;
  if (typeof top === 'number' && Number.isFinite(top)) return top;
  if (typeof top === 'string' && /^\d+$/.test(top.trim())) return Number(top.trim());

  const direct = response.data?.error_code;
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  if (typeof direct === 'string' && /^\d+$/.test(direct.trim())) return Number(direct.trim());

  const text = typeof response.error === 'string' ? response.error : '';
  const match = text.match(/"error_code"\s*:\s*"?(\d+)"?/);
  return match ? Number(match[1]) : undefined;
}

/**
 * Extrai o objeto `detail` do erro da API v2 a partir do shape real do transporte.
 *
 * IMPORTANTE: no 404 o transporte expoe `response.detail` (campo de topo, H22); nos
 * demais status ele serializa o corpo bruto dentro da **string** `response.error`.
 * O prefixo varia por status: em **422** e `Erro de validação: {...}`; nos demais
 * status e `Erro HTTP <status>: {...}` (ver `tiflux-api.js`). Logo,
 * `response.data?.detail` e sempre `undefined` em producao. Este helper e agnostico ao
 * prefixo (localiza o primeiro `{`) e cobre os dois caminhos: `data.detail` (se o
 * transporte um dia passar a expor o corpo) e o JSON embutido na mensagem de erro.
 *
 * @param {{error?: string, status?: number|string, data?: object}} response
 * @returns {object|undefined} objeto detail (ex: { attendance_kind: ["can't be blank"] }) ou undefined
 */
function extractApiErrorDetail(response) {
  if (!response) return undefined;

  // 404: o transporte expoe o `detail` parseado como campo de topo (H22).
  if (response.detail && typeof response.detail === 'object') return response.detail;

  if (response.data?.detail && typeof response.data.detail === 'object') {
    return response.data.detail;
  }

  const text = typeof response.error === 'string' ? response.error : '';
  if (!text) return undefined;

  // Encontra o primeiro bloco JSON na string de erro
  const braceIdx = text.indexOf('{');
  if (braceIdx === -1) return undefined;

  try {
    const parsed = JSON.parse(text.slice(braceIdx));
    return parsed.detail && typeof parsed.detail === 'object' ? parsed.detail : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Bloco Markdown "Detalhes" com as mensagens por campo do `detail` da API v2
 * (ex.: 422 42202 `{ description: ["can't be blank"] }` → `• **description:** can't be blank`).
 *
 * @param {{error?: string, data?: object}} response
 * @returns {string} '**Detalhes:**\n• **campo:** msg\n' ou '' quando nao ha detail
 */
function formatApiErrorDetail(response) {
  const detail = extractApiErrorDetail(response);
  if (!detail) return '';
  const lines = Object.entries(detail).map(([field, msgs]) => `• **${field}:** ${[msgs].flat().join(', ')}`);
  return lines.length ? `**Detalhes:**\n${lines.join('\n')}\n` : '';
}

/**
 * Cauda de um 422 de escrita (fechar, cancelar, atualizar ticket): o bloco
 * `**Detalhes:**` do `detail` da API seguido de uma frase que diz que o TiFlux
 * recusou a operacao. Substitui a cauda "verifique se o ticket existe", que mente
 * no 422 (o ticket existe; a regra de negocio e que barrou).
 *
 * @param {{error?: string, detail?: object}} response
 * @param {string} reason - frase final sem Markdown (ex: "O TiFlux recusou o fechamento pelos motivos acima.")
 * @returns {string}
 */
function apiRejectionTail(response, reason) {
  const detail = formatApiErrorDetail(response);
  const prefix = detail ? detail + '\n' : '';
  return prefix + `*${reason}*`;
}

/** error_code da API v2 para usuario sem a licenca Tickets (403). */
const TICKETS_LICENSE_ERROR_CODE = 40304;

/**
 * Texto unico do 40304 (spec 2026-12-14, Q9). A API checa a licenca POR USUARIO
 * (`require_tickets_license!`), nao por organizacao: dizer "sua organizacao nao
 * tem licenca" levava o modelo a concluir falta de modulo ou de dado.
 */
function ticketsLicenseMessage(resource = 'a consulta de tickets') {
  const what = resource.charAt(0).toUpperCase() + resource.slice(1);
  return 'Seu usuário não tem a licença Tickets. ' + what + ' não está disponível para ESTE usuário; ' +
    'não é falta de dado nem de módulo da organização. Peça ao administrador para habilitar a licença Tickets no seu usuário.';
}

/** Texto padrao (recurso = consulta de tickets). */
const TICKETS_LICENSE_MESSAGE = ticketsLicenseMessage();

/**
 * A resposta de erro da API e o 403 40304 (usuario sem a licenca Tickets)?
 * @param {{error?: string, status?: number|string, errorCode?: number, data?: object}} response
 * @returns {boolean}
 */
function isTicketsLicenseError(response) {
  return extractApiErrorCode(response) === TICKETS_LICENSE_ERROR_CODE;
}

/**
 * Resposta MCP do 40304, igual em todas as tools. Mantem as linhas `**Código:**` e
 * `**Mensagem:**` (contrato com o Prisma: `Código:` no orquestrador, `Mensagem:` no
 * action_error).
 * @param {string} [title] - titulo contextual em Markdown (padrao generico)
 * @param {string} [resource] - o que ficou indisponivel, com artigo
 *   (ex.: 'a consulta de contratos'); padrao 'a consulta de tickets'
 * @returns {{content: Array, isError: true}}
 */
function ticketsLicenseErrorResponse(title = '**🔒 Sem a licença Tickets no seu usuário**', resource) {
  return errorResponse(
    `${title}\n\n` +
    `**Código:** 403 (erro ${TICKETS_LICENSE_ERROR_CODE})\n` +
    `**Mensagem:** ${ticketsLicenseMessage(resource)}`
  );
}

module.exports = {
  TICKETS_LICENSE_ERROR_CODE, TICKETS_LICENSE_MESSAGE, ticketsLicenseMessage, isTicketsLicenseError, ticketsLicenseErrorResponse,
  errorResponse, apiErrorResponse, internalErrorResponse, toolErrorResponse, withValidationResponse, apiFailureResponse,
  validationFailure,
  API_ERROR_HINTS, apiErrorHint,
  extractApiErrorCode, extractApiErrorDetail, formatApiErrorDetail, apiRejectionTail
};
