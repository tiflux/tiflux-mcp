/**
 * Slice: get_knowledge — busca detalhe completo de um conhecimento pelo ID.
 *
 * Endpoint: GET /knowledges/{id}
 * Retorna: id, title, description (convertido de HTML para Markdown), tags,
 *          private, created_at, updated_at e os vinculos (client_ids,
 *          technical_group_ids, services_catalogs_item_ids — devolvidos pela
 *          view :show desde 2026-12-09). knowledge_folder_ids NAO vem no :show.
 *
 * Nome dos grupos: 1 GET /technical-groups (limit 200) so quando ha grupo;
 * falha → so `#id`. Clientes e itens de catalogo saem so com o ID (a API nao
 * filtra clientes por ID e item de catalogo exige a area): N GETs por artigo
 * nao se pagam.
 *
 * Para editar um artigo existente, use update_knowledge (PUT /knowledges/{id}).
 * Para arquivar, use delete_knowledge (soft-delete irreversivel pela API).
 *
 * Permissao: sem permissao especial retorna apenas conhecimentos publicos e
 * os do grupo de atendentes do usuario. 404 se nao visivel.
 */

const { textResponse } = require('../_shared/response');
const { apiFailureResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireIntField, REQUIRED_FIELD_HINTS } = require('../_shared/validators');
const { htmlToMarkdown } = require('../_shared/htmlToMarkdown');
const { dateOnly, dateTime } = require('../_shared/format');
const { loadTechnicalGroupNames, folderLabel, idList } = require('./knowledgeFolderNames');

const schema = {
  name: 'get_knowledge',
  description: 'Buscar detalhe completo de um conhecimento da base de conhecimento pelo ID. O corpo (description) e retornado em Markdown (convertido de HTML). "Atualizado em" traz data e hora. Mostra quem tem acesso (artigo privado: grupos de atendentes com nome e clientes por ID; artigo publico: todos) e os itens de catalogo vinculados (por ID). Para incluir ou tirar so alguns vinculos, use update_knowledge com add_*/remove_*. Para editar o conteudo de um artigo existente, use update_knowledge passando o expected_updated_at mostrado no fim da resposta (assim a edicao de outra pessoa nao e sobrescrita). Para arquivar, use delete_knowledge.',
  inputSchema: {
    type: 'object',
    properties: {
      knowledge_id: {
        type: 'number',
        description: 'ID do conhecimento a ser buscado (obtido via list_knowledges).'
      }
    },
    required: ['knowledge_id']
  }
};

function asIdArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Linhas de acesso e vinculos (entram depois de "Atualizado em", antes do corpo).
 * Grupos e clientes so em artigo privado: em publico a API devolve listas vazias
 * e a linha de acesso ja explica. Itens de catalogo: sempre em privado; em
 * publico so se houver.
 */
function formatLinks(knowledge, groupNames = new Map()) {
  const groups = asIdArray(knowledge.technical_group_ids);
  const clients = asIdArray(knowledge.client_ids);
  const items = asIdArray(knowledge.services_catalogs_item_ids);

  let text = '';
  if (knowledge.private) {
    text += '**Acesso:** restrito aos grupos e clientes abaixo\n';
    text += `**Grupos de atendentes com acesso:** ${idList(groups, (id) => folderLabel(id, groupNames.get(Number(id))), 'technical_group_ids')}\n`;
    text += `**Clientes com acesso:** ${idList(clients, undefined, 'client_ids')}${clients.length > 0 ? ' (nome via get_client)' : ''}\n`;
  } else {
    text += '**Acesso:** todos (artigo publico)\n';
  }
  if (knowledge.private || items.length > 0) {
    text += `**Itens de catálogo vinculados:** ${idList(items, undefined, 'services_catalogs_item_ids')}\n`;
  }
  return text;
}

function formatKnowledge(knowledge, groupNames) {
  const privado = knowledge.private ? 'Privado' : 'Publico';
  const tags = Array.isArray(knowledge.tags) && knowledge.tags.length > 0
    ? knowledge.tags.join(', ')
    : '—';
  const criado = dateOnly(knowledge.created_at);
  const atualizado = dateTime(knowledge.updated_at, 'rich');

  let text = `**Conhecimento: ${knowledge.title || 'N/A'}**\n\n`;
  text += `**ID:** ${knowledge.id}\n`;
  text += `**Visibilidade:** ${privado}\n`;
  text += `**Tags:** ${tags}\n`;
  text += `**Criado em:** ${criado}\n`;
  text += `**Atualizado em:** ${atualizado}\n`;
  text += formatLinks(knowledge, groupNames);

  const body = htmlToMarkdown(knowledge.description || '');
  if (body) {
    text += `\n---\n\n${body}\n`;
  }

  text += '\n*Para editar este conhecimento, use update_knowledge. Para arquivar o artigo, use delete_knowledge (arquivamento irreversivel pela API).*';
  text += '\nPara incluir ou tirar só alguns vínculos, use update_knowledge com add_*/remove_*.';
  if (knowledge.updated_at) {
    text += `\nPara atualizar sem sobrescrever outra edição, passe expected_updated_at=${knowledge.updated_at}.`;
  }

  return text;
}

async function execute(args, { api }) {
  const knowledge_id = requireIntField(args, 'knowledge_id', null, { hint: REQUIRED_FIELD_HINTS.knowledge_id });

  try {
    const response = await api.getKnowledge(knowledge_id);

    if (response.error) {
      const isNotFound = response.status === 404;
      return apiFailureResponse(
        `**Erro ao buscar conhecimento #${knowledge_id}**`,
        response,
        isNotFound
          ? '*Conhecimento inexistente, arquivado (artigos arquivados nao sao lidos pela API) ou nao visivel para o usuario. Sem a permissao "Gerenciar base de conhecimento", apenas conhecimentos publicos e os do grupo de atendentes sao acessiveis.*'
          : '*Verifique se o conhecimento existe e se voce tem permissao para acessá-lo.*'
      );
    }

    if (!response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
      return apiFailureResponse(
        `**Resposta inesperada ao buscar conhecimento #${knowledge_id}**`,
        { error: 'Resposta da API sem dados do conhecimento', status: response.status || 200 },
        `*Verifique se o conhecimento #${knowledge_id} existe.*`
      );
    }

    const knowledge = response.data;
    const needsGroupNames = knowledge.private && asIdArray(knowledge.technical_group_ids).length > 0;
    const groupNames = needsGroupNames ? await loadTechnicalGroupNames(api) : new Map();

    return textResponse(formatKnowledge(knowledge, groupNames));
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar conhecimento #${knowledge_id}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar conhecimento', execute), format: formatKnowledge };
