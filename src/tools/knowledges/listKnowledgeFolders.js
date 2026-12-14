/**
 * Slice: list_knowledge_folders — lista pastas da base de conhecimento.
 *
 * Endpoint: GET /knowledge-folders
 * Suporta filtros opcionais: search, offset, limit.
 *
 * Permissao:
 * - Sem permissao especial: pastas que contem conhecimentos publicos ou do grupo do usuario.
 * - Com "Gerenciar base de conhecimento": todas as pastas.
 *
 * Caminho (spec 2026-12-14, L2): `search` com `>` ou `/` ("Manuais > Financeiro")
 * busca pelo ULTIMO nivel e casa o titulo exato (sem caixa/acento/espaco extra),
 * porque a busca da API e fuzzy por palavra e a API nao expoe a pasta-pai.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { pagination, truncate } = require('../_shared/format');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { parseIntStrict } = require('../_shared/validators');
const { escapeCell } = require('../_shared/markdown');
const { normalizeTitle } = require('./knowledgeFolderNames');

const PATH_SEPARATOR = /[>/]/;

// Bounds do endpoint (Swagger GET /knowledge-folders): `offset` e NUMERO DA PAGINA
// (default 1, minimo 1); `limit` sao itens por pagina (default 20, min 1, max 200).
const OFFSET_MIN = 1;
const LIMIT_MIN = 1;
const LIMIT_MAX = 200;
const LIMIT_HINT = 'Informe limit como número inteiro de 1 a 200.';
const OFFSET_HINT = 'Informe offset como o número da página: inteiro a partir de 1.';

const schema = {
  name: 'list_knowledge_folders',
  description: 'Listar pastas da base de conhecimento. Pasta e artigo sao coisas diferentes: para achar a PASTA onde publicar um artigo, use esta tool (list_knowledges devolve ARTIGOS). Caminho como "Manuais > Financeiro" ou "Manuais/Financeiro" em search: o MCP procura a pasta pelo titulo EXATO do ultimo nivel ("Financeiro") e responde "Pasta encontrada: #id" ou "Mais de uma pasta" (nesse caso pergunte ao usuario qual). Suporta busca por titulo e paginacao. Sem permissao especial, retorna apenas pastas que contem conhecimentos publicos ou dos grupos de atendentes do usuario; com a permissao "Gerenciar base de conhecimento" retorna todas.',
  inputSchema: {
    type: 'object',
    properties: {
      search: {
        type: 'string',
        description: 'Busca por titulo da pasta (case-insensitive, por palavra). Com ">" ou "/" (ex.: "Manuais > Financeiro"), casa o titulo exato do ultimo nivel.'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

function formatKnowledgeFoldersList(folders, opts = {}) {
  if (!folders || folders.length === 0) {
    return (
      'Nenhuma pasta de conhecimento encontrada.\n\n' +
      '*Se voce nao tem a permissao "Gerenciar base de conhecimento", apenas pastas com conhecimentos publicos ' +
      'ou dos seus grupos de atendentes sao retornadas. Verifique os filtros aplicados ou ajuste as permissoes.*'
    );
  }

  const { total, offset, limit, verbosity } = opts;
  const hasTotal = total !== undefined && total !== null && total !== folders.length;
  const countLabel = hasTotal ? `${folders.length} de ${total}` : `${folders.length}`;

  let text = `**Pastas de Conhecimento (${countLabel})**\n\n`;
  text += '| ID | Titulo | Descricao | Icone | Qtd | Tags |\n';
  text += '|---|---|---|---|---|---|\n';

  folders.forEach(f => {
    const titulo = f.title || '—';
    const descricao = truncate(f.description || '', 60) || '—';
    const icone = f.icon || '—';
    const qtd = f.qty_knowledges !== undefined ? f.qty_knowledges : '—';
    const tags = Array.isArray(f.tags) && f.tags.length > 0
      ? f.tags.join(', ')
      : '—';
    text += `| ${f.id} | ${titulo} | ${descricao} | ${icone} | ${qtd} | ${tags} |\n`;
  });

  text += '\n' + pagination(
    { offset, limit, count: folders.length, total, unit: 'pastas' },
    verbosity
  );
  return text;
}

/** Ultimo nivel de um caminho ("Manuais > Financeiro" → "Financeiro"); null sem separador. */
function lastPathLevel(search) {
  if (typeof search !== 'string' || !PATH_SEPARATOR.test(search)) return null;
  const levels = search.split(PATH_SEPARATOR).map(part => part.trim()).filter(Boolean);
  return levels.length > 0 ? levels[levels.length - 1] : null;
}

function exactMatchText(level, search, folders, total) {
  // Pasta cujo titulo tem "/" ou ">" ("TI/Infra") tambem casa pelo texto inteiro.
  const wanted = [normalizeTitle(level), normalizeTitle(search)];
  const matches = folders.filter(f => wanted.includes(normalizeTitle(f.title)));
  const scope = `*Conferido pelo título exato do último nível ("${escapeCell(level)}") de "${escapeCell(search)}". A pasta-pai NÃO foi conferida (a API não informa): se o caminho importa, confirme com o usuário.*`;
  const partial = Number(total) > folders.length
    ? `\n\n*Busca parcial: a API achou ${total} pastas para "${escapeCell(level)}" e só as ${folders.length} primeiras foram conferidas.*`
    : '';
  if (matches.length === 1) {
    const f = matches[0];
    return `Pasta encontrada: #${f.id} "${escapeCell(f.title)}"\n\n${scope}${partial}\n\n*Use knowledge_folder_ids: [${f.id}] para publicar nesta pasta.*`;
  }
  if (matches.length > 1) {
    const ids = matches.map(f => '#' + f.id).join(', ');
    return `Mais de uma pasta "${escapeCell(matches[0].title)}": ${ids} — pergunte ao usuário qual.\n\n${scope}${partial}`;
  }
  let text = `Nenhuma pasta com o título exato "${escapeCell(level)}".\n\n${scope}${partial}`;
  if (folders.length > 0) {
    text += `\n\nPastas com título parecido (nenhuma é exata; confirme com o usuário antes de usar):\n\n` +
      formatKnowledgeFoldersList(folders, { verbosity: 'compact' });
  }
  return text;
}

async function execute(args, { api, verbosity }) {
  const { search, limit, offset } = args;

  // Validacao ANTES do try: input externo invalido ('abc', '0x10', 1.5, -1) vira
  // erro explicito de validacao, em vez de ser coagido em silencio (`parseInt(x) || 20`
  // transformava `limit: 0` em 20 e `'0x10'` em 16) ou de cair no catch de "erro
  // interno". `parseIntStrict` e o mesmo helper usado no get_knowledge vizinho —
  // sem padrao misto dentro do modulo. Valores validos sao apenas CLAMPADOS aos
  // bounds do Swagger (listagem read-only nao deve falhar por estar fora da faixa).
  const filters = {};

  if (search !== undefined) filters.search = search;
  if (limit !== undefined) {
    filters.limit = Math.min(Math.max(parseIntStrict(limit, 'limit', { hint: LIMIT_HINT }), LIMIT_MIN), LIMIT_MAX);
  }
  if (offset !== undefined) {
    filters.offset = Math.max(parseIntStrict(offset, 'offset', { hint: OFFSET_HINT }), OFFSET_MIN);
  }

  const level = lastPathLevel(search);
  if (level) {
    // Busca pelo ultimo nivel numa pagina grande: o casamento exato e local.
    filters.search = level;
    filters.limit = LIMIT_MAX;
    filters.offset = OFFSET_MIN;
  }

  try {
    const response = await api.listKnowledgeFolders(filters);

    if (response.error) {
      return errorResponse(
        `**Erro ao listar pastas de conhecimento**\n\n` +
        `**Codigo:** ${response.status}\n` +
        `**Mensagem:** ${response.error}\n\n` +
        `*Verifique suas permissoes e os filtros aplicados.*`
      );
    }

    const folders = response.data || [];
    if (level) return textResponse(exactMatchText(level, search, folders, response.total));
    return textResponse(formatKnowledgeFoldersList(folders, {
      total: response.total,
      offset: filters.offset,
      limit: filters.limit,
      verbosity
    }));
  } catch (error) {
    return toolErrorResponse('Erro ao listar pastas de conhecimento', error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar pastas de conhecimento', execute), format: formatKnowledgeFoldersList };
