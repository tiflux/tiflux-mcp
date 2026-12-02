/**
 * Slice: search_catalog_item — busca/lista itens de catalogo de uma mesa.
 *
 * Endpoints: GET /desks (resolver desk_name) + GET /desks/{id}/services-catalogs-items.
 * Regras:
 *   - desk_id OU desk_name obrigatorio; search, catalog_item_name, area_id e catalog_id opcionais
 *   - mesa sozinha (sem criterio) -> lista todos os itens da mesa, paginado (total via X-Total-Items)
 *   - search filtra server-side por nome do catalogo, area ou item (parcial, case-insensitive)
 *   - search presente -> retorna listagem com hierarquia (nunca colapsa)
 *   - catalog_item_name filtra client-side por nome do item (case-insensitive, partial)
 *   - 1 match exato de nome (catalog_item_name) -> detalhado; multiplos -> erro com lista; listagem -> formato resumido
 *
 *   - listagens: cabecalho e linhas de item do formato historico; rodape de paginacao so quando
 *     ha mais itens que a pagina; compact (1 linha por item, com IDs) explicito ou automatico
 *     acima de AUTO_COMPACT_LIMIT; corte no teto RESPONSE_ITEM_BUDGET
 *   - vazio: 1a linha historica + diagnostico (mesa sem itens -> list_desk_services_catalogs;
 *     search sem match -> GET extra limit=1 sem name para dizer se a mesa tem itens)
 *   - pagina vazia com offset > 1 e total (X-Total-Items) > 0 -> offset alem do fim: resposta
 *     sem isError com total e ultima pagina (sem diagnostico de mesa vazia nem GET extra);
 *     offset > 1 sem total -> "pode estar alem do fim" (sem isError); total > 0 nunca vira
 *     "mesa sem itens"
 *   - total desconhecido + pagina cheia -> rodape de paginacao (pode haver mais)
 *
 * Preserva contrato do handler legado: em erro/multiplas, resposta tem isError: true.
 */

const { errorResponse, withValidationResponse } = require('../_shared/errors');
const { ValidationError } = require('../_shared/validators');
const { resolveDeskName } = require('../_shared/deskResolver');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { pagination, renderWithinBudget, cutCountLabel, listVerbosity } = require('../_shared/format');

const schema = {
  name: 'search_catalog_item',
  description: 'Listar ou buscar os itens de catálogo selecionáveis em tickets de uma mesa. Só a mesa (desk_id ou desk_name) lista todos os itens dela, paginado; search filtra server-side por catálogo, área ou item; catalog_item_name localiza um item por nome (1 match → detalhe); area_id/catalog_id restringem o escopo. Mesa sem itens: a resposta avisa e aponta list_desk_services_catalogs. DIFERENTE de list_services_catalog_items (itens de uma área específica, incluindo inativos não visíveis aqui) e de list_desk_services_catalogs (catálogos vinculados à mesa).',
  inputSchema: {
    type: 'object',
    properties: {
      desk_id: {
        type: 'number',
        description: 'ID da mesa onde buscar itens de catálogo. Obrigatório: informe desk_id ou desk_name (para achar a mesa, use list_desks).'
      },
      desk_name: {
        type: 'string',
        description: 'Nome da mesa para busca automática (alternativa ao desk_id; um dos dois é obrigatório). Aceita nomes parciais (ex: "cansados" resolve para "Dev - Cansados").'
      },
      search: {
        type: 'string',
        description: 'Termo livre para busca server-side por nome de catálogo, área ou item de serviço. Busca parcial, sem distinção de maiúsculas/minúsculas e ignora acentos. Retorna listagem com hierarquia completa (catálogo → área → item). Combine com area_id ou catalog_id para restringir o escopo.'
      },
      catalog_item_name: {
        type: 'string',
        description: 'Nome do item de catálogo a ser buscado (busca client-side, parcial, case-insensitive, somente por nome do item). 1 match → detalhe; múltiplos → erro com lista. Opcional; ignorado quando search é informado.'
      },
      area_id: {
        type: 'number',
        description: 'ID da área de serviços para filtrar os resultados. Quando fornecido sem catalog_item_name ou search, lista todos os itens da área.'
      },
      catalog_id: {
        type: 'number',
        description: 'ID do catálogo de serviços para filtrar os resultados. Quando fornecido sem catalog_item_name ou search, lista todos os itens do catálogo.'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

function errorTextResponse(message) {
  return errorResponse(`Erro ao buscar item de catalogo: ${message}`);
}

const NO_ITEMS_HINT = (deskId) =>
  `A mesa ${deskId} não tem itens de catálogo selecionáveis; veja os catálogos vinculados com list_desk_services_catalogs.`;
const LIST_BY_DESK_HINT = 'Para ver todos os itens da mesa, chame search_catalog_item só com a mesa.';

/** offset/limit efetivos, com os mesmos limites que o transporte manda para a API (1-based, 1..200). */
const effectiveOffset = (offset) => Math.max(1, Number.parseInt(offset, 10) || 1);
const effectiveLimit = (limit) => Math.min(200, Math.max(1, Number.parseInt(limit, 10) || 20));

/** Nome/ID de area ou catalogo tolerando referencia nula (item orfao nao derruba a listagem). */
const refName = (ref) => ref?.name ?? 'N/A';
const refId = (ref) => ref?.id ?? 'N/A';

/**
 * Diagnostico do `search` sem match: 1 GET barato (limit=1, sem name) le o total
 * de itens da mesa. Erro ou total ausente → '' (nao mascara a mensagem original).
 */
async function searchMissHint(api, deskId) {
  try {
    const probe = await api.searchCatalogItems(deskId, { limit: 1 });
    if (!probe || probe.error || typeof probe.total !== 'number') return '';
    if (probe.total === 0) return `\n${NO_ITEMS_HINT(deskId)}`;
    return `\nA mesa ${deskId} tem ${probe.total} itens de catálogo; chame search_catalog_item só com a mesa (desk_id: ${deskId}) para listá-los.`;
  } catch {
    return '';
  }
}

/**
 * Pagina vazia por offset alem do fim: com offset > 1 e total conhecido > 0 a mesa
 * (ou o filtro) tem itens — so a pagina pedida passou do fim. Retorna null fora desse caso.
 */
function beyondLastPageMessage(deskId, total, offset, limit, { search, area_id, catalog_id }) {
  const currentOffset = effectiveOffset(offset);
  if (currentOffset <= 1) return null;
  if (typeof total !== 'number') {
    // Sem X-Total-Items: com offset > 1 a pagina vazia nao prova que a mesa esta vazia.
    return `Nenhum item de catalogo nesta página (offset: ${currentOffset}): a página pode estar além do fim. Use offset: 1 para ver o início da lista.`;
  }
  if (total <= 0) return null;
  const currentLimit = effectiveLimit(limit);
  const lastPage = Math.ceil(total / currentLimit);
  let scope = `A mesa ${deskId} tem ${total} itens de catálogo`;
  if (search) scope = `A busca pelo termo "${search}" na mesa ${deskId} tem ${total} itens`;
  else if (area_id || catalog_id) scope = `A mesa ${deskId} tem ${total} itens de catálogo com os filtros informados`;
  return `Nenhum item de catalogo nesta página (offset: ${currentOffset}): a página está além do fim.
${scope}; com limit ${currentLimit}, a última página é offset: ${lastPage}. Use offset de 1 a ${lastPage}.`;
}

async function emptyResultMessage(api, deskId, { search, area_id, catalog_id, total }) {
  if (search) {
    return `Nenhum item de catalogo encontrado com o termo: "${search}"${await searchMissHint(api, deskId)}`;
  }
  const filterInfo = [];
  if (area_id) filterInfo.push(`area_id=${area_id}`);
  if (catalog_id) filterInfo.push(`catalog_id=${catalog_id}`);
  if (filterInfo.length > 0) {
    return `Nenhum item de catalogo encontrado na mesa ${deskId} com filtros: ${filterInfo.join(', ')}\n${LIST_BY_DESK_HINT}`;
  }
  if (typeof total === 'number' && total > 0) {
    // Pagina vazia com total > 0 (inconsistencia da API): nunca afirmar que a mesa nao tem itens.
    return `Nenhum item de catalogo encontrado na mesa ${deskId} nesta página, mas a API informa ${total} itens; repita a chamada com offset: 1.`;
  }
  return `Nenhum item de catalogo encontrado na mesa ${deskId}\n${NO_ITEMS_HINT(deskId)}`;
}

/**
 * Listagem com o cabecalho e as linhas de item do formato historico (o `search`
 * usa acento, as demais nao). Paginacao so acrescentada quando o total conhecido
 * passa dos itens da pagina; compact = 1 linha por item sem perder IDs.
 */
function renderListing(items, { accented, filters, total, offset, limit }, ctx) {
  const { verbosity, notice } = listVerbosity(ctx, items.length);
  const compact = verbosity === 'compact';
  const areaLabel = accented ? 'Área' : 'Area';
  const catalogLabel = accented ? 'Catálogo' : 'Catalogo';
  const title = accented ? 'Itens de catálogo encontrados' : 'Itens de catalogo encontrados';
  const headerInfo = filters.length > 0 ? `\nFiltros: ${filters.join(', ')}` : '';

  const itemSep = compact ? '\n' : '\n\n';
  const parts = items.map((item, idx) => {
    const sep = idx === 0 ? '' : itemSep;
    if (compact) {
      return `${sep}- ${item.name} (ID: ${item.id}) · ${refName(item.area)} (ID: ${refId(item.area)}) · ${refName(item.catalog)} (ID: ${refId(item.catalog)})`;
    }
    return `${sep}- ${item.name} (ID: ${item.id})\n  ${areaLabel}: ${refName(item.area)} (ID: ${refId(item.area)})\n  ${catalogLabel}: ${refName(item.catalog)} (ID: ${refId(item.catalog)})`;
  });

  const currentLimit = effectiveLimit(limit);
  // Total desconhecido (sem X-Total-Items): pagina cheia = pode haver mais (heuristica do pagination()).
  const hasMore = typeof total === 'number' ? total > items.length : items.length === currentLimit;
  const paginationText = hasMore
    ? `\n${pagination({ offset, limit: currentLimit, count: items.length, total }, verbosity)}`
    : '';

  return renderWithinBudget({
    head: `${title} (${items.length}):${headerInfo}\n\n`,
    truncatedHead: (shown) => `${title} (${cutCountLabel(shown, total, items.length)}):${headerInfo}\n\n`,
    parts,
    pagination: paginationText,
    tail: notice,
    offset, limit, verbosity, total
  });
}

function textResult(text) {
  return { content: [{ type: 'text', text }] };
}

function findByName(items, catalog_item_name) {
  const searchTerm = catalog_item_name.toLowerCase();
  const matchingItems = items.filter(item => item.name.toLowerCase().includes(searchTerm));

  if (matchingItems.length === 0) {
    throw new Error(`Nenhum item de catalogo encontrado com o nome: ${catalog_item_name}`);
  }
  if (matchingItems.length > 1) {
    const itemNames = matchingItems.map(item =>
      `${item.name} (ID: ${item.id}, Area: ${refName(item.area)}, Catalogo: ${refName(item.catalog)})`
    ).join('\n');
    throw new Error(`Multiplos itens de catalogo encontrados com o nome "${catalog_item_name}":\n${itemNames}\n\nUse um nome mais especifico ou forneça area_id/catalog_id para filtrar.`);
  }
  const item = matchingItems[0];
  return textResult(`Item de catalogo encontrado:\n\nID: ${item.id}\nNome: ${item.name}\nArea: ${refName(item.area)} (ID: ${refId(item.area)})\nCatalogo: ${refName(item.catalog)} (ID: ${refId(item.catalog)})\nTempo inicial: ${item.start_time}\nTempo final: ${item.end_time}`);
}

async function execute(args, ctx) {
  const { api } = ctx;
  const {
    desk_id,
    desk_name,
    search,
    catalog_item_name,
    area_id,
    catalog_id,
    limit,
    offset
  } = args;

  // Validação de input antes do try: volta como "Problema / Como resolver" pelo embrulho
  // do export. Os `throw` dentro do try (sem resultado, ambíguo, erro da API) são
  // resultado de busca e seguem no formato próprio do catch.
  if (!desk_id && !desk_name) {
    throw new ValidationError('desk_id ou desk_name é obrigatório para buscar itens de catálogo', {
      hint: 'Informe desk_id (ID da mesa) ou desk_name (nome, aceita parcial). Para achar a mesa, use list_desks; get_desk mostra os catálogos da mesa.'
    });
  }

  try {
    let finalDeskId = desk_id;
    if (!finalDeskId && desk_name) {
      const resolved = await resolveDeskName(api, desk_name);
      if (resolved.error) return resolved.response;
      finalDeskId = resolved.deskId;
    }

    const filters = { limit, offset };
    if (area_id) filters.area_id = area_id;
    if (catalog_id) filters.catalog_id = catalog_id;
    if (search) filters.name = search;

    const response = await api.searchCatalogItems(finalDeskId, filters);

    if (response.error) {
      throw new Error(`Erro ao buscar itens de catalogo: ${response.error}`);
    }

    if (!response.data || response.data.length === 0) {
      const beyondEnd = beyondLastPageMessage(finalDeskId, response.total, offset, limit, { search, area_id, catalog_id });
      if (beyondEnd) return textResult(beyondEnd);
      throw new Error(await emptyResultMessage(api, finalDeskId, { search, area_id, catalog_id, total: response.total }));
    }

    const page = { total: response.total, offset, limit };

    // search present: always return listing with hierarchy (never collapse to single detail)
    if (search) {
      const filterInfo = [`termo: "${search}"`];
      if (area_id) filterInfo.push(`Area ID: ${area_id}`);
      if (catalog_id) filterInfo.push(`Catálogo ID: ${catalog_id}`);
      return textResult(renderListing(response.data, { accented: true, filters: filterInfo, ...page }, ctx));
    }

    if (catalog_item_name) {
      return findByName(response.data, catalog_item_name);
    }

    const filterInfo = [];
    if (area_id) filterInfo.push(`Area ID: ${area_id}`);
    if (catalog_id) filterInfo.push(`Catalogo ID: ${catalog_id}`);
    return textResult(renderListing(response.data, { accented: false, filters: filterInfo, ...page }, ctx));
  } catch (error) {
    return errorTextResponse(error.message);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar item de catálogo', execute) };
