/**
 * Slice: list_integrations — integracoes da organizacao (WhatsApp Cloud, Gupshup, Z-API, Conta Azul...).
 *
 * Endpoint: GET /integrations (via api.listIntegrations), com X-Total-Items.
 * Filtros: active, type (enviado como `_type`), offset, limit (max 200).
 * O enum de `type` e o mesmo do `Validate::IndexIntegration` (api_rails): tipos que existem
 * no banco mas nao estao la (widget, slack, jira_hub) saem na listagem sem filtro e dao 422
 * se filtrados — por isso nao entram no enum.
 * Resposta: [{ id, _type, active, integration_fields }].
 *
 * Segredos: o backend ja remove tokens/chaves do `integration_fields`; o MCP aplica
 * uma denylist defensiva propria (`SECRET_KEY_PATTERN`, por substring da chave) para nao
 * vazar credencial se o backend passar a serializar um campo novo. Valores que sao URL
 * (`url`, `url_call`, `url_callback`...) saem sem userinfo (`user:pass@`), sem query
 * string e sem fragmento (`sanitizeUrl`), onde costuma ir token/assinatura.
 *
 * Rotulo: `app_name ?? name ?? —` (Conta Azul so traz `name`); a chave usada no
 * rotulo sai da lista chave/valor para nao repetir.
 */

const { textResponse } = require('../_shared/response');
const { apiFailureResponse, withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { renderList, listVerbosity } = require('../_shared/format');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { parseOptionalBoolean, parsePageArgs, ValidationError } = require('../_shared/validators');

const INTEGRATION_TYPES = Object.freeze([
  'asaas', 'call_center_pabxflex', 'call_center_vipsolutions', 'contaazul', 'github',
  'gupshup', 'jira', 'openai', 'whatsapp_cloud', 'zapi'
]);

/** Qualquer chave que pareca credencial (substring, sem diferenciar caixa) nunca e exibida. */
const SECRET_KEY_PATTERN = /(key|token|secret|password|pass|auth|credential|signature)/i;

/** Valor com esquema (`https://`, `wss://`...): tratado como URL. */
const URL_VALUE_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i;

const schema = {
  name: 'list_integrations',
  description: 'Listar as integrações da conta (WhatsApp Cloud, Gupshup, Z-API, Conta Azul, Asaas, Jira, GitHub, OpenAI, centrais telefônicas): ID, tipo, se está ativa e demais dados de configuração não sensíveis (nome do app, telefone, app_id e, quando houver, usuário, e-mail ou CNPJ da conta integrada). Chaves, tokens, senhas e credenciais nunca aparecem (nem configurações aninhadas); URLs aparecem sem usuário/senha e sem query string. Use para descobrir o integration_id e o número de uma integração de WhatsApp ou Gupshup antes de send_message, list_whatsapp_cloud_templates ou list_gupshup_templates. Filtros: active e type.',
  inputSchema: {
    type: 'object',
    properties: {
      active: {
        type: 'boolean',
        description: 'true = só integrações ativas; false = só inativas. Omita para todas.'
      },
      type: {
        type: 'string',
        enum: [...INTEGRATION_TYPES],
        description: 'Filtrar por tipo de integração (ex.: "whatsapp_cloud", "gupshup", "zapi"). Só estes tipos são aceitos pela API: outros (ex.: widget de chat do site, slack, jira_hub) aparecem na listagem sem filtro, mas não podem ser filtrados.'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

const MAX_VALUE_CHARS = 120;

/**
 * URL sem userinfo, query string e fragmento (onde credenciais costumam ir). Se nao
 * parsear, corta tudo a partir de `?`/`#` e remove o trecho `algo@` antes do host.
 */
function sanitizeUrl(text) {
  if (!/[?#@]/.test(text)) return text;
  try {
    const url = new URL(text);
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return text.split(/[?#]/)[0].replace(/^([a-z][a-z\d+.-]*:\/\/)[^/@]*@/i, '$1');
  }
}

/** Valor escalar de `integration_fields` em uma linha, cortado em MAX_VALUE_CHARS. */
function fieldValue(value) {
  if (value === null || value === undefined || value === '') return '—';
  let text = String(value).replace(/\s+/g, ' ').trim();
  if (URL_VALUE_PATTERN.test(text)) text = sanitizeUrl(text);
  return text.length > MAX_VALUE_CHARS ? `${text.slice(0, MAX_VALUE_CHARS)}…` : text;
}

/** Rotulo da integracao e a chave usada nele (para nao repetir na lista chave/valor). */
function integrationLabel(fields) {
  if (fields.app_name) return { label: fieldValue(fields.app_name), key: 'app_name' };
  if (fields.name) return { label: fieldValue(fields.name), key: 'name' };
  return { label: '—', key: null };
}

/**
 * Pares chave/valor exibidos: sem segredos, sem a chave do rotulo, sem valores vazios e
 * sem objetos/arrays (configuracoes aninhadas, ex.: usuario que autorizou o Jira, campos
 * de formulario do widget, que poluiriam a linha e podem trazer dado pessoal).
 */
function publicFields(fields, labelKey) {
  return Object.entries(fields)
    .filter(([key, value]) => key !== labelKey && !SECRET_KEY_PATTERN.test(key))
    .filter(([, value]) => value !== null && value !== undefined && value !== '' && typeof value !== 'object')
    .map(([key, value]) => `${key}: ${fieldValue(value)}`);
}

function renderIntegration(item, verbosity) {
  const fields = item.integration_fields && typeof item.integration_fields === 'object' ? item.integration_fields : {};
  const { label, key } = integrationLabel(fields);
  const status = item.active ? 'ativa' : 'inativa';
  const type = item._type || '—';
  if (verbosity === 'compact') {
    const phone = fields.phonenumber ? ` · ${fieldValue(fields.phonenumber)}` : '';
    return `#${item.id ?? '—'} ${type} · ${label} · ${status}${phone}\n`;
  }
  const pairs = publicFields(fields, key);
  const extra = pairs.length ? ` · ${pairs.join(' · ')}` : '';
  return `- **#${item.id ?? '—'} ${type} · ${label}** · ${status}${extra}\n`;
}

function format(items, { total, offset, limit, verbosity, notice = '' } = {}) {
  const text = renderList({
    items,
    title: 'Integrações',
    emptyMessage: '**Nenhuma integração encontrada.** Confira os filtros (active, type) ou se a conta tem integrações configuradas.',
    renderItem: (item) => renderIntegration(item, verbosity),
    total, offset, limit, unit: 'integrações', verbosity
  });
  return items?.length ? text + notice : text;
}

function parseType(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (!INTEGRATION_TYPES.includes(value)) {
    throw new ValidationError(`type inválido: ${JSON.stringify(value)}`, { hint: `A API só filtra por: ${INTEGRATION_TYPES.join(', ')}. Outros tipos (ex.: widget, slack, jira_hub) aparecem chamando sem type.` });
  }
  return value;
}

async function execute(args, ctx) {
  const active = parseOptionalBoolean(args.active, 'active');
  const type = parseType(args.type);
  const page = parsePageArgs(args);

  try {
    const filters = { ...page };
    if (active !== undefined) filters.active = active;
    if (type) filters._type = type;

    const response = await ctx.api.listIntegrations(filters);
    if (response.error) {
      const tail = Number(response.status) === 403
        ? '*Seu usuário não tem permissão para ver as integrações da conta. Peça ao administrador.*'
        : '*Confira os filtros enviados (active, type, limit até 200).*';
      return apiFailureResponse('**❌ Erro ao listar integrações**', response, tail);
    }

    const items = Array.isArray(response.data) ? response.data : [];
    const { verbosity, notice } = listVerbosity(ctx, items.length);
    return textResponse(format(items, { total: response.total, offset: page.offset, limit: page.limit, verbosity, notice }));
  } catch (error) {
    return toolErrorResponse('Erro ao listar integrações', error);
  }
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao listar integrações', execute),
  format,
  SECRET_KEY_PATTERN,
  sanitizeUrl,
  INTEGRATION_TYPES
};
