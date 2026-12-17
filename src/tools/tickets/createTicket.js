/**
 * Slice: create_ticket — cria um novo ticket.
 *
 * Endpoint: POST /tickets (via api.createTicket).
 * Resolve client_name -> client_id (via resolveClientName helper),
 * desk_name -> desk_id (api.searchDesks),
 * responsible_name -> responsible_id (api.searchUsers type=attendant),
 * requestor_name -> requestor_id (api.searchRequestors, se sem requestor_id/email),
 * catalog_item_name -> services_catalogs_item_id (api.searchCatalogItems).
 * Falls back para TIFLUX_DEFAULT_{CLIENT,DESK,PRIORITY,CATALOG_ITEM}_ID do env
 * quando IDs nao informados — so existe no modo SDK (processo com env proprio);
 * no Server (Lambda multi-tenant) nao ha default. Por isso o fallback e silencioso
 * e NAO aparece no schema (documentado so no README): para o agente, cliente e
 * mesa sao obrigatorios.
 *
 * Auto-resolve de solicitante: quando requestor_name e passado sem requestor_id e sem
 * requestor_email, tenta resolver para requestor_id via GET /requestors (search_requestor).
 * Se encontrar 1 match, envia requestor_id e suprime requestor_name (evita solicitante fantasma).
 * Se 0 matches, mantém comportamento anterior (envia requestor_name cru).
 * Se N matches, retorna lista para desambiguacao.
 *
 * Conversao de pre-ticket (pre_ticket_id): a API herda do pre-ticket o que a request
 * nao trouxer (titulo, descricao, cliente, solicitante, seguidores, equipamento,
 * anexos) e arquiva o pre-ticket. Por isso, com pre_ticket_id, title/description/
 * cliente deixam de ser obrigatorios aqui (so a mesa segue) e o default de cliente
 * do env NAO e aplicado: trocaria o cliente e descartaria solicitante e equipamento.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, apiFailureResponse } = require('../_shared/errors');
const { ValidationError, parseIntStrict } = require('../_shared/validators');
const { resolveDeskName } = require('../_shared/deskResolver');
const { resolveClientName } = require('../_shared/clientResolver');
const { resolveRequestorName, resolveRequestorEmail } = require('../_shared/requestorResolver');
const { resolveResponsibleName } = require('../_shared/userResolver');
const { markdownToHtml } = require('../_shared/markdownToHtml');
const { validateBase64Files, filesBase64SchemaProperty, MAX_BASE64_BYTES_25MB } = require('../_shared/fileValidation');
const { dateTime } = require('../_shared/format');

const MAX_FILES = 10;

const schema = {
  name: 'create_ticket',
  description: `Criar um novo ticket no TiFlux. Mesa primeiro: nome sem qualificar = desk_name; client_name so se o usuario disser "cliente"/"empresa"; pessoa que abre o ticket = requestor_name/requestor_email.

**Obrigatorios:** title, description, cliente (client_id ou client_name) e mesa (desk_id ou desk_name). Na conversao de pre-ticket, so title e description saem (vem do pre-ticket); client_id e mesa continuam obrigatorios. Antes de criar em lote, resolva cliente e mesa uma vez (search_client/list_desks) e repita os IDs.

**Campos que a mesa pode exigir:** prioridade OU item de catalogo, e dados do solicitante (nome, e-mail, telefone, ramal), grupo de recurso/equipamento ou anexo. Se a API recusar por campo obrigatorio, o erro lista TODOS os campos que faltam: peca tudo ao usuario de uma vez e chame de novo com todos eles. Exemplos de parametros: requestor_ramal (ex: "2041"), equipment_group_id ou equipment_id (ex: 15), priority_id, services_catalogs_item_id, requestor_telephone, files_base64.

**Solicitante:** o vinculo canonico e o requestor_id. O MCP resolve requestor_email e requestor_name para requestor_id quando o cadastro existe — prioridade: requestor_id > requestor_email > requestor_name; mais de um match → lista para desambiguacao.

**Campos obrigatorios do solicitante** (ex: telephone, ramal) vem da configuracao da mesa, nao do cadastro de solicitante.

**Converter pre-ticket (sempre 2 passos, nesta ordem):** 1) chame list_pre_tickets e, na linha do pre-ticket (coluna ID), pegue o client_id da coluna Cliente "Nome (#id)"; se a coluna estiver "—", pergunte o cliente ao usuario e use search_client. 2) chame create_ticket com pre_ticket_id + esse client_id + a mesa. Nunca chame create_ticket com pre_ticket_id sem client_id. Nao reenvie titulo nem descricao: vem do pre-ticket. O que voce enviar substitui o do pre-ticket.`,
  inputSchema: {
    type: 'object',
    properties: {
      pre_ticket_id: { type: 'number', description: 'ID do pré-ticket a converter em ticket (coluna ID de list_pre_tickets). Mande sempre junto o client_id do pré-ticket (coluna Cliente de list_pre_tickets). O que você não enviar vem do pré-ticket: título, descrição, seguidores, anexos e o bloco do solicitante (nome, e-mail, telefone, ramal, ID) — mandar qualquer campo de solicitante substitui o bloco inteiro. client_id diferente do pré-ticket troca o cliente e descarta o requestor_id e o equipamento herdados (nome, e-mail, telefone e ramal do solicitante continuam). O ticket fica com a data de criação do pré-ticket (o SLA conta dela). Depois de criar, o pré-ticket fica arquivado e as respostas dele chegam ao ticket em instantes. Exige a permissão "Gerenciar pré-tickets".' },
      title: { type: 'string', description: 'Título do ticket. Obrigatório, salvo com pre_ticket_id (aí vem do pré-ticket; não reenvie).' },
      description: { type: 'string', description: 'Descrição do ticket. Obrigatória, salvo com pre_ticket_id (aí vem do pré-ticket; não reenvie). Aceita Markdown (negrito, listas, cabeçalhos, código) — o MCP converte automaticamente para HTML antes de enviar à API.' },
      client_id: { type: 'number', description: 'ID do cliente/empresa. Obrigatório: informe client_id ou client_name. Para achar o ID, use search_client. Com pre_ticket_id também é obrigatório: chame list_pre_tickets antes e mande o client_id da coluna Cliente da linha do pré-ticket.' },
      client_name: { type: 'string', description: 'Nome do cliente (empresa contratante) para busca automática. Obrigatório: informe client_id ou client_name. Use apenas quando o usuário disser "cliente"/"empresa"; para pessoa, requestor_name.' },
      desk_id: { type: 'number', description: 'ID da mesa. Obrigatório: informe desk_id ou desk_name. Use list_desks.' },
      desk_name: { type: 'string', description: 'Nome da mesa/equipe para busca automática. Obrigatório: informe desk_id ou desk_name. Aceita nomes parciais (ex: "cansados" resolve para "Dev - Cansados"). Prefira este campo quando o usuário der um nome sem qualificar a entidade.' },
      priority_id: { type: 'number', description: 'ID da prioridade. A mesa pode exigir prioridade OU item de catálogo; prioridades da mesa em list_desk_priorities.' },
      services_catalogs_item_id: { type: 'number', description: 'ID do item de catálogo. A mesa pode exigir prioridade OU item de catálogo; itens da mesa em search_catalog_item.' },
      catalog_item_name: { type: 'string', description: 'Nome do item de catálogo para busca automática (alternativa ao services_catalogs_item_id, requer desk_id ou desk_name)' },
      status_id: { type: 'number', description: 'ID do status (opcional)' },
      requestor_id: { type: 'number', description: 'ID do solicitante (pessoa fisica que abre o ticket); deve pertencer ao cliente selecionado. Prefira quando ja tiver o ID: e usado direto, sem resolucao.' },
      requestor_name: { type: 'string', description: 'Nome do solicitante (pessoa fisica). Resolvido para requestor_id se ja existir no cliente (evita solicitante fantasma); se nao encontrar, vai o nome cru (a API resolve/cria).' },
      requestor_email: { type: 'string', description: 'Email do solicitante. 1 cadastro no cliente → usa o requestor_id; nenhum → mantem o email cru; varios → pede desambiguacao.' },
      requestor_telephone: { type: 'string', description: 'Telefone do solicitante (opcional; a mesa pode exigir)' },
      requestor_ramal: { type: 'string', description: 'Ramal do solicitante (ex: "2041"). Opcional; a mesa pode exigir: se a API recusar pedindo o ramal, pergunte ao usuário e chame de novo com ele.' },
      equipment_group_id: { type: 'number', description: 'ID do grupo de recurso (grupo de equipamentos) do ticket (ex: 15). A mesa pode exigir recurso: grupo de recurso OU equipamento satisfaz a exigência. Grupos em list_equipment_groups.' },
      equipment_id: { type: 'number', description: 'ID do equipamento (recurso) vinculado ao ticket (ex: 321). A mesa pode exigir recurso: equipamento OU grupo de recurso satisfaz a exigência. Equipamentos em list_equipments.' },
      responsible_id: { type: 'number', description: 'ID do responsável (opcional)' },
      responsible_name: { type: 'string', description: 'Nome do responsável para busca automática (alternativa ao responsible_id)' },
      followers: { type: 'string', description: 'Emails dos seguidores separados por vírgula (opcional)' },
      parent_ticket_number: { type: 'number', description: 'Número do ticket pai. O ticket criado será vinculado como filho deste ticket.' },
      files_base64: filesBase64SchemaProperty(
        'Lista de arquivos em formato base64 para anexar ao ticket (máximo 10 arquivos de 25MB cada). Arquivos .svg não são aceitos pelo TiFlux (recusados antes do envio).'
      )
    },
    required: []
  }
};

async function execute(args, { api }) {
  const {
    title,
    description,
    client_id,
    client_name,
    desk_id,
    desk_name,
    priority_id,
    services_catalogs_item_id,
    catalog_item_name,
    status_id,
    requestor_id,
    requestor_name,
    requestor_email,
    requestor_telephone,
    requestor_ramal,
    equipment_id,
    equipment_group_id,
    responsible_id,
    responsible_name,
    followers,
    parent_ticket_number,
    pre_ticket_id,
    files_base64 = []
  } = args;

  let parsedPreTicketId;
  if (pre_ticket_id != null && pre_ticket_id !== '') {
    const preTicketHint = 'Use o ID da coluna ID de list_pre_tickets (inteiro positivo, ex: 812).';
    try {
      parsedPreTicketId = parseIntStrict(pre_ticket_id, 'pre_ticket_id', { hint: preTicketHint });
    } catch (error) {
      return toolErrorResponse('Erro ao criar ticket', error);
    }
    if (parsedPreTicketId <= 0) {
      return toolErrorResponse('Erro ao criar ticket', new ValidationError('pre_ticket_id deve ser um número inteiro positivo', { hint: preTicketHint }));
    }
  }
  const converting = parsedPreTicketId !== undefined;

  if (!converting && (!title || !description)) {
    return toolErrorResponse('Erro ao criar ticket', new ValidationError('title e description são obrigatórios', {
      hint: 'Informe title (resumo curto) e description (texto do ticket, aceita Markdown).'
    }));
  }

  // Recurso: inteiro positivo ou nada. Valor invalido nao pode sumir em silencio (o ticket sairia sem o recurso pedido).
  for (const [field, value] of [['equipment_id', equipment_id], ['equipment_group_id', equipment_group_id]]) {
    if (value == null || value === '') continue;
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) {
      return toolErrorResponse('Erro ao criar ticket', new ValidationError(`${field} inválido: deve ser um número inteiro positivo (recebido: ${String(value).slice(0, 40)}).`, {
        hint: field === 'equipment_id' ? 'Pegue o ID em list_equipments.' : 'Pegue o ID em list_equipment_groups.'
      }));
    }
  }

  const parsedParentTicketNumber = parent_ticket_number == null ? undefined : Number.parseInt(parent_ticket_number, 10);
  if (parsedParentTicketNumber !== undefined && (Number.isNaN(parsedParentTicketNumber) || parsedParentTicketNumber <= 0)) {
    return errorResponse('**❌ parent_ticket_number inválido:** deve ser um número inteiro positivo.');
  }

  // Validacao de arquivos base64
  if (files_base64.length > MAX_FILES) {
    return errorResponse(
      `**⚠️ Muitos arquivos**\n\n` +
      `**Arquivos fornecidos:** ${files_base64.length}\n` +
      `**Limite:** 10 arquivos por ticket\n\n` +
      `*Remova alguns arquivos e tente novamente.*`
    );
  }

  if (files_base64.length > 0) {
    const validationError = validateBase64Files(files_base64, MAX_BASE64_BYTES_25MB, '25MB');
    if (validationError) return validationError;
  }

  try {
    // Cliente e mesa sao obrigatorios (POST /tickets). Presenca validada antes de
    // qualquer resolucao por nome, para o agente receber a correcao sem gastar chamadas.
    // O default por env so existe no modo SDK (ver cabecalho).
    // Na conversao, o cliente vem do pre-ticket (a API herda).
    if (!converting && !client_id && !client_name && !process.env.TIFLUX_DEFAULT_CLIENT_ID) {
      throw new ValidationError('Falta o cliente (empresa) do ticket.', {
        hint: 'Informe client_id ou client_name. Para descobrir o ID, chame search_client com parte do nome.'
      });
    }
    if (!desk_id && !desk_name && !process.env.TIFLUX_DEFAULT_DESK_ID) {
      throw new ValidationError('Falta a mesa do ticket.', {
        hint: 'Informe desk_id ou desk_name. Para descobrir o ID, chame list_desks.'
      });
    }

    // Converter Markdown → HTML antes de enviar à API v2 (idempotente para HTML já presente)
    const descriptionHtml = description ? markdownToHtml(description) : undefined;

    let finalClientId = client_id;

    // Se client_name foi fornecido, buscar o ID do cliente via helper compartilhado
    if (client_name && !client_id) {
      const resolved = await resolveClientName(api, client_name);
      if (resolved.error) return resolved.response;
      finalClientId = resolved.clientId;
    }

    let finalDeskId = desk_id;

    // Se desk_name foi fornecido, buscar o ID da mesa
    if (desk_name && !desk_id) {
      const resolved = await resolveDeskName(api, desk_name);
      if (resolved.error) return resolved.response;
      finalDeskId = resolved.deskId;
    }

    let finalResponsibleId = responsible_id;

    // Se responsible_name foi fornecido, buscar o ID do usuario via resolver compartilhado.
    // Repassa deskId/clientId para desambiguacao server-side via GET /technical-users.
    if (responsible_name && !responsible_id) {
      const resolved = await resolveResponsibleName(api, responsible_name, {
        deskId: finalDeskId ? parseInt(finalDeskId) : undefined,
        clientId: finalClientId ? parseInt(finalClientId) : undefined
      });
      if (resolved.error) return resolved.response;
      finalResponsibleId = resolved.userId;
    }

    // Resolucao priorizada do solicitante: requestor_id > requestor_email > requestor_name.
    // requestor_id e o vinculo canonico — quando resolvido (por email ou nome), suprimimos
    // os campos individuais (name/email/telephone) para evitar campos orfaos e duplicata fantasma.
    let finalRequestorId = requestor_id;
    let finalRequestorName = requestor_name;
    let finalRequestorEmail = requestor_email;
    let finalRequestorTelephone = requestor_telephone;

    // client_id (explicito, resolvido por nome, ou default de env) habilita o fallback
    // escopado GET /clients/{id}/requestors quando o /requestors global da 403.
    // Na conversao o default de env nao entra (o cliente e o do pre-ticket).
    const requestorClientId = finalClientId || (converting ? undefined : process.env.TIFLUX_DEFAULT_CLIENT_ID);

    if (requestor_email && !requestor_id) {
      // Branch de e-mail (prioridade sobre nome): tenta resolver o email -> requestor_id.
      const resolved = await resolveRequestorEmail(api, requestor_email, requestorClientId);
      if (resolved.error) return resolved.response;

      if (resolved.requestorId !== null) {
        // 1 cadastro encontrado: usa o requestor_id e suprime email/name/telephone.
        finalRequestorId = resolved.requestorId;
        finalRequestorName = undefined;
        finalRequestorEmail = undefined;
        finalRequestorTelephone = undefined;
      }
      // 0 matches: mantem requestor_email cru (fallback — comportamento anterior).
    } else if (requestor_name && !requestor_id) {
      // Branch de nome (so quando nao ha id nem email).
      const resolved = await resolveRequestorName(api, requestor_name, requestorClientId);
      if (resolved.error) return resolved.response;

      if (resolved.requestorId !== null) {
        // Solicitante encontrado: usar ID e suprimir os campos individuais.
        finalRequestorId = resolved.requestorId;
        finalRequestorName = undefined;
        finalRequestorTelephone = undefined;
      }
      // Se requestorId === null (0 matches): manter requestor_name cru (comportamento anterior)
    }

    // Usar valores padrao das variaveis de ambiente se nao informados
    // Conversao: sem default de cliente — trocaria o cliente do pre-ticket e
    // descartaria solicitante e equipamento herdados.
    if (!converting) finalClientId = finalClientId || process.env.TIFLUX_DEFAULT_CLIENT_ID;
    finalDeskId = finalDeskId || process.env.TIFLUX_DEFAULT_DESK_ID;
    // H28: prioridade e item de catalogo sao escopados por mesa — os defaults do env
    // so valem quando a mesa final e a TIFLUX_DEFAULT_DESK_ID (senao a API recusaria
    // um id de outra mesa).
    const onDefaultDesk = Boolean(process.env.TIFLUX_DEFAULT_DESK_ID) &&
      String(finalDeskId) === String(process.env.TIFLUX_DEFAULT_DESK_ID);
    const finalPriorityId = priority_id || (onDefaultDesk ? process.env.TIFLUX_DEFAULT_PRIORITY_ID : undefined);
    let finalCatalogItemId = services_catalogs_item_id || (onDefaultDesk ? process.env.TIFLUX_DEFAULT_CATALOG_ITEM_ID : undefined);

    // Se catalog_item_name foi fornecido, buscar o ID do item de catalogo
    if (catalog_item_name && !services_catalogs_item_id && finalDeskId) {
      const catalogSearchResponse = await api.searchCatalogItems(finalDeskId, { limit: 200 });

      if (catalogSearchResponse.error) {
        return errorResponse(
          `**Erro ao buscar item de catalogo "${catalog_item_name}"**\n\n` +
          `**Erro:** ${catalogSearchResponse.error}\n\n` +
          `*Verifique se o nome do item esta correto ou use services_catalogs_item_id diretamente.*`
        );
      }

      const catalogItems = catalogSearchResponse.data || [];
      if (catalogItems.length === 0) {
        return errorResponse(
          `**Nenhum item de catalogo encontrado na mesa ${finalDeskId}**\n\n` +
          `**Como resolver:** a mesa não tem itens de catálogo selecionáveis; veja os catálogos vinculados com list_desk_services_catalogs.`
        );
      }

      // Filtrar por nome (busca parcial case-insensitive)
      const searchTerm = catalog_item_name.toLowerCase();
      const matchingItems = catalogItems.filter(item =>
        item.name.toLowerCase().includes(searchTerm)
      );

      if (matchingItems.length === 0) {
        return errorResponse(
          `**Item de catalogo "${catalog_item_name}" nao encontrado**\n\n` +
          `**Como resolver:** chame search_catalog_item com desk_id ${finalDeskId} para ver os itens da mesa e informe services_catalogs_item_id, ou ajuste o catalog_item_name.`
        );
      }

      if (matchingItems.length > 1) {
        let itemsList = '**Itens de catalogo encontrados:**\n';
        matchingItems.forEach((item, index) => {
          itemsList += `${index + 1}. **ID:** ${item.id} | **Nome:** ${item.name} | **Area:** ${item.area.name} | **Catalogo:** ${item.catalog.name}\n`;
        });

        return errorResponse(
          `**Multiplos itens de catalogo encontrados para "${catalog_item_name}"**\n\n` +
          `${itemsList}\n` +
          `**Como resolver:** informe o services_catalogs_item_id de uma das opções acima, ou refine o catalog_item_name até sobrar um só item.`
        );
      }

      finalCatalogItemId = matchingItems[0].id;
    }

    // Criar ticket via API
    const response = await api.createTicket({
      title,
      description: descriptionHtml,
      client_id: finalClientId ? parseInt(finalClientId) : undefined,
      desk_id: parseInt(finalDeskId),
      priority_id: finalPriorityId ? parseInt(finalPriorityId) : undefined,
      services_catalogs_item_id: finalCatalogItemId ? parseInt(finalCatalogItemId) : undefined,
      status_id: status_id ? parseInt(status_id) : undefined,
      requestor_id: finalRequestorId ? parseInt(finalRequestorId) : undefined,
      requestor_name: finalRequestorName,
      requestor_email: finalRequestorEmail,
      requestor_telephone: finalRequestorTelephone,
      requestor_ramal,
      equipment_id: equipment_id == null || equipment_id === '' ? undefined : Number(equipment_id),
      equipment_group_id: equipment_group_id == null || equipment_group_id === '' ? undefined : Number(equipment_group_id),
      responsible_id: finalResponsibleId ? parseInt(finalResponsibleId) : undefined,
      followers,
      parent_ticket_number: parsedParentTicketNumber,
      pre_ticket_id: parsedPreTicketId,
      files: files_base64.length > 0 ? files_base64 : undefined
    });

    if (response.error) {
      return apiFailureResponse(
        '**❌ Erro ao criar ticket**', response, '*Verifique os parâmetros e configurações.*', { hints: true }
      );
    }

    const ticket = response.data.ticket;

    const parentLine = parsedParentTicketNumber
      ? `**Ticket Pai:** #${parsedParentTicketNumber}\n`
      : '';

    const preTicketLine = converting
      ? `**Convertido do pré-ticket:** #${parsedPreTicketId} (arquivado; anexos copiados; respostas migram em instantes; data de criação e SLA contam do pré-ticket)\n`
      : '';

    const filesLine = files_base64.length > 0
      ? `**Arquivos anexados:** ${files_base64.length} arquivo(s)\n`
      : '';

    return textResponse(
      `**✅ Ticket #${ticket.ticket_number} criado com sucesso!**\n\n` +
      `**Número:** #${ticket.ticket_number}\n` +
      `**Título:** ${ticket.title}\n` +
      `**Cliente:** ${ticket.client?.name || 'N/A'}\n` +
      `**Mesa:** ${ticket.desk.display_name}\n` +
      `**Status:** ${ticket.status.name}\n` +
      `**Prioridade:** ${ticket.priority?.name || 'N/A'}\n` +
      `**Criado em:** ${dateTime(ticket.created_at)}\n` +
      preTicketLine +
      parentLine +
      filesLine +
      `\n**URL Externa:** ${ticket.url_external_path}\n` +
      `**URL Interna:** ${ticket.url_internal_path}\n\n` +
      `*✅ Ticket criado via API TiFlux*`
    );
  } catch (error) {
    return toolErrorResponse('Erro ao criar ticket', error);
  }
}

module.exports = { name: schema.name, schema, execute };
