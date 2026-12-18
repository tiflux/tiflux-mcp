/**
 * chatList.js — esqueleto de formatacao das 4 listagens de chats
 * (list_inbox_chats, list_my_chats, list_in_attendance_chats, list_archived_chats).
 *
 * Extraido no pos-review do PR #111: o `formatChatsList` (cabecalho + itens +
 * paginacao com total + renderWithinBudget) e o corpo comum de cada item
 * (Cliente/Contato, Departamento, ticket, ultima msg do cliente, criado/assumido
 * em) eram identicos nas 4 slices — duplicacao real em >=3 slices (CLAUDE.md).
 * Cada slice continua dona do que a diferencia: titulo e as linhas de topo do
 * item (origem, online/atendente, aguardando, cancelado/avaliacao).
 */

const { footer, pagination, dateTime, renderWithinBudget, cutCountLabel, pageCountLabel } = require('./format');
const { ticketLine } = require('./chatTicket');
const { assumedAtLine, personLine, originLabel, waitingLabel } = require('./chatFields');
const { createdAtFilterSchemaProperties, paginationSchemaProperties, startedByFilterSchemaProperty } = require('./schemaProps');
const { commonChatListFilters } = require('./chatFilters');
const { textResponse } = require('./response');
const { errorResponse, toolErrorResponse, withValidationResponse } = require('./errors');

/**
 * Frase comum as descriptions das 4 listagens de chats (A1 da spec 2026-12-03):
 * qual filtro de data usar para "chats do periodo" e como contar sem paginar.
 * Escrita para o modelo barato (Luna/Haiku) resolver a contagem sem deducao.
 */
const CHAT_LIST_COUNT_HINT =
  'Período: para "chats do período" use created_at_start/created_at_end (chats abertos no período). ' +
  'Para CONTAR, cite o total do cabeçalho ("N de TOTAL") ou o "Total" da paginação e não pagine; diga ao usuário qual critério de data usou. ' +
  'Cada item mostra criação, entrada na fila do departamento, assumido em e última mensagem do cliente.';

/**
 * Propriedades de schema comuns as 4 listagens de chats: paginacao + filtros
 * department_id, client_id, requestor_id, number, origins e started_by (nesta
 * ordem). Espalhar com `...chatListFilterSchemaProperties()` no inicio de
 * `inputSchema.properties`; cada slice acrescenta depois os filtros proprios
 * (user_id/status, canceled, datas).
 * @returns {object}
 */
function chatListFilterSchemaProperties() {
  return {
    ...paginationSchemaProperties(),
    department_id: {
      type: 'number',
      description: 'Filtrar por ID do departamento (opcional). Para descobrir o ID a partir de um nome, use list_departments (ex: list_departments name:"financeiro").'
    },
    client_id: {
      type: 'number',
      description: 'Filtrar por ID do cliente (opcional)'
    },
    requestor_id: {
      type: 'number',
      description: 'Filtrar por ID do requerente — deve ser maior que 0 (opcional)'
    },
    number: {
      type: 'number',
      description: 'Filtrar por número de contato WhatsApp — requer licença WhatsApp (opcional)'
    },
    origins: {
      type: 'string',
      description: 'Canal(is) de origem separados por vírgula: chat, site_widget, campaign, whatsapp, whatsapp_web, gupshup, whatsapp_cloud (opcional)'
    },
    started_by: startedByFilterSchemaProperty()
  };
}

/**
 * Fluxo comum do `execute` das 4 listagens: chama a API, trata erro de API
 * (com gancho opcional para erros especificos, ex: 403), lista vazia, sucesso
 * e excecao.
 *
 * @param {object} opts
 * @param {() => Promise<object>} opts.request - chamada a API ja com os filtros
 * @param {number|string} opts.offset - pagina (exibida na mensagem de vazio)
 * @param {string} opts.noun - complemento de "Erro ao listar <noun>" (ex: 'meus chats')
 * @param {string} opts.emptyTitle - titulo em negrito da resposta vazia
 * @param {string} opts.emptyHint - frase em italico da resposta vazia
 * @param {(chats: object[], total?: number) => string} opts.render - formata a pagina
 * @param {(response: object) => (object|undefined)} [opts.onApiError] - trata erros especificos antes do generico
 * @returns {Promise<object>} resposta MCP
 */
async function executeChatList({ request, offset, noun, emptyTitle, emptyHint, render, onApiError }) {
  try {
    const response = await request();

    if (response.error) {
      const specific = onApiError?.(response);
      if (specific) return specific;
      return errorResponse(
        `**Erro ao listar ${noun}**\n\n` +
        `**Código:** ${response.status}\n` +
        `**Mensagem:** ${response.error}\n\n` +
        `*Verifique sua conexão e configurações da API.*`
      );
    }

    const chats = response.data || [];

    if (chats.length === 0) {
      return textResponse(
        `**${emptyTitle}**\n\n` +
        `**Página:** ${offset}\n\n` +
        `*${emptyHint}*`
      );
    }

    return textResponse(render(chats, response.total));
  } catch (error) {
    return toolErrorResponse(`Erro ao listar ${noun}`, error);
  }
}

/**
 * Linha "Entrou na fila em:" (`department.selected_at`, momento em que o chat
 * entrou na fila do departamento). Dado analitico: aparece em rich e compact;
 * omitida quando a API nao devolve o campo.
 *
 * @param {object|null} department
 * @param {string} verbosity
 * @returns {string}
 */
function queueEntryLine(department, verbosity) {
  if (!department?.selected_at) return '';
  return `   Entrou na fila em: ${dateTime(department.selected_at, verbosity)}\n`;
}

/**
 * Linhas comuns a todo item de listagem de chat, de "Cliente:" ate "Assumido em:".
 * Cada linha e indentada e termina em '\n'.
 *
 * @param {object} chat - chat cru da API
 * @param {string} verbosity - 'rich' | 'compact' (repassado a dateTime)
 * @returns {string}
 */
function chatItemBody(chat, verbosity) {
  const clientName = chat.client?.name || 'N/A';
  const department = chat.department?.name || 'N/A';
  const createdAt = dateTime(chat.created_at, verbosity);
  const lastClientMessage = dateTime(chat.last_client_message, verbosity);

  return (
    `   Cliente: ${clientName} | ${personLine(chat.requestor)}\n` +
    `   Departamento: ${department}\n` +
    queueEntryLine(chat.department, verbosity) +
    ticketLine(chat.ticket) +
    `   Última msg do cliente em: ${lastClientMessage}\n` +
    `   Criado em: ${createdAt}\n` +
    assumedAtLine(chat.assumed_at, verbosity)
  );
}

/**
 * Renderiza a listagem completa (cabecalho, itens, paginacao com total, rodape)
 * respeitando o orcamento de saida via renderWithinBudget.
 *
 * @param {object[]} chats - itens da pagina
 * @param {object} opts
 * @param {string} opts.title - titulo em negrito do cabecalho
 * @param {(chat: object, index: number, verbosity: string) => string} opts.formatItem
 * @param {number|string} [opts.offset]
 * @param {number|string} [opts.limit]
 * @param {string} [opts.verbosity]
 * @param {number} [opts.total] - total do header x-total-items (quando houver)
 * @param {(chats: object[], filters?: object) => string} [opts.pageSummary] - linha extra sob o cabecalho ('' omite)
 * @param {object} [opts.filters] - filtros enviados a API (repassados ao pageSummary)
 * @returns {string}
 */
function formatChatList(chats, { title, formatItem, offset, limit, verbosity, total, pageSummary, filters }) {
  const v = verbosity || 'rich';
  const currentOffset = Number.parseInt(offset) || 1;
  const currentLimit = Number.parseInt(limit) || 20;

  // Linha opcional logo abaixo do cabecalho (ex.: nao assumidos da pagina no arquivado).
  const summary = typeof pageSummary === 'function' ? pageSummary(chats, filters) : '';
  const summaryText = summary ? `${summary}\n\n` : '';
  const head = `**${title}** (${pageCountLabel(chats.length, total)})\n\n${summaryText}`;
  const truncatedHead = (shown) => `**${title}** (${cutCountLabel(shown, total, chats.length, 'encontrados')})\n\n${summaryText}`;
  const parts = chats.map((chat, index) => formatItem(chat, index, v) + '\n');

  const paginationInfo = pagination({ offset: currentOffset, limit: currentLimit, count: chats.length, total, unit: 'chats' }, v);
  const footerStr = footer(v);
  const sep = footerStr ? '\n' : '';

  return renderWithinBudget({
    head, truncatedHead, parts,
    pagination: paginationInfo, tail: sep + footerStr,
    offset: currentOffset, limit: currentLimit, unit: 'chats', verbosity: v, total
  });
}

/**
 * Item de listagem com linha de topo "Origem | Online/Offline | aguardando",
 * identico em list_inbox_chats e list_my_chats.
 */
function onlineWaitingChatItem(chat, index, verbosity) {
  const id = chat.id || 'N/A';
  const origin = originLabel(chat.origin);
  const online = chat.online ? 'Online' : 'Offline';

  return (
    `**${index + 1}. Chat #${id}**\n` +
    `   Origem: ${origin} | ${online} | ${waitingLabel(chat.waiting_answer)}\n` +
    chatItemBody(chat, verbosity)
  );
}

/**
 * Monta um slice completo de listagem de chats ({ name, schema, execute, format }).
 * Pos-review (2o ciclo) do PR #111: schema, formatChatsList e execute das 4
 * list*Chats.js eram o mesmo esqueleto variando so literais — o CPD do Sonar
 * normaliza literais e contava tudo como duplicado. Cada slice declara apenas o
 * que a diferencia.
 *
 * Ordem das propriedades do schema: paginacao + filtros comuns, `extraProperties`,
 * created_at_*, `trailingProperties`.
 *
 * @param {object} cfg
 * @param {string} cfg.name
 * @param {string} cfg.description
 * @param {object} [cfg.extraProperties]
 * @param {object} [cfg.trailingProperties]
 * @param {string} cfg.title - titulo do cabecalho da listagem
 * @param {(chat: object, index: number, verbosity: string) => string} cfg.formatItem
 * @param {string} cfg.apiMethod - metodo de TiFluxAPI (ex: 'listMyChats')
 * @param {(args: object) => object} [cfg.buildFilters] - default commonChatListFilters
 * @param {string} cfg.noun - ver executeChatList
 * @param {string} cfg.emptyTitle
 * @param {string} cfg.emptyHint
 * @param {(response: object) => (object|undefined)} [cfg.onApiError]
 * @param {(chats: object[], filters?: object) => string} [cfg.pageSummary] - linha extra sob o cabecalho (ver formatChatList)
 * @returns {{ name: string, schema: object, execute: Function, format: Function }}
 */
function defineChatListSlice({
  name, description, extraProperties = {}, trailingProperties = {},
  title, formatItem, apiMethod, buildFilters = commonChatListFilters,
  noun, emptyTitle, emptyHint, onApiError, pageSummary
}) {
  const schema = {
    name,
    description,
    inputSchema: {
      type: 'object',
      properties: {
        ...chatListFilterSchemaProperties(),
        ...extraProperties,
        ...createdAtFilterSchemaProperties(),
        ...trailingProperties
      },
      required: []
    }
  };

  function format(chats, offset, limit, verbosity, total, filters) {
    return formatChatList(chats, { title, formatItem, offset, limit, verbosity, total, pageSummary, filters });
  }

  async function execute(args, { api, verbosity }) {
    const filters = buildFilters(args);
    const { offset, limit } = filters;

    return executeChatList({
      request: () => api[apiMethod](filters),
      offset, noun, emptyTitle, emptyHint, onApiError,
      render: (chats, total) => format(chats, offset, limit, verbosity, total, filters)
    });
  }

  // `tools/call` sem `arguments` chega como undefined: o embrulho normaliza para {}.
  return { name, schema, execute: withValidationResponse(`Erro ao listar ${noun}`, execute), format };
}

module.exports = {
  chatItemBody, queueEntryLine, formatChatList, chatListFilterSchemaProperties, executeChatList,
  onlineWaitingChatItem, defineChatListSlice, CHAT_LIST_COUNT_HINT
};
