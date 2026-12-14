/**
 * Slice: create_knowledge — cria um novo conhecimento na base de conhecimento.
 *
 * Endpoint: POST /knowledges
 * Obrigatorios: title, description (HTML), knowledge_folder_ids (array de int, >= 1).
 * Opcionais: tags, private, client_ids, technical_group_ids, services_catalogs_item_ids.
 *
 * Regra: client_ids e technical_group_ids so fazem sentido quando private = true.
 * Permissao requerida: "Gerenciar conhecimento".
 *
 * Duplicata (spec 2026-12-14, Q1): a API aceita titulo repetido. Antes do POST o
 * MCP le cada pasta (GET /knowledge-folders/{id}, que lista os artigos {id, title})
 * e recusa quando ja existe artigo com o mesmo titulo (sem caixa, acento e espaco
 * extra) — a menos que allow_duplicate=true. A leitura tambem da o NOME das pastas
 * para a confirmacao. Custo: +1 GET por pasta.
 */

const { textResponse, createdRef } = require('../_shared/response');
const { errorResponse, apiFailureResponse, toolErrorResponse, withValidationResponse } = require('../_shared/errors');
const { requireField, ValidationError } = require('../_shared/validators');
const { markdownToHtml } = require('../_shared/markdownToHtml');
const { normalizeTitle, folderLabel } = require('./knowledgeFolderNames');
const { escapeCell } = require('../_shared/markdown');

const FOLDER_IDS_HINT = 'Informe knowledge_folder_ids com ao menos 1 ID de pasta (ex: [12, 34]). Para achar os IDs, use list_knowledge_folders.';

const OPTIONAL_FIELDS = [
  'tags',
  'private',
  'client_ids',
  'technical_group_ids',
  'services_catalogs_item_ids'
];

const schema = {
  name: 'create_knowledge',
  description: 'Criar um novo conhecimento (artigo) na base de conhecimento do TiFlux. Campos obrigatorios: title, description e knowledge_folder_ids (array com ao menos 1 ID de pasta; ache a PASTA com list_knowledge_folders). ' +
    'Uma chamada = UM artigo: knowledge_folder_ids [A, B] cria um unico artigo que aparece nas duas pastas, nao duas copias. Para uma copia separada por pasta, faca uma chamada por pasta. ' +
    'Antes de criar, o MCP confere as pastas: se ja existe artigo com o mesmo titulo (sem diferenca de maiusculas, acento ou espaco) em uma delas, NAO cria e devolve "Artigo ja existe: #id". Nesse caso, para mudar o conteudo use update_knowledge com esse knowledge_id; so passe allow_duplicate=true se o usuario quer mesmo outro artigo com o mesmo titulo. ' +
    'O campo description aceita Markdown (o MCP converte para HTML antes de enviar); HTML cru tambem e valido. Os campos client_ids e technical_group_ids so se aplicam quando private = true. Requer a permissao "Gerenciar conhecimento". Para arquivar, use delete_knowledge.',
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'Titulo do conhecimento (obrigatorio).'
      },
      description: {
        type: 'string',
        description: 'Corpo do conhecimento (obrigatorio). Aceita Markdown (o MCP converte para HTML antes de enviar) ou HTML cru (idempotente). Imagem so por URL: use ![alt](https://url). Base64 e arquivos locais nao sao suportados pela API. Exemplo Markdown: "## Titulo\n\n- Passo 1\n- Passo 2"'
      },
      knowledge_folder_ids: {
        type: 'array',
        items: { type: 'number' },
        minItems: 1,
        description: 'IDs das pastas de conhecimento onde o artigo sera publicado (obrigatorio, ao menos 1). Varias pastas = 1 artigo que aparece em todas (nao copias). Para achar os IDs, use list_knowledge_folders. Exemplo: [12, 34].'
      },
      allow_duplicate: {
        type: 'boolean',
        description: 'Padrao false: se ja existe artigo com o mesmo titulo numa das pastas, o MCP recusa e aponta o existente. true cria mesmo assim (so quando o usuario pediu outro artigo com o mesmo titulo).'
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Tags para categorizar o conhecimento. Cada tag nao pode conter virgula. Exemplo: ["VPN", "acesso remoto"].'
      },
      private: {
        type: 'boolean',
        description: 'Se true (padrao), o conhecimento e privado e visivel apenas para os grupos/clientes vinculados. Se false, e publico.'
      },
      client_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'IDs dos clientes com acesso ao conhecimento (so usado quando private = true). Exemplo: [100, 200].'
      },
      technical_group_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'IDs dos grupos tecnicos com acesso ao conhecimento (so usado quando private = true). Exemplo: [5, 10].'
      },
      services_catalogs_item_ids: {
        type: 'array',
        items: { type: 'number' },
        description: 'IDs dos itens de catalogo de servicos relacionados ao conhecimento. Exemplo: [301, 302].'
      }
    },
    required: ['title', 'description', 'knowledge_folder_ids']
  }
};

// Teto de GETs simultaneos: knowledge_folder_ids vem do modelo, sem limite de tamanho.
const FOLDER_READ_BATCH = 5;

/**
 * Le cada pasta (GET /knowledge-folders/{id}) em lotes paralelos. Qualquer falha aborta a
 * criacao: sem a leitura, a checagem de duplicata nao e confiavel.
 * @returns {Promise<{list?: object[], names?: Map<number,string>, failure?: object}>}
 */
async function readFolders(api, folderIds) {
  const responses = [];
  for (let start = 0; start < folderIds.length; start += FOLDER_READ_BATCH) {
    const batch = folderIds.slice(start, start + FOLDER_READ_BATCH);
    responses.push(...await Promise.all(batch.map(id => api.getKnowledgeFolder(id))));
  }
  const list = [];
  const names = new Map();
  for (let i = 0; i < folderIds.length; i++) {
    const response = responses[i];
    const id = folderIds[i];
    if (response.error) {
      return {
        failure: apiFailureResponse(
          `**Erro ao conferir a pasta #${id} antes de criar o conhecimento**`,
          response,
          response.status === 404
            ? `*A pasta #${id} nao existe ou nao e visivel para o seu usuario. Nada foi criado. Ache o ID certo com list_knowledge_folders.*`
            : '*Nada foi criado. Verifique a pasta e suas permissoes.*'
        )
      };
    }
    const folder = response.data && typeof response.data === 'object' ? response.data : {};
    list.push({ id, title: folder.title, knowledges: Array.isArray(folder.knowledges) ? folder.knowledges : [] });
    if (folder.title) names.set(Number(id), folder.title);
  }
  return { list, names };
}

function findDuplicates(folders, title) {
  const wanted = normalizeTitle(title);
  const duplicates = [];
  for (const folder of folders) {
    const match = folder.knowledges.find(k => normalizeTitle(k?.title) === wanted);
    if (match) duplicates.push({ folder, knowledge: match });
  }
  return duplicates;
}

function duplicateResponse(duplicates) {
  const lines = duplicates.map(({ folder, knowledge }) =>
    `Artigo já existe: #${knowledge.id} "${escapeCell(knowledge.title)}" na pasta "${escapeCell(folder.title || 'sem nome')}" (#${folder.id}).`
  );
  const first = duplicates[0].knowledge.id;
  return errorResponse(
    '**Conhecimento nao criado: titulo repetido na pasta**\n\n' +
    lines.join('\n') + '\n\n' +
    `Para mudar o conteúdo, use update_knowledge com knowledge_id=${first}. ` +
    'Para criar outro com o mesmo título de propósito, repita com allow_duplicate=true.'
  );
}

async function execute(args, { api }) {
  try {
    requireField(args, 'title', null, { hint: 'Informe title com o título do conhecimento.' });
    requireField(args, 'description', null, { hint: 'Informe description com o corpo do conhecimento, em Markdown ou HTML.' });
    requireField(args, 'knowledge_folder_ids', null, { hint: FOLDER_IDS_HINT });

    if (!Array.isArray(args.knowledge_folder_ids) || args.knowledge_folder_ids.length === 0) {
      throw new ValidationError('knowledge_folder_ids deve ser um array com ao menos 1 ID de pasta', { hint: FOLDER_IDS_HINT });
    }

    // 12 e "12" sao a mesma pasta: normaliza antes de deduplicar.
    const folderIds = [...new Set(args.knowledge_folder_ids.map(id => (typeof id === 'string' && /^\d+$/.test(id.trim()) ? Number(id) : id)))];
    const folders = await readFolders(api, folderIds);
    if (folders.failure) return folders.failure;

    if (args.allow_duplicate !== true && args.allow_duplicate !== 'true') {
      const duplicates = findDuplicates(folders.list, args.title);
      if (duplicates.length > 0) return duplicateResponse(duplicates);
    }

    const body = {
      title: args.title,
      description: markdownToHtml(args.description),
      knowledge_folder_ids: args.knowledge_folder_ids
    };

    for (const field of OPTIONAL_FIELDS) {
      if (args[field] !== undefined) body[field] = args[field];
    }

    const response = await api.createKnowledge(body);

    if (response.error) {
      return apiFailureResponse(
        `**Erro ao criar conhecimento "${args.title}"**`,
        response,
        '*Verifique os dados informados e suas permissoes. A permissao "Gerenciar conhecimento" e necessaria.*'
      );
    }

    const k = response.data || {};
    const privado = k.private !== undefined ? (k.private ? 'Privado' : 'Publico') : (args.private === false ? 'Publico' : 'Privado');
    const savedIds = Array.isArray(k.knowledge_folder_ids) && k.knowledge_folder_ids.length > 0
      ? k.knowledge_folder_ids
      : folderIds;
    const pastas = savedIds.map(id => folderLabel(id, folders.names.get(Number(id)))).join(', ');
    const tags = Array.isArray(k.tags) && k.tags.length > 0
      ? k.tags.join(', ')
      : (Array.isArray(args.tags) && args.tags.length > 0 ? args.tags.join(', ') : '—');

    let text = `**Conhecimento${createdRef(k.id, k.title || args.title)} criado com sucesso!**\n\n`;
    text += `**ID:** ${k.id || '(sem ID)'}\n`;
    text += `**Titulo:** ${k.title || args.title}\n`;
    text += `**Visibilidade:** ${privado}\n`;
    text += `**Pastas:** ${pastas}\n`;
    if (savedIds.length > 1) {
      text += `*(um unico artigo, publicado nas ${savedIds.length} pastas — nao sao copias)*\n`;
    }
    text += `**Tags:** ${tags}\n`;

    if (Array.isArray(k.client_ids) && k.client_ids.length > 0) {
      text += `**Clientes vinculados:** ${k.client_ids.join(', ')}\n`;
    }
    if (Array.isArray(k.technical_group_ids) && k.technical_group_ids.length > 0) {
      text += `**Grupos tecnicos vinculados:** ${k.technical_group_ids.join(', ')}\n`;
    }
    if (Array.isArray(k.services_catalogs_item_ids) && k.services_catalogs_item_ids.length > 0) {
      text += `**Itens de catalogo vinculados:** ${k.services_catalogs_item_ids.join(', ')}\n`;
    }

    text += `\n*Conhecimento criado via API TiFlux. Use o ID ${k.id || '(sem ID)'} para referencias futuras.*`;

    return textResponse(text);
  } catch (error) {
    // Título vem do input: `createdRef` achata numa linha e tira marcação Markdown/aspas;
    // sem título (a validação pode falhar justamente por isso), não interpola `undefined`.
    return toolErrorResponse(`Erro ao criar conhecimento${createdRef(undefined, args.title)}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao criar conhecimento', execute) };
