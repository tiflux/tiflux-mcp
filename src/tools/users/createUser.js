/**
 * Slice: create_user — cria um novo usuário/agente no TiFlux (admin-only).
 *
 * Endpoint: POST /users (via api.createUser).
 * Obrigatórios: name, email, technical_group_id|technical_group_name.
 * Opcionais: whatsapp_license, tickets_license, remote_access_license, api_license, splashtop_license.
 * Requer permissão de administrador — 403 retorna mensagem clara.
 */

const { textResponse, createdRef } = require('../_shared/response');
const { apiFailureResponse, withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { requireField } = require('../_shared/validators');
const { resolveTechnicalGroup } = require('../_shared/technicalGroupResolver');
const { formatUserLicenses, licenseHint, LICENSE_FIELD_SCHEMAS, LICENSE_RULES_TEXT } = require('./userLicenses');

const LICENSE_FIELDS = [
  'whatsapp_license',
  'tickets_license',
  'remote_access_license',
  'api_license',
  'splashtop_license'
];

const schema = {
  name: 'create_user',
  description: 'Criar um novo usuário/agente no TiFlux (requer permissão de administrador). Campos obrigatórios: name, email e technical_group_id ou technical_group_name. Os campos de licença são opcionais e só são enviados se informados. O cadastro é um convite por e-mail: o usuário só entra depois de aceitar, e o ID pode não vir na hora (use search_user pelo e-mail depois). ' + LICENSE_RULES_TEXT,
  inputSchema: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Nome do usuário (obrigatório)'
      },
      email: {
        type: 'string',
        description: 'Email do usuário (obrigatório)'
      },
      technical_group_id: {
        type: 'number',
        description: 'ID do grupo técnico ao qual o usuário será vinculado (obrigatório se technical_group_name não informado). Use list_technical_groups para descobrir o id.'
      },
      technical_group_name: {
        type: 'string',
        description: 'Nome do grupo técnico (alternativa ao technical_group_id — busca fuzzy)'
      },
      ...LICENSE_FIELD_SCHEMAS
    },
    required: ['name', 'email']
  }
};

/**
 * Corpo do 201: `{ message, user: { id, name, email, user_licenses } }`.
 * `user.id: null` explicito = convite a pessoa ja existente/reconvite (a API nao
 * devolve o ID). Corpo plano com `id` (legado) tambem vale. Qualquer outro
 * formato e tratado como inesperado — nunca como convite enviado.
 */
function resolveCreatedUser(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.user && typeof data.user === 'object') {
    const { user } = data;
    if (user.id != null) return { user, kind: 'created' };
    if (user.id === null) return { user, kind: 'invited' };
    return null;
  }
  if (data.id != null) return { user: data, kind: 'created' };
  return null;
}

function formatUnexpected(args) {
  return `**⚠️ Cadastro aceito pela API, mas a resposta veio sem os dados do usuário**\n\n` +
    `**Nome:** ${args.name}\n**Email:** ${args.email}\n\n` +
    `*Não repita o cadastro. Use search_user com o e-mail para conferir se o usuário foi criado ou convidado.*`;
}

function formatCreated(resolved, args, groupId) {
  const { user, kind } = resolved;
  const name = user.name || args.name;
  const email = user.email || args.email;
  const hasId = kind === 'created';
  const licenses = formatUserLicenses(user.user_licenses);

  const title = hasId
    ? `**✅ Usuário${createdRef(user.id, name)} criado com sucesso!**`
    : `**✅ Convite enviado para ${email}**`;
  let text = `${title}\n\n`;
  if (hasId) text += `**ID:** ${user.id}\n`;
  text += `**Nome:** ${name}\n**Email:** ${email}\n**Grupo Técnico:** #${groupId}\n`;
  if (licenses) text += `${licenses}\n`;
  text += `**Situação:** convite enviado por e-mail\n\n`;
  text += hasId
    ? `*✅ Usuário criado via API TiFlux. Use o ID ${user.id} ao atribuir responsabilidades em tickets.*`
    : `*O ID do usuário ainda não está disponível. Depois que o convite for aceito, use search_user com o e-mail para obter o ID.*`;
  return text;
}

async function execute(args, { api, logger }) {
  requireField(args, 'name', null, { hint: 'Informe name com o nome completo do usuário (texto).' });
  requireField(args, 'email', null, { hint: 'Informe email com o e-mail de login do usuário (ex: "nome@empresa.com").' });

  // Resolver technical_group_id (obrigatório — via id direto ou nome)
  const groupResult = await resolveTechnicalGroup(api, {
    technical_group_id: args.technical_group_id,
    technical_group_name: args.technical_group_name
  });

  if (groupResult.error) return groupResult.response;

  const body = {
    name: args.name,
    email: args.email,
    technical_group_id: groupResult.groupId
  };

  for (const field of LICENSE_FIELDS) {
    if (args[field] !== undefined) body[field] = args[field];
  }

  try {
    const response = await api.createUser(body);

    if (response.error) {
      const is403 = response.status === 403;
      return apiFailureResponse(
        `**❌ Erro ao criar usuário "${args.name}"**`,
        response,
        licenseHint(response) || (is403
          ? '*Esta operação requer permissão de administrador.*'
          : '*Verifique os dados informados e suas permissões.*')
      );
    }

    const resolved = resolveCreatedUser(response.data);
    if (!resolved) {
      logger?.warn?.('create_user: 201 com corpo fora do formato esperado', {
        keys: response.data && typeof response.data === 'object' ? Object.keys(response.data) : typeof response.data
      });
      return textResponse(formatUnexpected(args));
    }
    return textResponse(formatCreated(resolved, args, groupResult.groupId));
  } catch (error) {
    return toolErrorResponse(`Erro ao criar usuário "${args.name}"`, error);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao criar usuário', execute) };
