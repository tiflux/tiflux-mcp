/**
 * Slice: get_knowledge — busca detalhe completo de um conhecimento pelo ID.
 *
 * Endpoint: GET /knowledges/{id}
 * Retorna: id, title, description (convertido de HTML para Markdown), tags,
 *          private, created_at, updated_at.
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

const schema = {
  name: 'get_knowledge',
  description: 'Buscar detalhe completo de um conhecimento da base de conhecimento pelo ID. O corpo (description) e retornado em Markdown (convertido de HTML). "Atualizado em" traz data e hora. Para editar o conteudo de um artigo existente, use update_knowledge passando o expected_updated_at mostrado no fim da resposta (assim a edicao de outra pessoa nao e sobrescrita). Para arquivar, use delete_knowledge.',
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

function formatKnowledge(knowledge) {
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

  const body = htmlToMarkdown(knowledge.description || '');
  if (body) {
    text += `\n---\n\n${body}\n`;
  }

  text += '\n*Para editar este conhecimento, use update_knowledge. Para arquivar o artigo, use delete_knowledge (arquivamento irreversivel pela API).*';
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

    return textResponse(formatKnowledge(response.data));
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar conhecimento #${knowledge_id}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar conhecimento', execute), format: formatKnowledge };
