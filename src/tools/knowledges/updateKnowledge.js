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
 *
 * Incluir/tirar vinculos sem apagar o resto (spec 2026-12-14, vinculos): os
 * parametros add_/remove_ (clientes, grupos de atendentes, itens de catalogo)
 * sao mesclados no slice sobre o GET acima: lista final = (atual ∪ add) − remove,
 * enviada no campo da API (client_ids etc.), que SUBSTITUI a lista. Sem chamada a
 * mais. Se so vieram add/remove e nada muda, o PUT nao e feito (sem nova versao
 * nem updated_at novo).
 * Concorrencia: a API NAO muda o updated_at num PUT que so altera vinculos
 * (client_ids, technical_group_ids, services_catalogs_item_ids; conferido ao vivo
 * em 2026-12-15). Logo, expected_updated_at so detecta mudancas que movem o
 * updated_at (titulo, corpo, visibilidade, publicacao): vinculos alterados por
 * outra pessoa entre a leitura dela e esta gravacao NAO sao detectados e podem ser
 * sobrescritos (o PUT leva a lista lida no GET). add_/remove_ reduzem a janela ao
 * intervalo GET→PUT, mas nao a eliminam.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, apiFailureResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireIntField, parseIntStrict, REQUIRED_FIELD_HINTS } = require('../_shared/validators');
const { markdownToHtml } = require('../_shared/markdownToHtml');
const { dateTime } = require('../_shared/format');
const { ValidationError } = require('../_shared/validators');
const { idList } = require('./knowledgeFolderNames');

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
 * Vinculos que aceitam add_/remove_. `line` e o rotulo da linha de estado na
 * resposta (mesmo texto do get_knowledge); `diff` o da linha de diferenca.
 */
const LINKS = [
  { field: 'client_ids', line: 'Clientes com acesso', diff: 'Clientes', noun: 'clientes' },
  { field: 'technical_group_ids', line: 'Grupos de atendentes com acesso', diff: 'Grupos de atendentes', noun: 'grupos de atendentes' },
  { field: 'services_catalogs_item_ids', line: 'Itens de catálogo vinculados', diff: 'Itens de catálogo', noun: 'itens de catalogo' }
];

/** add_/remove_ que exigem artigo privado (a API recusa vinculo de acesso em artigo publico). */
const ACCESS_FIELDS = new Set(['client_ids', 'technical_group_ids']);

/**
 * Le um parametro add_/remove_: undefined se ausente; senao array de inteiros sem
 * repeticao (parseIntStrict em cada item).
 */
function parseIdArray(args, key) {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) {
    throw new ValidationError(`${key} deve ser uma lista de IDs (ex.: [163])`, {
      hint: `Envie ${key} como array de inteiros, mesmo com um ID so.`
    });
  }
  return [...new Set(value.map((id, i) => parseIntStrict(id, `${key}[${i}]`, { hint: `Cada item de ${key} precisa ser um ID inteiro.` })))];
}

/** IDs sem '#'; vazio → nenhum; acima de 50, aviso de lista incompleta (idList, igual ao get_knowledge). */
function plainIds(ids, field) {
  return idList(ids, String, field);
}

function hashIds(ids) {
  return ids.map(id => `#${id}`).join(', ');
}

/** IDs numericos sem repeticao (a API pode devolver string ou duplicado). */
function asIdArray(value) {
  return Array.isArray(value) ? [...new Set(value.map(Number))] : [];
}

/** `+3 · −2`; sem diferenca → `sem mudanca`. */
function diffText(before, after) {
  const beforeSet = new Set(before);
  const afterSet = new Set(after);
  const parts = [
    ...after.filter(id => !beforeSet.has(id)).map(id => `+${id}`),
    ...before.filter(id => !afterSet.has(id)).map(id => `−${id}`)
  ];
  return parts.length > 0 ? parts.join(' · ') : 'sem mudanca';
}

function sameIds(a, b) {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every(id => set.has(id));
}

/**
 * Guards locais dos add_/remove_, antes de qualquer chamada. Devolve a mensagem
 * de erro ou null.
 */
function linkOpsConflict(knowledge_id, args, ops, body) {
  for (const { field } of LINKS) {
    const op = ops[field];
    if (!op) continue;
    if (body[field] !== undefined) {
      return `**Erro: ${field} junto com add_${field}/remove_${field} no conhecimento #${knowledge_id}**\n\n` +
        `Use um ou outro: ${field} SUBSTITUI a lista inteira; add_${field}/remove_${field} incluem ou tiram so alguns, mantendo os demais.\n\n` +
        '*Nada foi gravado. Corrija os parametros e tente novamente.*';
    }
    const both = (op.add || []).filter(id => (op.remove || []).includes(id));
    if (both.length > 0) {
      return `**Erro: o mesmo ID em add_${field} e remove_${field} no conhecimento #${knowledge_id}**\n\n` +
        `IDs repetidos: ${hashIds(both)}. Informe cada ID so em uma das listas.\n\n` +
        '*Nada foi gravado. Corrija os parametros e tente novamente.*';
    }
  }
  return null;
}

function publicAddConflict(knowledge_id, ops, reason) {
  const fields = [...ACCESS_FIELDS].filter(f => ops[f]?.add?.length > 0).map(f => `add_${f}`);
  if (fields.length === 0) return null;
  return `**Erro: ${fields.join(' e ')} em artigo que fica publico (conhecimento #${knowledge_id})**\n\n` +
    `${reason} Clientes e grupos de atendentes so podem ser vinculados a artigo privado. ` +
    'Para liberar o acesso, mande private: true junto.\n\n' +
    '*Nada foi gravado.*';
}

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
    'Para nao sobrescrever a edicao de outra pessoa: leia o artigo com get_knowledge e passe expected_updated_at com o valor que ele mostra (copie como esta, com o fuso); se outra gravacao mudou o artigo depois da sua leitura (outra atualizacao via API ou publicacao), o MCP recusa e pede para reler. A conferencia e feita logo antes de gravar (melhor esforco: uma gravacao no mesmo instante ainda passa). Rascunho/autosave da versao atual na tela NAO e detectado. Mudanca so de vinculos (clientes, grupos, itens de catalogo) feita por outra pessoa tambem NAO e detectada: a API nao muda a data de atualizacao nesse caso. ' +
    'knowledge_folder_ids SUBSTITUI as pastas do artigo: mande a lista completa (as atuais + a nova). ' +
    'client_ids, technical_group_ids e services_catalogs_item_ids tambem SUBSTITUEM a lista inteira: prefira add_*/remove_*, principalmente se a lista mostrada estiver marcada como LISTA INCOMPLETA. ' +
    'Para liberar o artigo para mais um cliente/grupo ou ligar mais um item de catalogo, use add_client_ids/add_technical_group_ids/add_services_catalogs_item_ids: nao apaga os que ja estao. Para tirar so alguns, use remove_*. ' +
    'Clientes e grupos so valem em artigo privado: em artigo publico, mande private: true junto com add_client_ids/add_technical_group_ids. ' +
    'Se o pedido nao muda nada (ID ja vinculado, ou remocao de ID que nao estava), o MCP nao grava e responde "nada mudou".',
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
          'SUBSTITUI a lista inteira de clientes com acesso ao artigo; para incluir ou tirar so alguns, use add_client_ids/remove_client_ids. Array vazio remove todos. ' +
          'So aplicavel a artigos privados — enviar junto com private: false retorna erro.'
      },
      technical_group_ids: {
        type: 'array',
        items: { type: 'number' },
        description:
          'SUBSTITUI a lista inteira de grupos de atendentes com acesso ao artigo; para incluir ou tirar so alguns, use add_technical_group_ids/remove_technical_group_ids. Array vazio remove todos. ' +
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
        description: 'SUBSTITUI a lista inteira de itens de catalogo de servicos vinculados ao artigo; para incluir ou tirar so alguns, use add_services_catalogs_item_ids/remove_services_catalogs_item_ids. Array vazio remove todos.'
      },
      add_client_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Clientes a INCLUIR no acesso ao artigo, mantendo os que ja estao (ID via search_client). So em artigo privado: se o artigo e publico, mande private: true junto. Nao use junto com client_ids.'
      },
      remove_client_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Clientes a TIRAR do acesso ao artigo, mantendo os demais. Nao use junto com client_ids.'
      },
      add_technical_group_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Grupos de atendentes a INCLUIR no acesso ao artigo, mantendo os que ja estao (ID via list_technical_groups). So em artigo privado: se o artigo e publico, mande private: true junto. Nao use junto com technical_group_ids.'
      },
      remove_technical_group_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Grupos de atendentes a TIRAR do acesso ao artigo, mantendo os demais. Nao use junto com technical_group_ids.'
      },
      add_services_catalogs_item_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Itens de catalogo a VINCULAR ao artigo, mantendo os que ja estao (ID via search_catalog_item). Vale para artigo publico ou privado. Nao use junto com services_catalogs_item_ids.'
      },
      remove_services_catalogs_item_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'Itens de catalogo a DESVINCULAR do artigo, mantendo os demais. Nao use junto com services_catalogs_item_ids.'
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

/** add_/remove_ por vinculo: { client_ids: { add, remove } } (so os informados). */
function parseLinkOps(args) {
  const ops = {};
  for (const { field } of LINKS) {
    const add = parseIdArray(args, `add_${field}`);
    const remove = parseIdArray(args, `remove_${field}`);
    if (add !== undefined || remove !== undefined) ops[field] = { add, remove };
  }
  return ops;
}

/**
 * Mescla os add_/remove_ sobre o estado atual (GET). Escreve em `body` so os
 * campos cuja lista muda e devolve o relatorio por vinculo, ou `{ missing }` se a
 * API nao devolveu a lista atual (mesclar sobre "nada" apagaria os vinculos).
 */
function mergeLinkOps(ops, currentData, body, tornandoPublico) {
  const report = {};
  for (const { field } of LINKS) {
    const op = ops[field];
    if (!op) continue;
    // private: false zera clientes e grupos na API: o remove nao tem o que fazer.
    if (tornandoPublico && ACCESS_FIELDS.has(field)) continue;
    if (!Array.isArray(currentData?.[field])) return { missing: field };
    const before = asIdArray(currentData[field]);
    const beforeSet = new Set(before);
    const add = op.add || [];
    const remove = op.remove || [];
    const removeSet = new Set(remove);
    const after = [...before, ...add.filter(id => !beforeSet.has(id))].filter(id => !removeSet.has(id));
    report[field] = {
      before,
      after,
      alreadyLinked: add.filter(id => beforeSet.has(id)),
      notLinked: remove.filter(id => !beforeSet.has(id))
    };
    if (!sameIds(before, after)) body[field] = after;
  }
  return { report };
}

function skippedOpsLines(report) {
  const lines = [];
  for (const { field, noun } of LINKS) {
    const r = report[field];
    if (!r) continue;
    if (r.alreadyLinked.length > 0) lines.push(`- ${noun[0].toUpperCase()}${noun.slice(1)} que ja estavam vinculados: ${hashIds(r.alreadyLinked)}`);
    if (r.notLinked.length > 0) lines.push(`- ${noun[0].toUpperCase()}${noun.slice(1)} que nao estavam vinculados (remocao ignorada): ${hashIds(r.notLinked)}`);
  }
  return lines;
}

function nothingChangedResponse(knowledge_id, report) {
  const lines = skippedOpsLines(report);
  return textResponse(
    `**Conhecimento #${knowledge_id}: nada mudou**\n\n` +
    'Os vinculos pedidos ja estavam assim. Nada foi gravado (sem nova versao; a data de atualizacao continua a mesma).\n' +
    (lines.length > 0 ? `\n${lines.join('\n')}\n` : '') +
    '\n*Use get_knowledge para ver os vinculos atuais.*'
  );
}

/** Estado final de um vinculo: resposta da API, senao o que foi enviado, senao o lido no GET. */
function finalIds(field, k, body, currentData) {
  if (Array.isArray(k[field])) return asIdArray(k[field]);
  if (Array.isArray(body[field])) return asIdArray(body[field]);
  return asIdArray(currentData?.[field]);
}

function linkLines(k, body, currentData, args, report) {
  const touched = LINKS.filter(({ field }) => args[field] !== undefined || report[field]);
  let text = '';
  for (const { field, line } of LINKS) {
    // Vinculo nao tocado: so o que a API devolveu (comportamento anterior).
    const ids = touched.length > 0 ? finalIds(field, k, body, currentData) : asIdArray(k[field]);
    // Linhas antigas: so com IDs. Vinculo tocado: as tres aparecem, mesmo vazias.
    if (touched.length > 0 || ids.length > 0) text += `**${line}:** ${plainIds(ids, field)}\n`;
  }
  for (const { field, diff } of touched) {
    const before = asIdArray(currentData?.[field]);
    text += `**${diff}:** ${diffText(before, finalIds(field, k, body, currentData))}\n`;
  }
  return text;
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
  const ops = parseLinkOps(args);
  const hasOps = Object.keys(ops).length > 0;

  // Guard 1: nenhum campo para atualizar
  if (Object.keys(body).length === 0 && !hasOps) {
    return errorResponse(
      `**Erro: nenhum campo para atualizar o conhecimento #${knowledge_id}**\n\n` +
      `Informe ao menos um campo: title, description, private, tags, client_ids, ` +
      `technical_group_ids, knowledge_folder_ids, services_catalogs_item_ids ou add_*/remove_*.\n\n` +
      `*Use get_knowledge para ver o estado atual antes de atualizar.*`
    );
  }

  // Guards dos add_/remove_: lista inteira junto, mesmo ID nas duas listas.
  const opsConflict = linkOpsConflict(knowledge_id, args, ops, body);
  if (opsConflict) return errorResponse(opsConflict);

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
  if (tornandoPublico) {
    const conflict = publicAddConflict(knowledge_id, ops, 'Voce mandou private: false (torna o artigo publico).');
    if (conflict) return errorResponse(conflict);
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

    let report = {};
    if (hasOps) {
      // Artigo ja publico e private nao vem true: incluir cliente/grupo daria 422.
      if (current.data?.private === false && body.private !== true) {
        const conflict = publicAddConflict(knowledge_id, ops, `O conhecimento #${knowledge_id} e publico hoje.`);
        if (conflict) return errorResponse(conflict);
      }
      const merged = mergeLinkOps(ops, current.data, body, tornandoPublico);
      if (merged.missing) {
        return errorResponse(
          `**Conhecimento #${knowledge_id} nao atualizado: lista atual de ${merged.missing} indisponivel**\n\n` +
          `A API nao devolveu os ${merged.missing} atuais do artigo, entao incluir/tirar so alguns poderia apagar os outros. Nada foi gravado. ` +
          `Leia os vinculos com get_knowledge e mande a lista completa em ${merged.missing}.`
        );
      }
      report = merged.report;
      if (Object.keys(body).length === 0) return nothingChangedResponse(knowledge_id, report);
    }

    const response = await api.updateKnowledge(knowledge_id, body);

    if (response.error) return updateFailure(knowledge_id, response);

    const k = response.data || {};
    const camposAlterados = Object.keys(body).join(', ');
    const privado = k.private !== undefined ? (k.private ? 'Privado' : 'Publico') : (body.private === false ? 'Publico' : 'Privado');
    const tags = Array.isArray(k.tags) && k.tags.length > 0
      ? k.tags.join(', ')
      : (Array.isArray(body.tags) ? body.tags.join(', ') || '—' : '—');

    let text = `**Conhecimento #${knowledge_id} atualizado com sucesso!**\n\n`;
    text += `**ID:** ${k.id || knowledge_id}\n`;
    text += `**Titulo:** ${k.title || args.title || '—'}\n`;
    text += `**Visibilidade:** ${privado}\n`;
    text += `**Tags:** ${tags}\n`;
    text += `**Campos alterados:** ${camposAlterados}\n`;
    if (currentUpdatedAt) {
      text += `**Versão anterior:** atualizada em ${dateTime(currentUpdatedAt, 'rich')}\n`;
    }

    text += linkLines(k, body, current.data, args, report);

    const skipped = skippedOpsLines(report);
    if (skipped.length > 0) {
      text += `\n**Nao aplicado (ja estava assim):**\n${skipped.join('\n')}\n`;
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
