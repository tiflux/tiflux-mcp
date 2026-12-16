/**
 * Fragmentos de schema MCP reutilizaveis entre slices.
 *
 * Co-localizar a propriedade `ticket_number` (presente em quase todo slice de
 * ticket) num builder evita repetir o mesmo bloco em cada schema.
 */

/**
 * Propriedade de schema para `ticket_number`.
 * @param {string} description - texto descritivo (varia por tool)
 * @returns {object} objeto de schema pronto para `properties.ticket_number`
 */
function ticketNumberSchemaProperty(description) {
  return { type: 'string', description };
}

/**
 * Propriedade de schema para o filtro `started_by` (tipo de iniciador do chat),
 * identica nas 4 tools de listagem de chats. Enum fechado conforme a API v2.
 * @returns {object} objeto de schema pronto para `properties.started_by`
 */
function startedByFilterSchemaProperty() {
  return {
    type: 'string',
    enum: ['Client', 'Attendant', 'Campaign', 'API'],
    description: 'Tipo de iniciador do chat (opcional)'
  };
}

/**
 * Propriedades de schema para filtros de data por criacao (`created_at`).
 * Compartilhadas pelas 4 tools de listagem de chats (inbox, mine,
 * in_attendance, archived). Espalhar com `...createdAtFilterSchemaProperties()`
 * dentro de `inputSchema.properties`.
 * @returns {object} `{ created_at_start, created_at_end }`
 */
function createdAtFilterSchemaProperties() {
  return {
    created_at_start: {
      type: 'string',
      description: 'Filtrar chats criados a partir desta data/hora (>=). Data pura (YYYY-MM-DD) = dia inteiro em horário de Brasília (normalizado para 00:00:00-03:00). Com hora, use offset (ex.: -03:00) ou Z (opcional)'
    },
    created_at_end: {
      type: 'string',
      description: 'Filtrar chats criados até esta data/hora (<=). Data pura (YYYY-MM-DD) = dia inteiro em horário de Brasília (normalizado para 23:59:59-03:00). Com hora, use offset (ex.: -03:00) ou Z. Deve ser >= created_at_start (opcional)'
    }
  };
}

/**
 * Propriedades de schema para filtros de data por finalizacao (`finished_at`).
 * Exclusivas de `list_archived_chats` — so chats arquivados foram finalizados;
 * o backend ignora silenciosamente esses params nos demais endpoints.
 * @returns {object} `{ finished_at_start, finished_at_end }`
 */
function finishedAtFilterSchemaProperties() {
  return {
    finished_at_start: {
      type: 'string',
      description: 'Filtrar chats finalizados a partir desta data/hora (>=). Data pura (YYYY-MM-DD) = dia inteiro em horário de Brasília (normalizado para 00:00:00-03:00). Com hora, use offset (ex.: -03:00) ou Z. Só aplicável a chats arquivados (opcional)'
    },
    finished_at_end: {
      type: 'string',
      description: 'Filtrar chats finalizados até esta data/hora (<=). Data pura (YYYY-MM-DD) = dia inteiro em horário de Brasília (normalizado para 23:59:59-03:00). Com hora, use offset (ex.: -03:00) ou Z. Deve ser >= finished_at_start. Só aplicável a chats arquivados (opcional)'
    }
  };
}

/**
 * Propriedades de schema para paginação `offset`/`limit`.
 * Compartilhadas por todos os slices de listagem — espalhar com
 * `...paginationSchemaProperties()` dentro de `inputSchema.properties`.
 * @returns {object} `{ offset, limit }`
 */
function paginationSchemaProperties() {
  return {
    offset: {
      type: 'number',
      description: 'Numero da pagina (padrao: 1)'
    },
    limit: {
      type: 'number',
      description: 'Numero de resultados por pagina (padrao: 20, maximo: 200). Nas listagens pesadas, respostas acima de ~40k caracteres sao cortadas no limite de um item, com a instrucao de continuacao (offset e limit exatos para seguir sem pular nem repetir itens); em qualquer tool, acima de ~60k a resposta e cortada com aviso para reduzir o limit'
    }
  };
}

// Filtros por entidade dos relatórios de avaliação. A API de tickets aceita
// client_ids/responsible_ids/desk_ids e rejeita department_ids com 400; a de chats
// aceita department_ids/technical_group_ids (H4 da spec tickets-correcoes-auditoria).
const FEEDBACK_ENTITY_FILTERS = {
  chats: {
    department_ids: {
      type: 'string',
      description: 'IDs dos departamentos separados por vírgula (máximo 15). Aplicado às 2 chamadas.'
    },
    technical_group_ids: {
      type: 'string',
      description: 'IDs dos grupos técnicos separados por vírgula (máximo 15). Aplicado às 2 chamadas.'
    }
  },
  tickets: {
    desk_ids: {
      type: 'string',
      description: 'IDs das mesas separados por vírgula (máximo 15; repetidos são removidos). Aplicado às 2 chamadas. Mesa sem acesso para a sua chave → erro 403 da API com a mesa recusada.'
    },
    client_ids: {
      type: 'string',
      description: 'IDs dos clientes separados por vírgula (máximo 15; repetidos são removidos). Aplicado às 2 chamadas.'
    }
  }
};

/** Valores de `group_by` aceitos por entidade (spec 2026-12-16). */
const FEEDBACK_GROUP_BY = {
  chats: ['responsible', 'client', 'origin'],
  tickets: ['responsible', 'client', 'desk']
};

const FEEDBACK_GROUP_BY_DESCRIPTION = {
  chats: 'Agrupa as avaliações do período principal: responsible (por atendente), client (por cliente) ou origin (por canal). Ex.: "CSAT de chats por atendente no mês" → group_by="responsible". Uma chamada só: o MCP lê até 1.000 avaliações e devolve uma linha por grupo (avaliações, média, notas 1-2). Com group_by, include_list/offset/limit são ignorados; a comparação fica só no total.',
  tickets: 'Agrupa as avaliações do período principal: responsible (por atendente), client (por cliente) ou desk (por mesa). Ex.: "clientes com pior CSAT de tickets" → group_by="client". Uma chamada só: o MCP lê até 1.000 avaliações e devolve uma linha por grupo (avaliações, média, notas 1-2). Com group_by, include_list/offset/limit são ignorados; a comparação fica só no total.'
};

/** Chaves de filtro (*_ids) repassadas à API por entidade, na ordem do eco. */
const FEEDBACK_FILTER_KEYS = {
  chats: ['responsible_ids', 'department_ids', 'technical_group_ids'],
  tickets: ['responsible_ids', 'desk_ids', 'client_ids']
};

/**
 * Propriedades de schema dos relatórios de avaliação (feedback) de chats e
 * tickets. O núcleo (período, comparação, lista, paginação, responsible_ids) é
 * comum; os filtros por entidade divergem (`entity`): chats filtra por
 * departamento/grupo técnico, tickets por mesa/cliente. Espalhar com
 * `...feedbackReportSchemaProperties('...', 'tickets')` em `inputSchema.properties`.
 * @param {string} includeListDescription - descrição de `include_list` (varia por entidade)
 * @param {'chats'|'tickets'} entity - entidade do relatório (define os filtros extras)
 * @returns {object} propriedades prontas para `inputSchema.properties`
 */
function feedbackReportSchemaProperties(includeListDescription, entity) {
  if (!FEEDBACK_ENTITY_FILTERS[entity]) throw new Error(`feedbackReportSchemaProperties: entidade desconhecida "${entity}"`);
  return {
    start_date: {
      type: 'string',
      description: 'Início do período principal (YYYY-MM-DD, ex: "2026-07-01"). Obrigatório.'
    },
    end_date: {
      type: 'string',
      description: 'Fim do período principal (YYYY-MM-DD, ex: "2026-07-31"). Obrigatório.'
    },
    compare_start_date: {
      type: 'string',
      description: 'Início do período de comparação (YYYY-MM-DD). Opcional — se omitido, calculado automaticamente como o período imediatamente anterior de mesma duração. Informe junto com compare_end_date (par completo).'
    },
    compare_end_date: {
      type: 'string',
      description: 'Fim do período de comparação (YYYY-MM-DD). Opcional — par com compare_start_date. Se omitido, calculado automaticamente.'
    },
    include_list: {
      type: 'boolean',
      description: includeListDescription
    },
    offset: {
      type: 'integer',
      description: 'Página da lista (default: 1). Relevante apenas com include_list=true.'
    },
    limit: {
      type: 'integer',
      description: 'Itens por página (default: 20, max: 200). Relevante apenas com include_list=true.'
    },
    responsible_ids: {
      type: 'string',
      description: 'IDs dos responsáveis separados por vírgula (máximo 15). Aplicado às 2 chamadas (principal + comparação).'
    },
    ...FEEDBACK_ENTITY_FILTERS[entity],
    group_by: {
      type: 'string',
      enum: FEEDBACK_GROUP_BY[entity],
      description: FEEDBACK_GROUP_BY_DESCRIPTION[entity]
    }
  };
}

module.exports = {
  ticketNumberSchemaProperty,
  startedByFilterSchemaProperty,
  createdAtFilterSchemaProperties,
  finishedAtFilterSchemaProperties,
  paginationSchemaProperties,
  feedbackReportSchemaProperties,
  FEEDBACK_FILTER_KEYS,
  FEEDBACK_GROUP_BY
};
