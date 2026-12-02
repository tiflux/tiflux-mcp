/**
 * Slice: create_client_user — cria um usuário cliente (portal) para um cliente.
 *
 * Endpoint: POST /clients/{id}/users (via api.createClientUser).
 * Obrigatórios: user.name e user.email.
 */

const { textResponse, createdRef } = require('../_shared/response');
const { apiFailureResponse, withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { requireField } = require('../_shared/validators');

const schema = {
  name: 'create_client_user',
  description: 'Criar um usuário do portal (cliente) para um cliente no TiFlux. Permite que o usuário acesse o portal de clientes. Campos obrigatórios: name e email do usuário.',
  inputSchema: {
    type: 'object',
    properties: {
      client_id: {
        type: 'number',
        description: 'ID do cliente ao qual o usuário será vinculado (obrigatório)'
      },
      name: {
        type: 'string',
        description: 'Nome completo do usuário (obrigatório)'
      },
      email: {
        type: 'string',
        description: 'Email do usuário — usado para login no portal (obrigatório)'
      },
      extension: {
        type: 'string',
        description: 'Ramal telefônico do usuário (opcional)'
      },
      authorization_flow: {
        type: 'boolean',
        description: 'Se o usuário precisa de autorização para acessar o portal (opcional)'
      },
      telephone: {
        type: 'string',
        description: 'Telefone do usuário (opcional)'
      },
      country_code: {
        type: 'string',
        description: 'Código do país do telefone (opcional, ex: "55" para Brasil)'
      }
    },
    required: ['client_id', 'name', 'email']
  }
};

/**
 * A resposta da API e `{ message, user: { id, name, email } }` (Swagger); o formato
 * plano `{ id, name, email }` fica como fallback. Resposta sem ID (null/ausente) recebe
 * mensagem neutra, repassando `message` da API quando vier.
 * Nome/e-mail (eco do input) e `message` (texto livre da API) passam por `inline()`
 * antes de entrar no Markdown, para nao injetar marcacao/quebras no contexto do LLM.
 */
const inline = (value) => (value === undefined || value === null ? '' : String(value).replace(/[*`]/g, '').replace(/\s+/g, ' ').trim());

function formatCreatedUser(data, { client_id, name, email }) {
  const payload = data || {};
  const createdUser = payload.user && typeof payload.user === 'object' ? payload.user : payload;
  const userName = inline(createdUser.name || name);
  const userEmail = inline(createdUser.email || email);
  const hasId = createdUser.id !== undefined && createdUser.id !== null && createdUser.id !== '';

  if (!hasId) {
    const apiMessage = typeof payload.message === 'string' ? inline(payload.message) || null : null;
    return (
      `**✅ Usuário do portal${createdRef(null, userName)} processado.**\n\n` +
      `**Nome:** ${userName}\n` +
      `**Email:** ${userEmail}\n` +
      `**Cliente:** #${client_id}\n` +
      (apiMessage ? `**Mensagem da API:** ${apiMessage}\n` : '') +
      `\n*ℹ️ A API não retornou o ID do usuário. Confira nas listagens de usuários do cliente antes de seguir.*`
    );
  }

  return (
    `**✅ Usuário do portal${createdRef(createdUser.id, userName)} criado com sucesso!**\n\n` +
    `**ID do usuário:** ${createdUser.id}\n` +
    `**Nome:** ${userName}\n` +
    `**Email:** ${userEmail}\n` +
    `**Cliente:** #${client_id}\n\n` +
    `*✅ O usuário pode acessar o portal de clientes com o email informado.*`
  );
}

async function execute(args, { api }) {
  const { client_id, name, email, extension, authorization_flow, telephone, country_code } = args;

  requireField(args, 'client_id');
  requireField(args, 'name');
  requireField(args, 'email');

  try {
    const user = { name, email };
    if (extension !== undefined) user.extension = extension;
    if (authorization_flow !== undefined) user.authorization_flow = authorization_flow;
    if (telephone !== undefined) user.telephone = telephone;
    if (country_code !== undefined) user.country_code = country_code;

    const response = await api.createClientUser(client_id, user);

    if (response.error) {
      return apiFailureResponse(
        `**❌ Erro ao criar usuário do portal para o cliente #${client_id}**`,
        response,
        '*Verifique se o cliente existe, se o email já não está em uso e se você tem permissão.*'
      );
    }

    return textResponse(formatCreatedUser(response.data, { client_id, name, email }));
  } catch (error) {
    return toolErrorResponse(`Erro ao criar usuário do portal do cliente #${client_id}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao criar usuário do portal', execute) };
