/**
 * Slice: update_knowledge — atualiza parcialmente um conhecimento existente.
 *
 * Endpoint: PUT /knowledges/{id}
 * Permissao requerida: "Gerenciar conhecimento".
 * Todos os campos sao opcionais — apenas os informados sao enviados.
 *
 * Guards client-side:
 *   1. Nenhum campo atualizavel informado → erro antes de chamar a API.
 *   2. private: false + client_ids/technical_group_ids nao-vazios → erro (422 antecipado).
 *
 * Nota: description em Markdown e convertido para HTML antes de enviar.
 * Enviar description cria nova versao do artigo.
 *
 * Contrato agora documentado na Swagger (snapshot 2026-09-23): o body aceito bate
 * 1:1 com os 8 campos de UPDATABLE_FIELDS abaixo (title, description, private,
 * tags, client_ids, technical_group_ids, knowledge_folder_ids,
 * services_catalogs_item_ids), com respostas 200/401/403/404/422 documentadas.
 * Na epoca da validacao empirica abaixo (2026-09-01) o endpoint nao estava na
 * Swagger; o contrato foi confirmado contra a API viva e permanece valido.
 *
 * Contrato validado empiricamente contra a API viva em 2026-09-01 (org de teste,
 * artigo descartavel criado e arquivado no fim). Observado:
 *   - PUT /knowledges/{id} existe e responde 200 (PATCH tambem responde 200).
 *   - Os 8 campos de UPDATABLE_FIELDS sao aceitos; campo desconhecido → 400.
 *   - Update parcial: enviar so `title` preserva `description` (nao apaga).
 *   - `knowledge_folder_ids: []` → 422 ("can't be blank"); `title: ""` e
 *     `description: ""` → 422 idem.
 *   - `private: false` sozinho zera `client_ids` e `technical_group_ids`.
 *   - `private: false` + vinculos nao-vazios → 422 (guard 2 antecipa esse erro).
 *   - ID inexistente → 404.
 * Nao verificavel pela API: a retencao das "10 ultimas versoes" (nao ha endpoint
 * de versoes) — permanece afirmacao condicional ("segundo o contrato da API").
 *
 * Sem sobrescrever no escuro (spec 2026-12-14): antes do PUT, GET /knowledges/{id}.
 * Com `expected_updated_at` e o `updated_at` atual mais novo → recusa sem PUT
 * (outra edicao entrou depois da leitura). Sem o parametro, segue e mostra
 * "Versao anterior: atualizada em ..." na confirmacao. Custo: +1 GET.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, apiFailureResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireIntField, REQUIRED_FIELD_HINTS } = require('../_shared/validators');
const { markdownToHtml } = require('../_shared/markdownToHtml');
const { dateTime } = require('../_shared/format');
const { ValidationError } = require('../_shared/validators');

const UPDATABLE_FIELDS = [
  'title',
  'description',
  'private',
  'tags',
  'client_ids',
  'technical_group_ids',
  'knowledge_folder_ids',
  'services_catalogs_item_ids'
];

/**
 * Normaliza `private` para booleano estrito antes dos guards.
 *
 * O schema declara boolean, mas um cliente MCP pode enviar a string "false".
 * Confirmado contra a API viva em 2026-09-01: ela coage "false" para false
 * (zera os vinculos) — sem normalizar aqui, o guard 2 nao dispara e o conflito
 * so aparece como 422 tardio da API.
 * Valor irreconhecivel e devolvido intacto: a validacao final e da API.
 */
function normalizePrivate(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  if (value === 1) return true;
  if (value === 0) return false;
  return value;
}

const schema = {
  name: 'update_knowledge',
  description:
    'Atualizar parcialmente um conhecimento existente na base de conhecimento do TiFlux. ' +
    'Apenas os campos informados sao atualizados — campos omitidos permanecem inalterados. ' +
    'Requer a permissao "Gerenciar conhecimento". ' +
    'ATENCAO: enviar o campo description cria uma nova versao do artigo (segundo o contrato da API, apenas as 10 ultimas versoes sao retidas). ' +
    'Para nao sobrescrever a edicao de outra pessoa: leia o artigo com get_knowledge e passe expected_updated_at com o valor que ele mostra (copie como esta, com o fuso); se outra gravacao mudou o artigo depois da sua leitura (outra atualizacao via API ou publicacao), o MCP recusa e pede para reler. A conferencia e feita logo antes de gravar (melhor esforco: uma gravacao no mesmo instante ainda passa). Rascunho/autosave da versao atual na tela NAO e detectado. ' +
    'knowledge_folder_ids SUBSTITUI as pastas do artigo: mande a lista completa (as atuais + a nova).',
  inputSchema: {
    type: 'object',
    properties: {
      knowledge_id: {
        type: 'number',
        description: 'ID do conhecimento a ser atualizado (obtido via list_knowledges ou get_knowledge).'
      },
      title: {
        type: 'string',
        description: 'Novo titulo do conhecimento (max. 255 caracteres; string vazia e rejeitada pela API).'
      },
      description: {
        type: 'string',
        description:
          'Novo corpo do conhecimento. Aceita Markdown (o MCP converte para HTML antes de enviar) ou HTML cru (idempotente). ' +
          'ATENCAO: enviar este campo cria uma nova versao — segundo o contrato da API, apenas as 10 ultimas versoes sao retidas. ' +
          'String vazia e rejeitada pela API (422).'
      },
      private: {
        type: 'boolean',
        description:
          'Se false, torna o artigo publico e zera automaticamente client_ids e technical_group_ids. ' +
          'Nao envie client_ids ou technical_group_ids nao-vazios junto com private: false.'
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Substitui as tags atuais. Cada tag nao pode conter virgula. Exemplo: ["VPN", "acesso remoto"].'
      },
      client_ids: {
        type: 'array',
        items: { type: 'number' },
        description:
          'Substitui os clientes vinculados ao artigo. Array vazio remove todos. ' +
          'So aplicavel a artigos privados — enviar junto com private: false retorna erro.'
      },
      technical_group_ids: {
        type: 'array',
        items: { type: 'number' },
        description:
          'Substitui os grupos tecnicos vinculados ao artigo. Array vazio remove todos. ' +
          'So aplicavel a artigos privados — enviar junto com private: false retorna erro.'
      },
      knowledge_folder_ids: {
        type: 'array',
        items: { type: 'number' },
        description:
          'SUBSTITUI as pastas onde o artigo esta publicado: mande a lista completa (pasta omitida sai do artigo). ' +
          'Array vazio e rejeitado pela API (422) — o artigo precisa estar em ao menos uma pasta.'
      },
      expected_updated_at: {
        type: 'string',
        description:
          'Opcional. Valor de expected_updated_at mostrado pelo get_knowledge (data/hora da ultima atualizacao que voce leu), copiado como esta: precisa ter o fuso (Z ou -03:00). ' +
          'Se outra gravacao alterou o artigo depois disso (data de atualizacao mudou), o MCP NAO grava e pede para reler com get_knowledge. Rascunho/autosave da versao atual na tela nao muda essa data e nao e detectado.'
      },
      services_catalogs_item_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Substitui os itens de catalogo de servicos vinculados ao artigo. Array vazio remove todos.'
      }
    },
    required: ['knowledge_id']
  }
};

// Comparacao em segundos: o valor que o get_knowledge mostra e o da API, mas um
// cliente pode reenviar sem os milissegundos.
function toSeconds(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

// Data/hora sem fuso seria lida no fuso do processo (UTC no Lambda, o da maquina
// no SDK): a mesma chamada daria resultados diferentes nos dois modos.
const HAS_TIMEZONE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function parseExpectedUpdatedAt(value) {
  if (value === undefined || value === null || value === '') return null;
  const seconds = HAS_TIMEZONE.test(String(value).trim()) ? toSeconds(String(value)) : null;
  if (seconds === null) {
    throw new ValidationError(`expected_updated_at invalido: "${value}"`, {
      hint: 'Use o valor de expected_updated_at mostrado pelo get_knowledge copiado como esta, com o fuso (ISO 8601, ex.: 2026-12-14T10:43:07-03:00 ou 2026-12-14T13:43:07Z).'
    });
  }
  return seconds;
}

function updateFailure(knowledge_id, response) {
  const byStatus = {
    403: {
      title: `**Erro ao atualizar conhecimento #${knowledge_id}: sem permissao**`,
      tail: '*A permissao "Gerenciar conhecimento" e necessaria para editar artigos.*'
    },
    404: {
      title: `**Erro ao atualizar conhecimento #${knowledge_id}: nao encontrado**`,
      tail: '*Conhecimento inexistente, arquivado, de outra organizacao ou nao visivel para o usuario.*'
    }
  };
  const variant = byStatus[response.status] || {
    title: `**Erro ao atualizar conhecimento #${knowledge_id}**`,
    tail: '*Verifique os dados informados e suas permissoes.*'
  };
  return apiFailureResponse(variant.title, response, variant.tail);
}

async function execute(args, { api }) {
  const knowledge_id = requireIntField(args, 'knowledge_id', null, { hint: REQUIRED_FIELD_HINTS.knowledge_id });

  // Montar body apenas com os campos informados (exceto knowledge_id)
  const body = {};
  for (const field of UPDATABLE_FIELDS) {
    if (args[field] !== undefined) {
      if (field === 'description') {
        body[field] = markdownToHtml(args[field]);
      } else if (field === 'private') {
        body[field] = normalizePrivate(args[field]);
      } else {
        body[field] = args[field];
      }
    }
  }

  // Guard 1: nenhum campo para atualizar
  if (Object.keys(body).length === 0) {
    return errorResponse(
      `**Erro: nenhum campo para atualizar o conhecimento #${knowledge_id}**\n\n` +
      `Informe ao menos um campo: title, description, private, tags, client_ids, ` +
      `technical_group_ids, knowledge_folder_ids ou services_catalogs_item_ids.\n\n` +
      `*Use get_knowledge para ver o estado atual antes de atualizar.*`
    );
  }

  // Guard 2: conflito publico x vinculos
  const tornandoPublico = body.private === false;
  const temClientIds = Array.isArray(body.client_ids) && body.client_ids.length > 0;
  const temGroupIds = Array.isArray(body.technical_group_ids) && body.technical_group_ids.length > 0;
  if (tornandoPublico && (temClientIds || temGroupIds)) {
    return errorResponse(
      `**Erro: conflito entre private: false e vinculos nao-vazios no conhecimento #${knowledge_id}**\n\n` +
      `Um artigo publico nao pode ter client_ids ou technical_group_ids. ` +
      `Enviar private: false zera automaticamente esses vinculos na API — ` +
      `nao informe client_ids ou technical_group_ids junto com private: false.\n\n` +
      `*Corrija os parametros e tente novamente.*`
    );
  }

  const expectedSec = parseExpectedUpdatedAt(args.expected_updated_at);

  try {
    const current = await api.getKnowledge(knowledge_id);
    if (current.error) return updateFailure(knowledge_id, current);

    const currentUpdatedAt = current.data?.updated_at;
    const currentSec = toSeconds(currentUpdatedAt);
    // Quem pediu a trava nao recebe gravacao sem conferencia.
    if (expectedSec !== null && currentSec === null) {
      return errorResponse(
        `**Conhecimento #${knowledge_id} nao atualizado: data de atualizacao atual ilegivel**\n\n` +
        `Voce pediu a conferencia com expected_updated_at, mas a API nao devolveu a data de atualizacao do artigo #${knowledge_id}. ` +
        'Nada foi gravado. Releia com get_knowledge; se o usuario aceitar gravar sem a conferencia, repita sem expected_updated_at.'
      );
    }
    if (expectedSec !== null && currentSec > expectedSec) {
      return errorResponse(
        `**Conhecimento #${knowledge_id} nao atualizado: mudou depois da sua leitura**\n\n` +
        `O artigo #${knowledge_id} foi alterado em ${dateTime(currentUpdatedAt, 'rich')} depois da sua leitura. ` +
        'Releia com get_knowledge e refaça a alteração sobre o texto atual.'
      );
    }

    const response = await api.updateKnowledge(knowledge_id, body);

    if (response.error) return updateFailure(knowledge_id, response);

    const k = response.data || {};
    const camposAlterados = Object.keys(body).join(', ');
    const privado = k.private !== undefined ? (k.private ? 'Privado' : 'Publico') : (body.private === false ? 'Publico' : 'Privado');
    const tags = Array.isArray(k.tags) && k.tags.length > 0
      ? k.tags.join(', ')
      : (Array.isArray(body.tags) ? body.tags.join(', ') || '—' : '—');
    const clientIds = Array.isArray(k.client_ids) && k.client_ids.length > 0
      ? k.client_ids.join(', ')
      : null;
    const groupIds = Array.isArray(k.technical_group_ids) && k.technical_group_ids.length > 0
      ? k.technical_group_ids.join(', ')
      : null;

    let text = `**Conhecimento #${knowledge_id} atualizado com sucesso!**\n\n`;
    text += `**ID:** ${k.id || knowledge_id}\n`;
    text += `**Titulo:** ${k.title || args.title || '—'}\n`;
    text += `**Visibilidade:** ${privado}\n`;
    text += `**Tags:** ${tags}\n`;
    text += `**Campos alterados:** ${camposAlterados}\n`;
    if (currentUpdatedAt) {
      text += `**Versão anterior:** atualizada em ${dateTime(currentUpdatedAt, 'rich')}\n`;
    }

    if (clientIds) {
      text += `**Clientes vinculados:** ${clientIds}\n`;
    }
    if (groupIds) {
      text += `**Grupos tecnicos vinculados:** ${groupIds}\n`;
    }

    const avisos = [];
    if (body.description !== undefined) {
      avisos.push('Nova versao do artigo criada (segundo o contrato da API, apenas as 10 ultimas versoes sao retidas).');
    }
    if (tornandoPublico) {
      avisos.push('Artigo tornado publico — client_ids e technical_group_ids foram zerados automaticamente.');
    }
    if (avisos.length > 0) {
      text += `\n*Atencao: ${avisos.join(' ')}*`;
    }

    return textResponse(text);
  } catch (error) {
    return toolErrorResponse(`Erro ao atualizar conhecimento #${knowledge_id}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao atualizar conhecimento', execute) };
