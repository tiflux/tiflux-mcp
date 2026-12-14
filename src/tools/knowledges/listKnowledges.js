/**
 * Slice: list_knowledges — lista conhecimentos da base de conhecimento.
 *
 * Endpoint: GET /knowledges
 * Suporta filtros opcionais: search, knowledge_folder_ids (array de int → CSV),
 * limit, offset.
 *
 * Permissao:
 * - Sem permissao especial: publicos + do grupo de atendentes do usuario.
 * - Com "Gerenciar base de conhecimento": todos os conhecimentos.
 *
 * Nota: a API retorna `description` truncada em 300 caracteres.
 *
 * Coluna Pastas com NOME (spec 2026-12-14): 1 chamada a GET /knowledge-folders
 * (limit 200) por request, em paralelo com a listagem; falha → so o ID.
 * Atualizado com hora (ISO curto, Brasilia). A tabela passa por
 * renderWithinBudget: 200 itens com nomes de pasta longos cabem no teto ou
 * cortam com aviso de continuacao.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { pagination, dateTime, renderWithinBudget, cutCountLabel } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { folderLabel, loadFolderNames } = require('./knowledgeFolderNames');
const { paginationSchemaProperties } = require('../_shared/schemaProps');

const schema = {
  name: 'list_knowledges',
  description: 'Listar conhecimentos (ARTIGOS) da base de conhecimento. Pasta e artigo sao coisas diferentes: para achar a PASTA onde publicar, use list_knowledge_folders; list_knowledges devolve ARTIGOS. A coluna Pastas mostra o nome e o ID de cada pasta do artigo; Atualizado traz data e hora. Suporta busca por titulo/tags/descricao e filtro por pasta. Sem permissao especial, retorna apenas conhecimentos publicos e os do grupo de atendentes do usuario; com a permissao "Gerenciar base de conhecimento" retorna todos. A descricao e exibida truncada em ate 300 caracteres (preview — conteudo parcial).',
  inputSchema: {
    type: 'object',
    properties: {
      search: {
        type: 'string',
        description: 'Busca por titulo, tags ou inicio da descricao do conhecimento (case-insensitive).'
      },
      knowledge_folder_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Filtrar por IDs de pastas de conhecimento. Exemplo: [1, 2, 3].'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

function formatKnowledgesList(knowledges, opts = {}) {
  if (!knowledges || knowledges.length === 0) {
    return (
      'Nenhum conhecimento encontrado.\n\n' +
      '*Se voce nao tem a permissao "Gerenciar base de conhecimento", apenas conhecimentos publicos e os ' +
      'do seu grupo de atendentes sao retornados. Verifique os filtros aplicados ou ajuste as permissoes.*'
    );
  }

  const { total, offset, limit, verbosity, folderNames = new Map() } = opts;
  // Quando o total (X-Total-Items) excede o que veio nesta pagina, deixa
  // explicito "N de TOTAL" para nao subcontar buscas paginadas.
  const hasTotal = total !== undefined && total !== null && total !== knowledges.length;
  const countLabel = hasTotal ? `${knowledges.length} de ${total}` : `${knowledges.length}`;
  const tableHead = '| ID | Titulo | Privado | Pastas | Tags | Atualizado |\n|---|---|---|---|---|---|\n';

  const parts = knowledges.map(k => {
    const title = k.title ? escapeCell(k.title) : '—';
    const privado = k.private ? 'Sim' : 'Nao';
    const pastas = Array.isArray(k.knowledge_folder_ids) && k.knowledge_folder_ids.length > 0
      ? escapeCell(k.knowledge_folder_ids.map(id => folderLabel(id, folderNames.get(Number(id)))).join(', '))
      : '—';
    const tags = Array.isArray(k.tags) && k.tags.length > 0
      ? escapeCell(k.tags.join(', '))
      : '—';
    const atualizado = dateTime(k.updated_at, 'compact');
    return `| ${k.id} | ${title} | ${privado} | ${pastas} | ${tags} | ${atualizado} |\n`;
  });

  return renderWithinBudget({
    head: `**Conhecimentos (${countLabel})**\n\n${tableHead}`,
    truncatedHead: (shown) => `**Conhecimentos (${cutCountLabel(shown, total, knowledges.length)})**\n\n${tableHead}`,
    parts,
    middle: '\n*A descricao e exibida truncada em ate 300 caracteres pela API (preview parcial).*\n',
    pagination: pagination({ offset, limit, count: knowledges.length, total, unit: 'conhecimentos' }, verbosity),
    offset, limit, unit: 'conhecimentos', verbosity, total
  });
}

async function execute(args, { api, verbosity }) {
  const { search, knowledge_folder_ids, limit, offset } = args;

  try {
    const filters = {};

    if (search !== undefined) filters.search = search;
    if (Array.isArray(knowledge_folder_ids) && knowledge_folder_ids.length > 0) {
      filters.knowledge_folder_ids = knowledge_folder_ids;
    }
    if (limit !== undefined) filters.limit = parseInt(limit) || 20;
    if (offset !== undefined) filters.offset = parseInt(offset) || 1;

    const [response, folderNames] = await Promise.all([api.listKnowledges(filters), loadFolderNames(api)]);

    if (response.error) {
      return errorResponse(
        `**Erro ao listar conhecimentos**\n\n` +
        `**Codigo:** ${response.status}\n` +
        `**Mensagem:** ${response.error}\n\n` +
        `*Verifique suas permissoes e os filtros aplicados.*`
      );
    }

    const knowledges = response.data || [];
    return textResponse(formatKnowledgesList(knowledges, {
      total: response.total,
      offset: filters.offset,
      limit: filters.limit,
      verbosity,
      folderNames
    }));
  } catch (error) {
    return toolErrorResponse('Erro ao listar conhecimentos', error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar conhecimentos', execute), format: formatKnowledgesList };
