/**
 * Slice: list_archived_chats — lista chats arquivados (finalizados ou cancelados).
 *
 * Endpoint: GET /chats/archived (via api.listArchivedChats).
 * Inclui assessment (nota 1-5) e canceled (sim/não) em cada item.
 * Esqueleto (schema/execute/format) em _shared/chatList.defineChatListSlice.
 *
 * Chats sem atendimento (spec 2026-12-14, L4/Q10): a view `:archived` traz
 * `assumed_at`; nulo = ninguem assumiu. SO nesta tool o item mostra
 * "Assumido em: não assumido" (em get_chat/inbox/in_attendance a linha some, como
 * sempre) e o cabecalho conta os nao assumidos da pagina.
 */

const { finishedAtFilterSchemaProperties } = require('../_shared/schemaProps');
const { errorResponse } = require('../_shared/errors');
const { ValidationError } = require('../_shared/validators');
const { commonChatListFilters, normalizeFinishedAtFilters } = require('../_shared/chatFilters');
const { originLabel } = require('../_shared/chatFields');
const { chatItemBody, defineChatListSlice, CHAT_LIST_COUNT_HINT } = require('../_shared/chatList');

const UNASSUMED_LINE = '   Assumido em: não assumido\n';

function formatChatItem(chat, index, verbosity) {
  const id = chat.id || 'N/A';
  const origin = originLabel(chat.origin);
  const canceled = chat.canceled ? 'Sim' : 'Não';
  const assessment = chat.assessment != null ? chat.assessment : 'Sem avaliação';

  // "Assumido em" e a ultima linha do corpo comum: sem assumed_at, entra no mesmo lugar.
  return (
    `**${index + 1}. Chat #${id}**\n` +
    `   Origem: ${origin} | Cancelado: ${canceled} | Avaliação: ${assessment}\n` +
    chatItemBody(chat, verbosity) +
    (chat.assumed_at ? '' : UNASSUMED_LINE)
  );
}

// Ordem da pagina (#104938): a API aceita order_by (sempre decrescente). Com filtro de data, o MCP
// ordena pelo mesmo campo do filtro (e o que deixa o periodo antigo rapido); order_by explicito vence.
const ORDER_BY_VALUES = ['updated_at', 'finished_at', 'created_at'];
const ORDER_LABELS = { updated_at: 'atualização', finished_at: 'finalização', created_at: 'criação' };

/**
 * Campo de ordenacao enviado a API: o informado; senao finished_at com filtro finished_at_*,
 * created_at com so created_at_*; sem filtro de data, undefined (a API usa updated_at).
 * order_by fora de ORDER_BY_VALUES lança ValidationError antes da API (o enum do schema nao e
 * validado no servidor MCP; sem isto o cabecalho "Ordem:" repetiria o valor cru).
 * @param {object} args
 * @returns {string|undefined}
 */
function chooseOrderBy(args = {}) {
  if (args.order_by != null && args.order_by !== '') {
    if (!ORDER_BY_VALUES.includes(args.order_by)) {
      throw new ValidationError(`order_by inválido: ${JSON.stringify(args.order_by)}`, {
        hint: `Use ${ORDER_BY_VALUES.join(', ')} ou omita order_by (o MCP escolhe pelo filtro de data).`
      });
    }
    return args.order_by;
  }
  if (args.finished_at_start || args.finished_at_end) return 'finished_at';
  if (args.created_at_start || args.created_at_end) return 'created_at';
  return undefined;
}

function orderLine(orderBy) {
  const label = ORDER_LABELS[orderBy || 'updated_at'];
  return `Ordem: ${label} (mais recente primeiro)`;
}

function unassumedSummary(chats, filters = {}) {
  const unassumed = chats.filter(chat => !chat.assumed_at).length;
  return `Nesta página: ${unassumed} de ${chats.length} sem atendimento (não assumidos)\n` +
    orderLine(filters.order_by);
}

const slice = defineChatListSlice({
  name: 'list_archived_chats',
  description: 'Listar chats arquivados (finalizados ou cancelados) com filtros opcionais. Exibe avaliação do atendimento e status de cancelamento. ' +
    'Exemplo: "quantos chats cancelados em 2026" → canceled: true + período, uma chamada só, e cite o Total. ' +
    'Aqui há dois critérios de período: created_at_* (chats abertos no período) ou finished_at_* (chats finalizados no período); os totais diferem, então diga qual usou. ' +
    'Ordem: sempre a mais recente primeiro; com filtro de data, a página vem ordenada pela mesma data do filtro (finalização ou criação) e o cabeçalho diz a ordem ("Ordem: ..."); sem filtro de data, pela atualização. Não precisa informar order_by. ' +
    'Chats sem atendimento ("quem ficou sem atendimento ontem?") = arquivados com "Assumido em: não assumido" (ninguém assumiu). Filtre por finished_at_start/finished_at_end; o cabeçalho traz "Nesta página: X de Y sem atendimento". A contagem vale para a página: com Total maior que o limite, pagine e some. ' + CHAT_LIST_COUNT_HINT,
  extraProperties: {
    canceled: {
      type: 'boolean',
      description: 'Filtrar por cancelamento: true = somente cancelados, false = somente finalizados normalmente, omitido = todos os arquivados (opcional)'
    }
  },
  trailingProperties: {
    ...finishedAtFilterSchemaProperties(),
    order_by: {
      type: 'string',
      enum: ORDER_BY_VALUES,
      description: 'Campo da ordenação, sempre decrescente (mais recente primeiro): updated_at (atualização), finished_at (finalização) ou created_at (criação). Opcional: sem ele o MCP usa o campo do filtro de data (finished_at_* → finished_at; só created_at_* → created_at; sem data → atualização). Informe só para forçar outra ordem.'
    }
  },
  title: 'Chats Arquivados',
  formatItem: formatChatItem,
  apiMethod: 'listArchivedChats',
  buildFilters: (args) => ({
    ...commonChatListFilters(args),
    canceled: args.canceled,
    ...normalizeFinishedAtFilters(args),
    order_by: chooseOrderBy(args)
  }),
  pageSummary: unassumedSummary,
  noun: 'chats arquivados',
  emptyTitle: 'Nenhum chat arquivado encontrado',
  emptyHint: 'Não há chats arquivados com os filtros informados.',
  onApiError: (response) => (response.status === 403
    ? errorResponse(
      `**Sem permissão para listar chats arquivados**\n\n` +
      `**Código:** 403\n` +
      `**Mensagem:** ${response.error}\n\n` +
      `*Verifique se sua conta tem permissão para acessar chats arquivados.*`
    )
    : undefined)
});

module.exports = { ...slice, chooseOrderBy };
