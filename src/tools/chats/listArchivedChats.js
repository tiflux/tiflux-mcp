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

function unassumedSummary(chats) {
  const unassumed = chats.filter(chat => !chat.assumed_at).length;
  return `Nesta página: ${unassumed} de ${chats.length} sem atendimento (não assumidos)`;
}

module.exports = defineChatListSlice({
  name: 'list_archived_chats',
  description: 'Listar chats arquivados (finalizados ou cancelados) com filtros opcionais. Exibe avaliação do atendimento e status de cancelamento. ' +
    'Exemplo: "quantos chats cancelados em 2026" → canceled: true + período, uma chamada só, e cite o Total. ' +
    'Aqui há dois critérios de período: created_at_* (chats abertos no período) ou finished_at_* (chats finalizados no período); os totais diferem, então diga qual usou. ' +
    'Chats sem atendimento ("quem ficou sem atendimento ontem?") = arquivados com "Assumido em: não assumido" (ninguém assumiu). Filtre por finished_at_start/finished_at_end; o cabeçalho traz "Nesta página: X de Y sem atendimento". A contagem vale para a página: com Total maior que o limite, pagine e some. ' + CHAT_LIST_COUNT_HINT,
  extraProperties: {
    canceled: {
      type: 'boolean',
      description: 'Filtrar por cancelamento: true = somente cancelados, false = somente finalizados normalmente, omitido = todos os arquivados (opcional)'
    }
  },
  trailingProperties: finishedAtFilterSchemaProperties(),
  title: 'Chats Arquivados',
  formatItem: formatChatItem,
  apiMethod: 'listArchivedChats',
  buildFilters: (args) => ({
    ...commonChatListFilters(args),
    canceled: args.canceled,
    ...normalizeFinishedAtFilters(args)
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
