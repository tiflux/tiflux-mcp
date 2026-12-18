/**
 * TiFlux API Client
 *
 * Fachada HTTP para a API v2 publica do TiFlux.
 * Consome a infraestrutura compartilhada HttpClient + RetryPolicy + Logger
 * (mesma base dos domain repositories Clean Arch).
 *
 * Contrato externo preservado: retorna `{ data, status }` em sucesso e
 * `{ error, status }` em falha — handlers MCP nao precisam mudar.
 */

const crypto = require('node:crypto');
const HttpClient = require('../infrastructure/http/HttpClient');
const { APIError, TimeoutError, NetworkError, AbortedError } = require('../utils/errors');
const ClientFingerprint = require('../telemetry/ClientFingerprint');
const { MAX_BASE64_BYTES_25MB } = require('../tools/_shared/fileValidation');

const DEFAULT_TIMEOUT_MS = 15000;
/**
 * Orcamento total das retentativas de toda chamada (Server e SDK): nova tentativa so comeca se
 * (decorrido + backoff + timeout da tentativa) couber em 28s. Mantem as chamadas comuns abaixo
 * dos 30s de antes do Timeout: 65 da Lambda — sem isso, num incidente de API lenta um GET ficaria
 * ate ~60s retentando timeouts de 15s, dobrando a concorrencia (pico real 17 de 30 reservadas em
 * 2026-12-07) e levando a throttling. Falhas rapidas (429/5xx/rede) seguem retentando; uma tentativa
 * isolada nunca e encurtada (upload/escrita sem retry inalterados). Relatorios usam
 * HEAVY_REPORT_REQUEST (sem retry), entao so eles (e GET /chats/archived) usam a folga ate 65s.
 */
const COMMON_RETRY_BUDGET_MS = 28000;
const WRITE_UNCERTAIN_WARNING = 'A operação pode ter sido aplicada; confira o estado antes de repetir.';

/** Opcao de request sem retry (escritas nao idempotentes / exclusoes). */
const NO_RETRY = Object.freeze({ maxRetries: 0 });
/**
 * Opcao de request dos relatorios (GET /reports/*): uma tentativa so, ate 50s. Timeout num relatorio e
 * custo do calculo para aquele recorte, nao falha transitoria — repetir so multiplica a carga no
 * api_rails e consome o prazo da Lambda (Timeout: 65). 50s deixa ~10s de margem para o cliente MCP que
 * espera 60s por tool (resolver de nome, cold start e formatacao cabem antes dele desistir) e fica abaixo
 * do provavel idle timeout de 60s do ALB na frente da API. `hardTimeout`: os 50s sao prazo total, nao so
 * ociosidade do socket (uma resposta que chega aos poucos nao estica a requisicao alem do teto).
 */
const HEAVY_REPORT_REQUEST = Object.freeze({ timeout: 50000, hardTimeout: true, maxRetries: 0 });

/**
 * Anexa uma lista CSV de ids a `params`, com dedup + cap de 15 itens (contrato da
 * Swagger de GET /tickets: "maximo 15 itens, sem duplicados" — erro 42201). So
 * salvaguarda de transporte: o dedup/corte com aviso ao usuario acontece no slice
 * (list_tickets / get_tickets_comparison). Nunca enviar >15 nem repetidos.
 */
function appendCsvIds(params, key, value) {
  if (!value) return;
  const ids = [...new Set(String(value).split(',').map(id => id.trim()).filter(id => id))].slice(0, 15);
  if (ids.length > 0) params.append(key, ids.join(','));
}

/**
 * Deriva is_closed a partir de filter_by, para compat com versoes da API sem
 * suporte a filter_by (ver comentario em buildListTicketsParams).
 */
function resolveIsClosed(filters) {
  if (filters.is_closed !== undefined) return filters.is_closed;
  if (filters.filter_by === 'closed' || filters.filter_by === 'canceled') return true;
  return false;
}

/**
 * Monta o URLSearchParams de GET /tickets a partir dos filtros do slice.
 * Extraido de listTickets() para reduzir complexidade cognitiva; gera a
 * mesma query string, byte-a-byte, que a versao inline anterior.
 */
function buildListTicketsParams(filters) {
  const params = new URLSearchParams();

  const offset = filters.offset || 1;
  const limit = Math.min(filters.limit || 20, 200);
  params.append('offset', offset);
  params.append('limit', limit);

  // filter_by (open/closed/canceled/all) tem precedencia sobre is_closed na API.
  // Enviamos SEMPRE os dois para retrocompatibilidade com versoes antigas sem
  // suporte a filter_by — nessas versoes is_closed e o unico mecanismo.
  if (filters.filter_by) {
    params.append('filter_by', filters.filter_by);
  }
  params.append('is_closed', resolveIsClosed(filters));

  appendCsvIds(params, 'desk_ids', filters.desk_ids);
  appendCsvIds(params, 'client_ids', filters.client_ids);
  appendCsvIds(params, 'stage_ids', filters.stage_ids);
  appendCsvIds(params, 'responsible_ids', filters.responsible_ids);
  appendCsvIds(params, 'requestor_ids', filters.requestor_ids);

  if (filters.requestor_email) params.append('requestor_email', filters.requestor_email);
  if (filters.date_type) params.append('date_type', filters.date_type);
  if (filters.group_by) params.append('group_by', filters.group_by);
  if (filters.sla_expiring_before) params.append('sla_expiring_before', filters.sla_expiring_before);
  if (filters.start_datetime) params.append('start_datetime', filters.start_datetime);
  if (filters.end_datetime) params.append('end_datetime', filters.end_datetime);
  if (filters.update_start_datetime) params.append('update_start_datetime', filters.update_start_datetime);
  if (filters.update_end_datetime) params.append('update_end_datetime', filters.update_end_datetime);
  if (filters.search) params.append('search', filters.search);

  // services_catalogs_item_ids e priority_ids: a Swagger de GET /tickets documenta
  // "maximo 15 itens, sem duplicados" (erro 42201 "cannot have more than 15 items").
  // Aqui fica a rede de seguranca do contrato (dedup + cap 15); o aviso honesto ao
  // usuario sobre o corte e emitido em listTickets. Nunca enviar >15 para nao tomar 422.
  appendCsvIds(params, 'services_catalogs_item_ids', filters.services_catalogs_item_ids);
  appendCsvIds(params, 'priority_ids', filters.priority_ids);

  // created_by_way_of: numero inteiro convertido pelo slice (0..12).
  if (filters.created_by_way_of !== undefined && filters.created_by_way_of !== null) {
    params.append('created_by_way_of', filters.created_by_way_of);
  }

  return params;
}

/**
 * Anexa os filtros de data dos endpoints de listagem de chats ao `params`.
 * Repasse 1:1 para a API v2 (sem transformacao). `created_at_*` vale para os 4
 * endpoints; `finished_at_*` so para `/chats/archived` (`includeFinished`).
 * @param {URLSearchParams} params
 * @param {object} filters
 * @param {{ includeFinished?: boolean }} [opts]
 */
function appendChatDateFilters(params, filters, { includeFinished = false } = {}) {
  if (filters.created_at_start != null) params.append('created_at_start', filters.created_at_start);
  if (filters.created_at_end != null) params.append('created_at_end', filters.created_at_end);
  if (includeFinished) {
    if (filters.finished_at_start != null) params.append('finished_at_start', filters.finished_at_start);
    if (filters.finished_at_end != null) params.append('finished_at_end', filters.finished_at_end);
  }
}

class TiFluxAPI {
  /**
   * @param {string|null} apiKey - API key (ou via TIFLUX_API_KEY env)
   * @param {object} [options]
   * @param {HttpClient} [options.httpClient] - cliente HTTP injetado (DI)
   * @param {object} [options.logger] - logger estruturado (usa stub silencioso por default)
   */
  constructor(apiKey = null, options = {}) {
    this.baseUrl = process.env.TIFLUX_API_BASE_URL || 'https://api.tiflux.com/api/v2';
    this.apiKey = apiKey || process.env.TIFLUX_API_KEY;
    this.logger = options.logger || this._createSilentLogger();
    this.httpClient = options.httpClient || this._createDefaultHttpClient();
  }

  _createSilentLogger() {
    const noop = () => {};
    const timer = () => noop;
    return {
      error: noop, warn: noop, info: noop, debug: noop,
      startTimer: timer
    };
  }

  _createDefaultHttpClient() {
    return new HttpClient({
      timeout: DEFAULT_TIMEOUT_MS,
      maxRetries: 3,
      retryDelay: 1000,
      retryMultiplier: 2,
      logger: this.logger
    });
  }

  /**
   * Constroi retryCondition baseado no metodo HTTP.
   *
   * Regra: GETs sao idempotentes → retentam em 429, 5xx (ate 2 tentativas),
   * timeout e erro de rede. Escritas (POST/PUT/DELETE/PATCH) retentam **so em
   * 429** — a API rejeitou e nada executou. Timeout/erro de rede em escrita NAO
   * retentam: a 1a tentativa pode ter sido aplicada (ex.: cancelar de novo dava
   * 422 "ja cancelado" e o MCP reportava falha num ticket cancelado).
   */
  _retryConditionForMethod(method) {
    const isRead = method === 'GET';
    return (error, attempt) => {
      if (error && error.statusCode === 429) return true;
      if (!isRead) return false;
      if (error instanceof TimeoutError || error instanceof NetworkError) return true;
      return Boolean(error && error.statusCode >= 500 && attempt < 2);
    };
  }

  /**
   * Converte excecoes do HttpClient para o shape `{ error, status }` que
   * os handlers MCP consomem. Preserva semantica do codigo antigo.
   */
  _convertErrorToResponse(error, endpoint, method, timeoutMs = DEFAULT_TIMEOUT_MS) {
    // Cancelada pelo chamador (AbortSignal): desfecho esperado, nao falha da API.
    if (error instanceof AbortedError) {
      this.logger.debug('TiFlux API request aborted', { endpoint, method });
      return { error: 'Requisição cancelada', status: 'ABORTED' };
    }

    if (error instanceof TimeoutError) {
      this.logger.error('TiFlux API request timeout', {
        endpoint, method, timeoutMs, error: error.message
      });
      const message = `Timeout na requisição (${Math.round(timeoutMs / 1000)}s)`;
      return { error: this._withWriteWarning(message, method), status: 'TIMEOUT' };
    }

    if (error instanceof NetworkError) {
      this.logger.error('TiFlux API network error', {
        endpoint, method, error: error.message, code: error.code
      });
      return { error: this._withWriteWarning(`Erro de conexão: ${error.message}`, method), status: 'CONNECTION_ERROR' };
    }

    if (error instanceof APIError) {
      const status = error.statusCode;
      const rawBody = this._extractErrorBody(error);

      this.logger.error('TiFlux API HTTP error', {
        endpoint, method, statusCode: status, body: rawBody?.slice?.(0, 500)
      });

      if (status === 401) return { error: 'Token de API inválido ou expirado', status };
      if (status === 404) return { error: 'Recurso não encontrado', status, ...this._extractErrorFields(rawBody) };
      if (status === 415) return { error: 'Tipo de mídia não suportado (verifique arquivos anexados)', status };
      if (status === 422) return { error: `Erro de validação: ${rawBody}`, status };
      return { error: `Erro HTTP ${status}: ${rawBody}`, status };
    }

    this.logger.error('TiFlux API unexpected error', {
      endpoint, method, error: error?.message, stack: error?.stack
    });
    return { error: `Erro interno: ${error?.message || 'desconhecido'}`, status: 'INTERNAL_ERROR' };
  }

  /**
   * Timeout/erro de rede em escrita: mantem o inicio da mensagem (o Assistente IA
   * casa `Timeout na requisição|Erro de conexão` na linha `Mensagem:`) e avisa
   * que a operacao pode ter sido aplicada — escrita nao retenta nesses casos.
   */
  _withWriteWarning(message, method) {
    if (!method || method === 'GET') return message;
    return `${message}. ${WRITE_UNCERTAIN_WARNING}`;
  }

  /**
   * `errorCode`/`detail` do corpo JSON de erro da API v2 (ex.: 404
   * `{ error_code: 40402, detail: { desk_id: ['Not Found!'] } }`), como campos de
   * topo da resposta de erro (H22). So entram as chaves presentes; corpo vazio ou
   * nao-JSON → `{}` (a resposta fica identica a de antes).
   */
  _extractErrorFields(rawBody) {
    if (!rawBody || typeof rawBody !== 'string') return {};
    let parsed;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const fields = {};
    if (parsed.error_code !== undefined && parsed.error_code !== null) fields.errorCode = parsed.error_code;
    if (parsed.detail && typeof parsed.detail === 'object') fields.detail = parsed.detail;
    return fields;
  }

  _extractErrorBody(apiError) {
    const response = apiError.response || {};
    if (response.rawData != null) return String(response.rawData);
    if (response.data != null) {
      return typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
    }
    return '';
  }

  /**
   * Monta headers padrao + envia via HttpClient. Usado por makeRequest (JSON) e
   * makeRequestBinary (multipart) — o envio em si e identico entre os dois; a
   * unica diferenca e semantica do caller (body JSON vs buffer multipart).
   * `User-Agent` e o ponto canonico de telemetria — definido por ULTIMO de
   * proposito para que nenhum caller sobrescreva o valor do ClientFingerprint.
   */
  async _sendHttpRequest(endpoint, method, data, headers, requestOptions = {}) {
    if (!this.apiKey) {
      return { error: 'TIFLUX_API_KEY não configurada', status: 'CONFIG_ERROR' };
    }

    const url = `${this.baseUrl}${endpoint}`;
    const requestHeaders = {
      'accept': 'application/json',
      'authorization': `Bearer ${this.apiKey}`,
      ...headers,
      'User-Agent': ClientFingerprint.userAgent()
    };

    try {
      const response = await this.httpClient.request({
        method,
        url,
        headers: requestHeaders,
        data,
        timeout: DEFAULT_TIMEOUT_MS,
        retryBudgetMs: COMMON_RETRY_BUDGET_MS,
        retryCondition: this._retryConditionForMethod(method),
        ...requestOptions
      });

      return { data: response.data, status: response.statusCode, headers: response.headers };
    } catch (error) {
      return this._convertErrorToResponse(error, endpoint, method, requestOptions.timeout ?? DEFAULT_TIMEOUT_MS);
    }
  }

  /**
   * Requisicao HTTP base para endpoints JSON da API v2.
   */
  async makeRequest(endpoint, method = 'GET', data = null, headers = {}, requestOptions = {}) {
    return this._sendHttpRequest(endpoint, method, data, headers, requestOptions);
  }

  /**
   * Busca um ticket específico pelo ID
   */
  async fetchTicket(ticketId, options = {}) {
    const queryParams = [];

    if (options.show_entities) queryParams.push('show_entities=true');
    if (options.include_filled_entity) queryParams.push('include_filled_entity=true');

    const queryString = queryParams.length > 0 ? `?${queryParams.join('&')}` : '';
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketId)}${queryString}`);
  }

  /**
   * Busca clientes por nome
   * @param {string} [clientName]
   * @param {object} [requestOptions] - repassado ao HttpClient (ex.: orcamento curto do
   *   resolver antes de um relatorio pesado: `{ timeout, maxRetries }`)
   */
  async searchClients(clientName = '', requestOptions = {}) {
    const nameParam = clientName ? `&name=${encodeURIComponent(clientName)}` : '';
    return await this.makeRequest(`/clients?active=true${nameParam}`, 'GET', null, {}, requestOptions);
  }

  /**
   * Cria um novo ticket via multipart/form-data.
   * Aceita arquivos em base64 (objeto { content, filename }) via ticketData.files (opcional).
   */
  async createTicket(ticketData) {
    try {
      const processed = this._processAttachments(ticketData.files, MAX_BASE64_BYTES_25MB, '25MB');
      if (processed.error) return processed;

      const { buffer, headers } = this._buildMultipart({
        fields: this._ticketFields(ticketData),
        files: processed.processedFiles
      });

      return await this.makeRequestBinary('/tickets', 'POST', buffer, headers);

    } catch (error) {
      return { error: `Erro interno ao criar ticket: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Campos texto do multipart de criacao de ticket.
   * `parent_ticket_number` e enviado como `ticket_reference_number` na API.
   */
  _ticketFields(ticketData) {
    const FIELD_NAMES = {
      title: 'title',
      description: 'description',
      client_id: 'client_id',
      desk_id: 'desk_id',
      priority_id: 'priority_id',
      services_catalogs_item_id: 'services_catalogs_item_id',
      status_id: 'status_id',
      requestor_id: 'requestor_id',
      requestor_name: 'requestor_name',
      requestor_email: 'requestor_email',
      requestor_telephone: 'requestor_telephone',
      requestor_ramal: 'requestor_ramal',
      equipment_id: 'equipment_id',
      equipment_group_id: 'equipment_group_id',
      responsible_id: 'responsible_id',
      followers: 'followers',
      parent_ticket_number: 'ticket_reference_number',
      pre_ticket_id: 'pre_ticket_id'
    };

    const fields = [];
    for (const [param, name] of Object.entries(FIELD_NAMES)) {
      if (ticketData[param]) fields.push({ name, value: String(ticketData[param]) });
    }
    return fields;
  }

  /**
   * Atualiza um ticket existente
   */
  async updateTicket(ticketId, ticketData) {
    const ticketObject = {};

    if (ticketData.title !== undefined) ticketObject.title = ticketData.title;
    if (ticketData.description !== undefined) ticketObject.description = ticketData.description;
    // client_id NAO e copiado: a API v2 rejeita o parametro no PUT (400) e derruba o update inteiro.
    if (ticketData.desk_id !== undefined) ticketObject.desk_id = ticketData.desk_id;
    if (ticketData.priority_id !== undefined) ticketObject.priority_id = ticketData.priority_id;
    if (ticketData.priority_change_reason !== undefined) ticketObject.priority_change_reason = ticketData.priority_change_reason;
    if (ticketData.status_id !== undefined) ticketObject.status_id = ticketData.status_id;
    if (ticketData.stage_id !== undefined) ticketObject.stage_id = ticketData.stage_id;
    if (ticketData.services_catalogs_item_id !== undefined) ticketObject.services_catalogs_item_id = ticketData.services_catalogs_item_id;
    if (ticketData.followers !== undefined) ticketObject.followers = ticketData.followers;
    if (ticketData.requestor_id !== undefined) ticketObject.requestor_id = ticketData.requestor_id;
    if (ticketData.stopped !== undefined) ticketObject.stopped = ticketData.stopped;
    if (ticketData.stop_answer !== undefined) ticketObject.stop_answer = ticketData.stop_answer;
    if (ticketData.ticket_reference_number !== undefined) ticketObject.ticket_reference_number = ticketData.ticket_reference_number;

    if (ticketData.responsible_id !== undefined) {
      ticketObject.responsible_id = ticketData.responsible_id;
    }

    const jsonData = JSON.stringify(ticketObject);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketId)}`, 'PUT', jsonData, headers);
  }

  /**
   * Atualiza campos personalizados (entities) de um ticket
   */
  async updateTicketEntities(ticketNumber, entitiesData) {
    const jsonData = JSON.stringify(entitiesData);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/entities`, 'PUT', jsonData, headers);
  }

  /**
   * Preenche ou limpa um campo de checklist de ticket.
   * PUT /tickets/{ticket_number}/checklists/{id}/items/{index}
   *
   * Só transporte — monta headers + makeRequest PUT (guardrail BE-003).
   * Montagem de value/options é responsabilidade do slice.
   *
   * @param {string|number} ticketNumber
   * @param {string|number} checklistId
   * @param {number} index
   * @param {object} body - { value } ou { options: [{id, checked}] }
   */
  async updateTicketChecklistItem(ticketNumber, checklistId, index, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(
      `/tickets/${encodeURIComponent(ticketNumber)}/checklists/${encodeURIComponent(checklistId)}/items/${encodeURIComponent(index)}`,
      'PUT',
      jsonData,
      headers
    );
  }

  /**
   * Cancela um ticket específico
   */
  async cancelTicket(ticketNumber) {
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/cancel`, 'PUT');
  }

  /**
   * Fecha um ticket específico
   */
  async closeTicket(ticketNumber) {
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/close`, 'PUT');
  }

  /**
   * Cria uma resposta (comunicacao com cliente) em um ticket especifico.
   * Aceita arquivos em base64 (objeto { content, filename }) via answerData.files (opcional).
   */
  async createTicketAnswer(ticketNumber, answerData) {
    try {
      if (!answerData.name) {
        return { error: 'Campo "name" é obrigatório', status: 'VALIDATION_ERROR' };
      }

      const processed = this._processAttachments(answerData.files, MAX_BASE64_BYTES_25MB, '25MB');
      if (processed.error) return processed;

      const { buffer, headers } = this._buildMultipart({
        fields: this._ticketAnswerFields(answerData),
        files: processed.processedFiles
      });

      return await this.makeRequestBinary(
        `/tickets/${encodeURIComponent(ticketNumber)}/answers`,
        'POST',
        buffer,
        headers
      );

    } catch (error) {
      return { error: `Erro interno: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  _ticketAnswerFields(answerData) {
    const fields = [{ name: 'name', value: answerData.name }];
    if (answerData.with_signature !== undefined) {
      fields.push({ name: 'with_signature', value: answerData.with_signature ? 'true' : 'false' });
    }
    return fields;
  }

  /**
   * Cria uma resposta EM NOME DO CLIENTE em um ticket.
   * POST /tickets/{ticket_number}/client-answers (multipart/form-data — unico content-type documentado)
   * Campos: name (texto HTML, obrigatorio), author_name (obrigatorio), files[] (ate 10, 25MB cada).
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} ticketNumber
   * @param {object} fields - { name, author_name }
   * @param {Array<{content: string, filename: string}>} [files] - anexos base64
   */
  async createClientAnswer(ticketNumber, { name, author_name }, files) {
    try {
      const processed = this._processAttachments(files, MAX_BASE64_BYTES_25MB, '25MB');
      if (processed.error) return processed;

      const { buffer, headers } = this._buildMultipart({
        fields: [{ name: 'name', value: name }, { name: 'author_name', value: author_name }],
        files: processed.processedFiles
      });

      return await this.makeRequestBinary(
        `/tickets/${encodeURIComponent(ticketNumber)}/client-answers`,
        'POST',
        buffer,
        headers
      );
    } catch (error) {
      return { error: `Erro interno: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Busca mesas por nome
   */
  async searchDesks(deskName = '') {
    const nameParam = deskName ? `&name=${encodeURIComponent(deskName)}` : '';
    // limit=200 (teto da API, validate/index_desk.rb): sem isso, a mesa de nome
    // exato pode ficar fora da 1a pagina (default 20) quando ha muitas mesas com
    // nome parecido — BL-030. So transporte (guardrail BE-003); o desempate por
    // match exato vive em deskResolver.js.
    return await this.makeRequest(`/desks?active=true&limit=200${nameParam}`);
  }

  /**
   * Busca TODAS as mesas ativas, paginando automaticamente ate a ultima pagina.
   *
   * Usa limit=200 (maximo da API) para minimizar o numero de chamadas.
   * Acumula os resultados de cada pagina e retorna o conjunto completo.
   * Propaga qualquer erro de API encontrado durante a paginacao.
   *
   * @returns {{ data: Array, status: 200 } | { error: string, status: number }}
   */
  async listAllActiveDesks() {
    const PAGE_SIZE = 200;
    const MAX_PAGES = 50; // guarda contra loop infinito se a API repetir paginas cheias (10k mesas)
    const accumulated = [];
    let page = 1; // offset = numero de pagina (1-based), conforme API /desks

    while (page <= MAX_PAGES) {
      const result = await this.listDesks({ active: true, limit: PAGE_SIZE, offset: page });
      if (result.error) return result; // propagate error from any page
      const items = result.data || [];
      accumulated.push(...items);
      if (items.length < PAGE_SIZE) break; // last page (partial or empty)
      page += 1;
    }

    if (page > MAX_PAGES) {
      this.logger.warn('TiFlux API listAllActiveDesks atingiu MAX_PAGES', {
        maxPages: MAX_PAGES, pageSize: PAGE_SIZE, accumulated: accumulated.length
      });
    }

    return { data: accumulated, status: 200 };
  }

  /**
   * Lista mesas disponiveis com filtros opcionais.
   *
   * @param {object} filters - { active (boolean, default true), name (string), limit (int, default 20, max 200), offset (int, default 1) }
   */
  async listDesks(filters = {}) {
    const params = new URLSearchParams();

    const active = filters.active !== undefined ? filters.active : true;
    const limit = Math.min(filters.limit || 20, 200);
    const offset = filters.offset || 1;

    params.append('active', active);
    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.name) {
      params.append('name', filters.name);
    }

    return await this.makeRequest(`/desks?${params.toString()}`);
  }

  /**
   * Lista departamentos da organizacao com filtro opcional por nome.
   *
   * Admin: todos os departamentos ativos.
   * Tecnico (nao-admin): apenas os vinculados ao seu grupo de atendentes.
   *
   * @param {object} filters
   * @param {string} [filters.name] - Busca parcial por nome (case-insensitive)
   * @param {number} [filters.limit] - Itens por pagina (1-200, padrao 20)
   * @param {number} [filters.offset] - Pagina a retornar (>=1, padrao 1)
   */
  async listDepartments(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(filters.limit || 20, 200);
    const offset = filters.offset || 1;

    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.name) {
      params.append('name', filters.name);
    }

    return await this.makeRequest(`/departments?${params.toString()}`);
  }

  /**
   * Lista contratos da organizacao.
   * GET /contracts
   *
   * Filtros opcionais (todos CSV quando arrays, style form/explode:false):
   *   - client_ids, contract_type_ids, status (actives|readjust|expired)
   *   - limit (default 20, max 200), offset (default 1)
   *
   * @param {object} filters
   */
  async listContracts(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    const offset = Math.max(1, parseInt(filters.offset) || 1);

    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.client_ids) params.append('client_ids', filters.client_ids);
    if (filters.contract_type_ids) params.append('contract_type_ids', filters.contract_type_ids);
    if (filters.status) params.append('status', filters.status);

    const response = await this.makeRequest(`/contracts?${params.toString()}`);

    // Node http/https sempre minusculam os nomes de header em res.headers,
    // por isso a busca e apenas por 'x-total-items' (sem fallback maiusculo).
    if (response && !response.error && response.headers) {
      const total = parseInt(response.headers['x-total-items'], 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Retorna o detalhe de um grupo de contrato (modalidade Compartilhado).
   * GET /contract-groups/{id}
   *
   * So transporte (BE-003): validacao do id e formatacao ficam no slice
   * `get_contract_group`.
   *
   * @param {number|string} id - ID do grupo de contrato
   */
  async getContractGroup(id, requestOptions = {}) {
    return await this.makeRequest(`/contract-groups/${id}`, 'GET', null, {}, requestOptions);
  }

  /**
   * Retorna o detalhe de um contrato individual.
   * GET /contracts/{id}
   *
   * So transporte (BE-003): validacao do id, formatacao e a mensagem especial
   * de 404 para contrato-membro-de-grupo ficam no slice `get_contract`.
   *
   * @param {number|string} id - ID do contrato
   * @param {Object} [requestOptions] - repassado ao HttpClient (ex.: leitura antes de
   *   escrita usa `{ maxRetries: 0, timeout }` para nao consumir o tempo da Lambda)
   */
  async getContract(id, requestOptions = {}) {
    return await this.makeRequest(`/contracts/${id}`, 'GET', null, {}, requestOptions);
  }

  /**
   * Consumo e saldo por ciclo de apuracao de um contrato individual.
   * GET /contracts/{id}/usage
   *
   * So transporte (BE-003): validacao de `base_date`, semantica dos ciclos
   * (unidade por modalidade, mascaramento, mensagens de `cycles: []`) e
   * formatacao ficam no slice `get_contract_usage`.
   *
   * @param {number|string} id - ID do contrato (nao de grupo — grupo nao tem `/usage`)
   * @param {object} [options]
   * @param {string} [options.base_date] - YYYY-MM-DD, opcional (default da API: hoje)
   */
  async getContractUsage(id, { base_date } = {}) {
    const suffix = base_date ? `?base_date=${encodeURIComponent(base_date)}` : '';
    return await this.makeRequest(`/contracts/${id}/usage${suffix}`);
  }

  /**
   * Atualiza um contrato individual (atualizacao parcial — so envia os campos informados).
   * PUT /contracts/{id}
   *
   * So transporte (BE-003): allow-list de campos, guardas locais e mapeamento
   * dos 422 por `detail` ficam no slice `update_contract`.
   *
   * @param {number|string} contractId - ID do contrato
   * @param {object} body - campos a atualizar (flat)
   */
  async updateContract(contractId, body) {
    const jsonData = JSON.stringify(body);
    // Sem retry: escrita (spec contratos-horas — erro claro em vez de repetir as cegas).
    return await this.makeRequest(`/contracts/${encodeURIComponent(contractId)}`, 'PUT', jsonData, this._jsonHeaders(jsonData), NO_RETRY);
  }

  /** Headers de escrita JSON (Content-Type + Content-Length). So transporte. */
  _jsonHeaders(jsonData) {
    return {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
  }

  /**
   * Lista os lembretes de consumo de um contrato ou grupo de contrato (array puro, sem paginacao).
   * GET /contracts/{contract_id}/consumption-reminders
   * GET /contract-groups/{contract_group_id}/consumption-reminders
   *
   * So transporte (BE-003): escolha do dono, validacao e formatacao ficam nos slices.
   * Paths literais por dono (o `swagger_analyze.py coverage` le o template do makeRequest).
   *
   * @param {'contracts'|'contract-groups'} ownerType
   * @param {number|string} ownerId
   */
  async listConsumptionReminders(ownerType, ownerId) {
    const id = encodeURIComponent(ownerId);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/consumption-reminders`);
    }
    return await this.makeRequest(`/contracts/${id}/consumption-reminders`);
  }

  /**
   * Cria um lembrete de consumo.
   * POST /contracts/{contract_id}/consumption-reminders
   * POST /contract-groups/{contract_group_id}/consumption-reminders
   *
   * @param {'contracts'|'contract-groups'} ownerType
   * @param {number|string} ownerId
   * @param {object} body - { percentages, emails, alert_scope } (flat)
   */
  async createConsumptionReminder(ownerType, ownerId, body) {
    const id = encodeURIComponent(ownerId);
    const jsonData = JSON.stringify(body);
    const headers = this._jsonHeaders(jsonData);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/consumption-reminders`, 'POST', jsonData, headers);
    }
    return await this.makeRequest(`/contracts/${id}/consumption-reminders`, 'POST', jsonData, headers);
  }

  /**
   * Atualiza um lembrete de consumo (parcial; listas enviadas substituem as atuais).
   * PUT /contracts/{contract_id}/consumption-reminders/{id}
   * PUT /contract-groups/{contract_group_id}/consumption-reminders/{id}
   *
   * @param {'contracts'|'contract-groups'} ownerType
   * @param {number|string} ownerId
   * @param {number|string} reminderId
   * @param {object} body - { percentages?, emails?, alert_scope? } (flat)
   */
  async updateConsumptionReminder(ownerType, ownerId, reminderId, body) {
    const id = encodeURIComponent(ownerId);
    const rid = encodeURIComponent(reminderId);
    const jsonData = JSON.stringify(body);
    const headers = this._jsonHeaders(jsonData);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/consumption-reminders/${rid}`, 'PUT', jsonData, headers);
    }
    return await this.makeRequest(`/contracts/${id}/consumption-reminders/${rid}`, 'PUT', jsonData, headers);
  }

  // ---------------------------------------------------------------------------
  // Contratos de Horas — escrita, aditivos, arquivos, notificacoes, deslocamentos
  // (spec 2026-11-25-contratos-horas-criar-aditivos-notificacoes-deslocamentos).
  // So transporte (BE-003): validacao, corpo, mapeamento de 422 e formatacao
  // ficam nos slices `src/tools/contracts/*`. Paths literais (o coverage do
  // `swagger_analyze.py` le o template do makeRequest).
  // ---------------------------------------------------------------------------

  // Retry: TODA escrita desta secao (POST/PUT/DELETE) vai com `{ maxRetries: 0 }`
  // (NO_RETRY) — melhor devolver erro claro (o slice avisa que o resultado e
  // incerto) do que repetir escrita/exclusao as cegas apos timeout/erro de rede.
  // Vale tambem para 429 (decisao do dono do produto: escrita nunca repete
  // sozinha; o slice diz que nada foi gravado e que pode tentar de novo). A
  // previa POST billing-preview tambem vai sem retry, por coerencia. So os GET
  // mantem retry.

  /** JSON + headers de escrita prontos para o makeRequest. */
  _jsonWrite(body) {
    const jsonData = JSON.stringify(body ?? {});
    return [jsonData, this._jsonHeaders(jsonData)];
  }

  /** POST /contracts — cria contrato (Horas). */
  async createContract(body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contracts`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** PUT /contracts/{id}/full — edicao completa (contrato ativo com 1 aditivo, sem faturamento/apontamentos). */
  async updateContractFull(contractId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contracts/${encodeURIComponent(contractId)}/full`, 'PUT', jsonData, headers, NO_RETRY);
  }

  /** POST /contracts/{id}/cancel — body { cancel_date }. */
  async cancelContract(contractId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contracts/${encodeURIComponent(contractId)}/cancel`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** DELETE /contracts/{id} — exclui contrato (204). */
  async deleteContract(contractId) {
    return await this.makeRequest(`/contracts/${encodeURIComponent(contractId)}`, 'DELETE', null, {}, NO_RETRY);
  }

  /** POST /contracts/{id}/billing-preview — previa sem escrita. */
  async previewContractBilling(contractId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    // Sem retry por coerencia com as demais rotas POST de contrato (nenhum POST repete sozinho).
    return await this.makeRequest(`/contracts/${encodeURIComponent(contractId)}/billing-preview`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** POST /contracts/readjustments — reajuste em lote. */
  async readjustContracts(body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contracts/readjustments`, 'POST', jsonData, headers, NO_RETRY);
  }

  // Aditivos, arquivos, avisos e deslocamentos: o ultimo parametro `ownerType`
  // ('contracts' padrao | 'contract-groups') escolhe a rota do dono (spec
  // 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos). So transporte.

  /** GET /contracts/{contract_id}/riders | /contract-groups/{contract_group_id}/riders — aditivos (array, sem paginacao). */
  async listContractRiders(contractId, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    if (ownerType === 'contract-groups') return await this.makeRequest(`/contract-groups/${id}/riders`);
    return await this.makeRequest(`/contracts/${id}/riders`);
  }

  /** GET /contracts/{contract_id}/riders/{id} | /contract-groups/{contract_group_id}/riders/{id}. */
  async getContractRider(contractId, riderId, requestOptions = {}, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const rid = encodeURIComponent(riderId);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/riders/${rid}`, 'GET', null, {}, requestOptions);
    }
    return await this.makeRequest(`/contracts/${id}/riders/${rid}`, 'GET', null, {}, requestOptions);
  }

  /** GET .../riders/{id}/pdf (contrato ou grupo) — binario: `data` volta como Buffer em 2xx. */
  async getContractRiderPdf(contractId, riderId, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const rid = encodeURIComponent(riderId);
    const headers = { accept: 'application/pdf, application/json' };
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/riders/${rid}/pdf`, 'GET', null, headers, { responseType: 'buffer' });
    }
    return await this.makeRequest(`/contracts/${id}/riders/${rid}/pdf`, 'GET', null, headers, { responseType: 'buffer' });
  }

  /** POST .../riders (contrato ou grupo) — novo aditivo. */
  async createContractRider(contractId, body, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const [jsonData, headers] = this._jsonWrite(body);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/riders`, 'POST', jsonData, headers, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/riders`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** PUT .../riders/{id} (contrato ou grupo) — edita o ultimo aditivo. */
  async updateContractRider(contractId, riderId, body, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const rid = encodeURIComponent(riderId);
    const [jsonData, headers] = this._jsonWrite(body);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/riders/${rid}`, 'PUT', jsonData, headers, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/riders/${rid}`, 'PUT', jsonData, headers, NO_RETRY);
  }

  /** DELETE /contracts/{contract_id}/riders/{id} — exclui o aditivo (a API so aceita o ultimo). */
  async deleteContractRider(contractId, riderId) {
    return await this.makeRequest(`/contracts/${encodeURIComponent(contractId)}/riders/${encodeURIComponent(riderId)}`, 'DELETE', null, {}, NO_RETRY);
  }

  /** GET .../files (contrato ou grupo) — arquivos (array, sem paginacao). */
  async listContractFiles(contractId, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    if (ownerType === 'contract-groups') return await this.makeRequest(`/contract-groups/${id}/files`);
    return await this.makeRequest(`/contracts/${id}/files`);
  }

  /** GET .../files/{id} (contrato ou grupo). */
  async getContractFile(contractId, fileId, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const fid = encodeURIComponent(fileId);
    if (ownerType === 'contract-groups') return await this.makeRequest(`/contract-groups/${id}/files/${fid}`);
    return await this.makeRequest(`/contracts/${id}/files/${fid}`);
  }

  /** DELETE .../files/{id} (contrato ou grupo). */
  async deleteContractFile(contractId, fileId, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const fid = encodeURIComponent(fileId);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/files/${fid}`, 'DELETE', null, {}, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/files/${fid}`, 'DELETE', null, {}, NO_RETRY);
  }

  /** POST .../notifications (contrato ou grupo). */
  async createContractNotification(contractId, body, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const [jsonData, headers] = this._jsonWrite(body);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/notifications`, 'POST', jsonData, headers, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/notifications`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** PUT .../notifications/{id} (contrato ou grupo). */
  async updateContractNotification(contractId, notificationId, body, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const nid = encodeURIComponent(notificationId);
    const [jsonData, headers] = this._jsonWrite(body);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/notifications/${nid}`, 'PUT', jsonData, headers, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/notifications/${nid}`, 'PUT', jsonData, headers, NO_RETRY);
  }

  /** DELETE .../notifications/{id} (contrato ou grupo). */
  async deleteContractNotification(contractId, notificationId, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const nid = encodeURIComponent(notificationId);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/notifications/${nid}`, 'DELETE', null, {}, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/notifications/${nid}`, 'DELETE', null, {}, NO_RETRY);
  }

  /** POST .../shifts (contrato ou grupo). */
  async createContractShift(contractId, body, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const [jsonData, headers] = this._jsonWrite(body);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/shifts`, 'POST', jsonData, headers, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/shifts`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** PUT .../shifts/{id} (contrato ou grupo). */
  async updateContractShift(contractId, shiftId, body, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const sid = encodeURIComponent(shiftId);
    const [jsonData, headers] = this._jsonWrite(body);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/shifts/${sid}`, 'PUT', jsonData, headers, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/shifts/${sid}`, 'PUT', jsonData, headers, NO_RETRY);
  }

  /** DELETE .../shifts/{id} (contrato ou grupo). */
  async deleteContractShift(contractId, shiftId, ownerType = 'contracts') {
    const id = encodeURIComponent(contractId);
    const sid = encodeURIComponent(shiftId);
    if (ownerType === 'contract-groups') {
      return await this.makeRequest(`/contract-groups/${id}/shifts/${sid}`, 'DELETE', null, {}, NO_RETRY);
    }
    return await this.makeRequest(`/contracts/${id}/shifts/${sid}`, 'DELETE', null, {}, NO_RETRY);
  }

  // ---------------------------------------------------------------------------
  // Grupo de contrato (Compartilhado) — escrita (spec 2026-12-17-contratos-compartilhado-
  // escrita-grupo-e-subcontratos). So transporte, sem retry (NO_RETRY), paths literais.
  // ---------------------------------------------------------------------------

  /** POST /contract-groups — cria grupo com aditivo 1.0 e subcontratos. */
  async createContractGroup(body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contract-groups`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** PUT /contract-groups/{id} — edicao pontual do grupo. */
  async updateContractGroup(groupId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contract-groups/${encodeURIComponent(groupId)}`, 'PUT', jsonData, headers, NO_RETRY);
  }

  /** PUT /contract-groups/{id}/full — edicao completa (subcontrato ativo fora de `contracts` e apagado). */
  async updateContractGroupFull(groupId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contract-groups/${encodeURIComponent(groupId)}/full`, 'PUT', jsonData, headers, NO_RETRY);
  }

  /** POST /contract-groups/{id}/cancel — body { cancel_date }. */
  async cancelContractGroup(groupId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contract-groups/${encodeURIComponent(groupId)}/cancel`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** DELETE /contract-groups/{id} — exclui o grupo (204). */
  async deleteContractGroup(groupId) {
    return await this.makeRequest(`/contract-groups/${encodeURIComponent(groupId)}`, 'DELETE', null, {}, NO_RETRY);
  }

  /** POST /contract-groups/{id}/billing-preview — previa sem escrita. */
  async previewContractGroupBilling(groupId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contract-groups/${encodeURIComponent(groupId)}/billing-preview`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** POST /contract-groups/readjustments — reajuste em lote de grupos. */
  async readjustContractGroups(body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contract-groups/readjustments`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** POST /contract-groups/{contract_group_id}/contracts — inclui subcontrato no aditivo atual. */
  async createContractGroupSubcontract(groupId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(`/contract-groups/${encodeURIComponent(groupId)}/contracts`, 'POST', jsonData, headers, NO_RETRY);
  }

  /** PUT /contract-groups/{contract_group_id}/contracts/{id} — so `allow_appointment`. */
  async updateContractGroupSubcontract(groupId, subcontractId, body) {
    const [jsonData, headers] = this._jsonWrite(body);
    return await this.makeRequest(
      `/contract-groups/${encodeURIComponent(groupId)}/contracts/${encodeURIComponent(subcontractId)}`, 'PUT', jsonData, headers, NO_RETRY
    );
  }

  /** DELETE /contract-groups/{contract_group_id}/contracts/{id} — cancela o subcontrato com a data de hoje (204). */
  async deleteContractGroupSubcontract(groupId, subcontractId) {
    return await this.makeRequest(
      `/contract-groups/${encodeURIComponent(groupId)}/contracts/${encodeURIComponent(subcontractId)}`, 'DELETE', null, {}, NO_RETRY
    );
  }

  /**
   * Copia o header X-Total-Items para `response.total` (inteiro), quando
   * presente. Node minuscula os headers; o fallback capitalizado blinda contra
   * transporte que preserve a caixa. So transporte.
   */
  _attachTotalItems(response) {
    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = Number.parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }
    return response;
  }

  /** Query `limit`/`offset` com os defaults/limites da API v2 (1-based, max 200). */
  _pageParams({ offset, limit } = {}) {
    const params = new URLSearchParams();
    params.append('limit', Math.min(200, Math.max(1, Number.parseInt(limit) || 20)));
    params.append('offset', Math.max(1, Number.parseInt(offset) || 1));
    return params;
  }

  /**
   * Historico de eventos de aditivo de um contrato individual.
   * GET /contracts/{id}/histories
   *
   * So transporte (BE-003): paginacao completa, resumo por aditivo e
   * formatacao ficam no slice `get_contract_history`.
   *
   * @param {number|string} id - ID do contrato
   * @param {object} [page] - { offset (pagina 1-based), limit (max 200) }
   */
  async getContractHistories(id, page = {}, requestOptions = {}) {
    const params = this._pageParams(page);
    return this._attachTotalItems(await this.makeRequest(`/contracts/${id}/histories?${params.toString()}`, 'GET', null, {}, requestOptions));
  }

  /**
   * Historico de eventos de aditivo de um grupo de contrato.
   * GET /contract-groups/{id}/histories
   *
   * So transporte (BE-003) — mesmo shape de getContractHistories.
   *
   * @param {number|string} id - ID do grupo de contrato
   * @param {object} [page] - { offset (pagina 1-based), limit (max 200) }
   */
  async getContractGroupHistories(id, page = {}) {
    const params = this._pageParams(page);
    return this._attachTotalItems(await this.makeRequest(`/contract-groups/${id}/histories?${params.toString()}`));
  }

  /**
   * Quadro de reajuste: contratos e grupos cujo aditivo vigente encerra ate o
   * fim do mes de `date`.
   * GET /contracts/readjustments
   *
   * So transporte (BE-003): validacao de `date`/`client_ids` e formatacao
   * ficam no slice `list_contract_readjustments`.
   *
   * @param {object} filters - { date (YYYY-MM-DD, obrigatorio na API), client_ids (CSV),
   *   contract_type_id, offset, limit }
   */
  async listContractReadjustments(filters = {}) {
    const params = this._pageParams(filters);
    if (filters.date != null) params.append('date', filters.date);
    if (filters.client_ids != null) params.append('client_ids', filters.client_ids);
    if (filters.contract_type_id != null) params.append('contract_type_id', filters.contract_type_id);
    return this._attachTotalItems(await this.makeRequest(`/contracts/readjustments?${params.toString()}`));
  }

  /**
   * Lista os tipos de contrato da organizacao.
   * GET /contract-types
   *
   * Sem parametro de busca (a API nao aceita `search` neste endpoint — so
   * paginacao offset/limit). So transporte (BE-003).
   *
   * @param {object} filters - { offset (int, default 1), limit (int, default 20, max 200) }
   */
  async listContractTypes(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(200, Math.max(1, Number.parseInt(filters.limit) || 20));
    const offset = Math.max(1, Number.parseInt(filters.offset) || 1);

    params.append('limit', limit);
    params.append('offset', offset);

    const response = await this.makeRequest(`/contract-types?${params.toString()}`);

    // Surface o total real (header X-Total-Items). Node minuscula os headers,
    // mas o fallback capitalizado segue o padrao de listTickets/checklists e
    // blinda contra transporte que preserve a caixa (review PR #104).
    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = Number.parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Retorna historico de faturamentos (GET /reports/billings/history).
   *
   * Filtros opcionais (passados via URLSearchParams):
   *   - billing_start_date, billing_end_date (par obrigatorio em conjunto)
   *   - due_start_date, due_end_date (par obrigatorio em conjunto)
   *   - client_id, nfe_number, ticket_number
   *   - contract_id, contract_group_id (faturas que cobraram o contrato/grupo)
   *   - _type (billed|reversed|paid)
   *   - limit (default 20, max 200), offset (default 1, min 1)
   *
   * Validacao de pareamento de datas e feita no slice (nao aqui — guardrail BE-003).
   * Mapeamento type→_type tambem fica no slice.
   *
   * @param {object} filters
   */
  async getBillingsHistory(filters = {}) {
    const params = this._billingPageParams(filters);

    if (filters.billing_start_date != null) params.append('billing_start_date', filters.billing_start_date);
    if (filters.billing_end_date != null) params.append('billing_end_date', filters.billing_end_date);
    if (filters.due_start_date != null) params.append('due_start_date', filters.due_start_date);
    if (filters.due_end_date != null) params.append('due_end_date', filters.due_end_date);
    if (filters.client_id != null) params.append('client_id', filters.client_id);
    if (filters.nfe_number != null) params.append('nfe_number', filters.nfe_number);
    if (filters.ticket_number != null) params.append('ticket_number', filters.ticket_number);
    if (filters.contract_id != null) params.append('contract_id', filters.contract_id);
    if (filters.contract_group_id != null) params.append('contract_group_id', filters.contract_group_id);
    if (filters._type != null) params.append('_type', filters._type);

    return this._withTotalItems(
      await this.makeRequest(`/reports/billings/history?${params.toString()}`, 'GET', null, {}, HEAVY_REPORT_REQUEST)
    );
  }

  /**
   * Retorna as parcelas (ciclos) de contratos e grupos (GET /reports/billings/cycles).
   * So transporte (guardrail BE-003): validacao de par de datas e traducao type→_type ficam no slice.
   *
   * Filtros: contract_id, contract_group_id, client_id, billing_start_date + billing_end_date,
   * _type (billed|pending), limit (default 20, max 200), offset (default 1, min 1).
   *
   * @param {object} filters
   */
  async getBillingCycles(filters = {}) {
    const params = this._billingPageParams(filters);
    for (const key of ['contract_id', 'contract_group_id', 'client_id', 'billing_start_date', 'billing_end_date', '_type']) {
      if (filters[key] != null) params.append(key, filters[key]);
    }
    return this._withTotalItems(
      await this.makeRequest(`/reports/billings/cycles?${params.toString()}`, 'GET', null, {}, HEAVY_REPORT_REQUEST)
    );
  }

  /**
   * Retorna as parcelas ainda nao faturadas (GET /reports/billings/pending).
   * So transporte (guardrail BE-003).
   *
   * Filtros: date, date_type (base|due), client_id, contract_id, contract_group_id,
   * limit (default 20, max 200), offset (default 1, min 1).
   *
   * @param {object} filters
   */
  async getPendingBillings(filters = {}) {
    const params = this._billingPageParams(filters);
    for (const key of ['date', 'date_type', 'client_id', 'contract_id', 'contract_group_id']) {
      if (filters[key] != null) params.append(key, filters[key]);
    }
    return this._withTotalItems(
      await this.makeRequest(`/reports/billings/pending?${params.toString()}`, 'GET', null, {}, HEAVY_REPORT_REQUEST)
    );
  }

  /** limit/offset clampados (limit 1..200, offset >= 1) dos relatorios de faturamento. */
  _billingPageParams(filters) {
    const params = new URLSearchParams();
    params.append('limit', Math.min(200, Math.max(1, Number.parseInt(filters.limit) || 20)));
    params.append('offset', Math.max(1, Number.parseInt(filters.offset) || 1));
    return params;
  }

  /** Copia o header X-Total-Items para `response.total` (relatorios de faturamento). */
  _withTotalItems(response) {
    // Node http/https sempre minusculam os nomes de header em res.headers,
    // por isso a busca e apenas por 'x-total-items' (sem fallback maiusculo).
    if (response && !response.error && response.headers) {
      const total = Number.parseInt(response.headers['x-total-items'], 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Retorna dados completos de uma mesa por ID.
   *
   * @param {number} deskId - ID da mesa
   */
  async getDesk(deskId) {
    return await this.makeRequest(`/desks/${deskId}`);
  }

  /**
   * Cria uma mesa de servico.
   * POST /desks — body JSON plano (sem schema formal na Swagger; campos dos exemplos).
   * Resposta 201 tem o mesmo shape de GET /desks/{id}.
   * Guardrail BE-003: so transporte.
   *
   * @param {object} body - { name, display_name, description, ... }
   */
  async createDesk(body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest('/desks', 'POST', jsonData, headers);
  }


  /**
   * Lista prioridades de uma mesa especifica com paginacao.
   *
   * @param {number} deskId - ID da mesa
   * @param {object} filters - { offset (int, default 1), limit (int, default 20, max 200) }
   */
  async listDeskPriorities(deskId, filters = {}) {
    const params = new URLSearchParams();

    const offset = filters.offset || 1;
    const limit = Math.min(filters.limit || 20, 200);
    params.append('offset', offset);
    params.append('limit', limit);

    return await this.makeRequest(`/desks/${deskId}/priorities?${params.toString()}`);
  }

  /**
   * Lista catalogos de servicos de uma mesa especifica com paginacao.
   *
   * @param {number} deskId - ID da mesa
   * @param {object} filters - { offset (int, default 1), limit (int, default 20, max 200) }
   */
  async listDeskServicesCatalogs(deskId, filters = {}) {
    const params = new URLSearchParams();

    const offset = filters.offset || 1;
    const limit = Math.min(filters.limit || 20, 200);
    params.append('offset', offset);
    params.append('limit', limit);

    return await this.makeRequest(`/desks/${deskId}/services-catalogs?${params.toString()}`);
  }

  /**
   * Busca estagios de uma mesa especifica com paginacao
   */
  async searchStages(deskId, filters = {}) {
    const params = new URLSearchParams();

    const offset = filters.offset || 1;
    const limit = Math.min(filters.limit || 20, 200);
    params.append('offset', offset);
    params.append('limit', limit);

    return await this.makeRequest(`/desks/${deskId}/stages?${params.toString()}`);
  }

  /**
   * Lista tickets com filtros aplicados
   */
  async listTickets(filters = {}) {
    // ATENCAO: is_closed e derivado de filter_by para compat com versoes antigas
    // da API sem suporte a filter_by (ver resolveIsClosed). O slice (listTickets.js)
    // e responsavel por garantir que a combinacao date_type x filter_by e coerente
    // antes de chamar.
    const params = buildListTicketsParams(filters);

    const response = await this.makeRequest(`/tickets?${params.toString()}`);

    // Surface o total real (header X-Total-Items) para a listagem distinguir
    // "quantidade nesta pagina" de "total que satisfaz o filtro".
    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Cria uma comunicacao interna em um ticket usando multipart/form-data
   */
  async createInternalCommunication(ticketNumber, text, files = []) {
    try {
      if (!files || files.length === 0) {
        return await this.createInternalCommunicationTextOnly(ticketNumber, text);
      }

      return await this.createInternalCommunicationWithFiles(ticketNumber, text, files);

    } catch (error) {
      return {
        error: `Erro ao preparar comunicação interna: ${error.message}`,
        status: 'PREPARE_ERROR'
      };
    }
  }

  /**
   * Versao simplificada para texto apenas
   */
  async createInternalCommunicationTextOnly(ticketNumber, text) {
    const { buffer, headers } = this._buildMultipart({
      fields: [{ name: 'text', value: text }],
      files: []
    });

    return await this.makeRequestBinary(
      `/tickets/${encodeURIComponent(ticketNumber)}/internal_communications`,
      'POST',
      buffer,
      headers
    );
  }

  /**
   * Versao completa com arquivos.
   * Aceita arquivos em base64 (objeto { content, filename }).
   */
  async createInternalCommunicationWithFiles(ticketNumber, text, files) {
    const processed = this._processAttachments(files, MAX_BASE64_BYTES_25MB, '25MB');
    if (processed.error) return processed;

    const { buffer, headers } = this._buildMultipart({
      fields: [{ name: 'text', value: text }],
      files: processed.processedFiles
    });

    return await this.makeRequestBinary(
      `/tickets/${encodeURIComponent(ticketNumber)}/internal_communications`,
      'POST',
      buffer,
      headers
    );
  }

  /**
   * Processa um anexo base64 (objeto { content, filename }) validando tamanho.
   * Retorna `{ content, filename }` em sucesso ou `{ error, status }` em falha.
   */
  _processAttachment(file, index, maxSize, maxSizeLabel) {
    if (typeof file === 'object' && file && file.content && file.filename) {
      try {
        const content = Buffer.from(file.content, 'base64');
        const filename = file.filename;

        if (content.length > maxSize) {
          return {
            error: `Arquivo base64 muito grande (máx ${maxSizeLabel}): ${filename} (${Math.round(content.length / 1024 / 1024)}MB)`,
            status: 'FILE_TOO_LARGE'
          };
        }

        this.logger.info('TiFlux API file attachment (base64)', {
          filename, sizeBytes: content.length, source: 'base64'
        });

        return { content, filename };
      } catch (decodeError) {
        return {
          error: `Erro ao decodificar base64 do arquivo "${file.filename}": ${decodeError.message}`,
          status: 'BASE64_DECODE_ERROR'
        };
      }
    }

    return {
      error: `Formato de arquivo inválido no índice ${index}. Use { content: "base64...", filename: "nome.ext" }`,
      status: 'INVALID_FILE_FORMAT'
    };
  }

  /**
   * Processa um array de anexos base64 (no maximo 10), validando cada um.
   * Centraliza o loop reutilizado por createTicket, createTicketAnswer,
   * createInternalCommunicationWithFiles e uploadTicketFiles.
   * Retorna `{ processedFiles }` em sucesso ou `{ error, status }` na primeira falha.
   */
  _processAttachments(files, maxSize, maxSizeLabel) {
    const list = Array.isArray(files) ? files : [];
    const processedFiles = [];
    for (let i = 0; i < Math.min(list.length, 10); i++) {
      const result = this._processAttachment(list[i], i, maxSize, maxSizeLabel);
      if (result.error) return result;
      processedFiles.push(result);
    }
    return { processedFiles };
  }

  /**
   * Deriva o Content-Type de uma parte por extensao de filename.
   * Tipos texto recebem `; charset=utf-8` para evitar mojibake no portal.
   * Fallback: application/octet-stream.
   */
  _mimeTypeForFilename(filename) {
    const MIME_MAP = {
      '.md':   'text/markdown; charset=utf-8',
      '.txt':  'text/plain; charset=utf-8',
      '.csv':  'text/csv; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.html': 'text/html; charset=utf-8',
      '.htm':  'text/html; charset=utf-8',
      '.xml':  'application/xml; charset=utf-8',
      '.pdf':  'application/pdf',
      '.png':  'image/png',
      '.jpg':  'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif':  'image/gif',
      '.webp': 'image/webp',
      '.svg':  'image/svg+xml',
      '.zip':  'application/zip',
      '.xls':  'application/vnd.ms-excel',
      '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      '.doc':  'application/msword',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    };
    const dot = filename.lastIndexOf('.');
    const ext = dot === -1 ? '' : filename.slice(dot).toLowerCase();
    return MIME_MAP[ext] || 'application/octet-stream';
  }

  /**
   * Constroi body multipart/form-data com campos texto e arquivos.
   * Retorna `{ buffer, headers }` pronto para makeRequestBinary.
   */
  _buildMultipart({ fields = [], files = [] }) {
    // Boundary aleatorio (128 bits): nao adivinhavel, entao um valor de campo
    // (ex: `name`/`author_name` vindos do usuario) nao consegue fechar a parte e
    // injetar partes extras. O check abaixo cobre a colisao (improvavel) restante.
    const boundary = `----formdata-tiflux-${crypto.randomBytes(16).toString('hex')}`;
    const parts = [];

    for (const { name, value } of fields) {
      const text = String(value);
      if (text.includes(`--${boundary}`)) {
        throw new Error('Valor de campo multipart contem o boundary — requisicao abortada');
      }
      // Nome do campo vai no header da parte: remove CR/LF/aspas (o VALOR mantem
      // quebras de linha legitimas — e o corpo da parte, nao header).
      const safeName = String(name).replace(/[\r\n"]/g, '');
      let fieldPart = '';
      fieldPart += `--${boundary}\r\n`;
      fieldPart += `Content-Disposition: form-data; name="${safeName}"\r\n`;
      fieldPart += '\r\n';
      fieldPart += text + '\r\n';
      parts.push(Buffer.from(fieldPart));
    }

    for (const file of files) {
      const contentType = this._mimeTypeForFilename(file.filename);
      // Defesa em profundidade: remove CR/LF/aspas que poderiam injetar headers
      // de parte no multipart (a validacao de slice ja rejeita, mas o builder e
      // o ponto de injecao real e pode ser chamado por outros caminhos).
      const safeFilename = String(file.filename).replace(/[\r\n"]/g, '');
      let header = '';
      header += `--${boundary}\r\n`;
      header += `Content-Disposition: form-data; name="files[]"; filename="${safeFilename}"\r\n`;
      header += `Content-Type: ${contentType}\r\n`;
      header += '\r\n';
      parts.push(Buffer.from(header));
      parts.push(file.content);
      parts.push(Buffer.from('\r\n'));
    }

    parts.push(Buffer.from(`--${boundary}--\r\n`));
    const buffer = Buffer.concat(parts);

    return {
      buffer,
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': buffer.length
      }
    };
  }

  /**
   * Lista comunicacoes internas de um ticket com paginacao
   */
  async listInternalCommunications(ticketNumber, offset = 1, limit = 20) {
    const validOffset = Math.max(1, parseInt(offset) || 1);
    const validLimit = Math.min(200, Math.max(1, parseInt(limit) || 20));

    const params = new URLSearchParams();
    params.append('offset', validOffset);
    params.append('limit', validLimit);

    return this._withTotalItems(await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/internal_communications?${params.toString()}`));
  }

  /**
   * Busca uma comunicacao interna especifica de um ticket
   */
  async getInternalCommunication(ticketNumber, communicationId) {
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/internal_communications/${encodeURIComponent(communicationId)}`);
  }

  /**
   * Versao do makeRequest para bodies binarios (multipart/form-data).
   * Delega ao HttpClient, preservando headers do caller (incluindo boundary).
   */
  async makeRequestBinary(endpoint, method = 'GET', data = null, headers = {}) {
    return this._sendHttpRequest(endpoint, method, data, headers);
  }

  /**
   * Cria um apontamento em um ticket especifico
   * POST /tickets/{ticket_number}/appointments
   */
  async createAppointment(ticketNumber, appointmentData) {
    // Transporte puro: o slice monta o payload com as regras de negocio (guardrail BE-003).
    // O body e repassado diretamente — sem allowlist aqui.
    const jsonData = JSON.stringify(appointmentData);

    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/appointments`, 'POST', jsonData, headers);
  }

  /**
   * Altera um apontamento de um ticket (edicao parcial: so os campos enviados)
   * PUT /tickets/{ticket_number}/appointments/{id}
   */
  async updateAppointment(ticketNumber, appointmentId, body) {
    // Transporte puro (BE-003): o slice monta o body; escrita retenta so em 429 (regra geral).
    const jsonData = JSON.stringify(body);

    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(
      `/tickets/${encodeURIComponent(ticketNumber)}/appointments/${encodeURIComponent(appointmentId)}`,
      'PUT',
      jsonData,
      headers
    );
  }

  /**
   * Exclui um apontamento de um ticket
   * DELETE /tickets/{ticket_number}/appointments/{id} (204 sem corpo)
   *
   * Transporte puro (BE-003). Exclusao destrutiva: sem retry (NO_RETRY), o slice avisa que o
   * resultado e incerto em timeout/erro de rede.
   */
  async deleteAppointment(ticketNumber, appointmentId) {
    return await this.makeRequest(
      `/tickets/${encodeURIComponent(ticketNumber)}/appointments/${encodeURIComponent(appointmentId)}`,
      'DELETE',
      null,
      {},
      NO_RETRY
    );
  }

  /**
   * Lista apontamentos de um ticket com paginacao e filtros
   * GET /tickets/{ticket_number}/appointments
   */
  async listAppointments(ticketNumber, filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.user_id) params.append('user_id', filters.user_id);
    if (filters.start_date) params.append('start_date', filters.start_date);
    if (filters.end_date) params.append('end_date', filters.end_date);

    const response = await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/appointments?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista pre-apontamentos de um ticket (registros de tempo em aberto).
   * GET /tickets/{ticket_number}/pre-appointments
   * Apenas transporte: clamp offset/limit, sem filtros adicionais.
   */
  async listPreAppointments(ticketNumber, filters = {}) {
    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);
    const response = await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/pre-appointments?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Inicia (play) ou pausa (stop) o cronometro de pre-apontamento do usuario autenticado.
   * POST /tickets/{ticket_number}/pre-appointments?_action=play|stop (sem body).
   * So transporte; escrita retenta so em 429 (politica padrao de metodo).
   */
  async controlPreAppointment(ticketNumber, action) {
    const params = new URLSearchParams({ _action: action });
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/pre-appointments?${params.toString()}`, 'POST');
  }

  /** GET /integrations — integracoes da organizacao (com X-Total-Items). */
  async listIntegrations(filters = {}) {
    const params = this._pageParams(filters);
    if (filters.active !== undefined) params.append('active', filters.active);
    if (filters._type) params.append('_type', filters._type);
    return this._attachTotalItems(await this.makeRequest(`/integrations?${params.toString()}`));
  }

  /** GET /recurrent-activities — atividades agendadas (com X-Total-Items). */
  async listRecurrentActivities(filters = {}) {
    const params = this._pageParams(filters);
    if (filters.active !== undefined) params.append('active', filters.active);
    if (filters.desk_id !== undefined) params.append('desk_id', filters.desk_id);
    if (filters.client_id !== undefined) params.append('client_id', filters.client_id);
    if (filters.search) params.append('search', filters.search);
    return this._attachTotalItems(await this.makeRequest(`/recurrent-activities?${params.toString()}`));
  }

  /** GET /clients/{client_id}/files — arquivos do cliente (com X-Total-Items). */
  async listClientFiles(clientId, filters = {}) {
    const params = this._pageParams(filters);
    return this._attachTotalItems(await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/files?${params.toString()}`));
  }

  /** GET /clients/{client_id}/files/{id}. */
  async getClientFile(clientId, fileId) {
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/files/${encodeURIComponent(fileId)}`);
  }

  /** GET /entities/{entity_id}/fields/{id} — detalhe de um subcampo. */
  async getEntityField(entityId, fieldId) {
    return await this.makeRequest(`/entities/${encodeURIComponent(entityId)}/fields/${encodeURIComponent(fieldId)}`);
  }

  /**
   * Busca o historico de estagios e SLAs de um ticket
   * GET /tickets/{ticket_number}/stages-slas
   */
  async fetchTicketStagesSlas(ticketNumber, filters = {}) {
    if (!ticketNumber) {
      return { error: 'ticket_number é obrigatório', status: 'VALIDATION_ERROR' };
    }

    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    return this._attachTotalItems(await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/stages-slas?${params.toString()}`));
  }

  /**
   * Busca os tipos de atendimento disponíveis para um ticket (contratos/adendos e serviços avulsos)
   * GET /tickets/{ticket_number}/service-types
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {Object} filters - filtros opcionais: { date } (ISO YYYY-MM-DD)
   */
  async fetchTicketServiceTypes(ticketNumber, filters = {}) {
    const params = new URLSearchParams();
    if (filters.date) params.append('date', filters.date);

    const query = params.toString();
    const suffix = query ? `?${query}` : '';
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/service-types${suffix}`);
  }

  /**
   * Lista os deslocamentos disponíveis para um ticket
   * GET /tickets/{ticket_number}/shifts
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {Object} filters - filtros opcionais: { contract_id } (integer)
   */
  async fetchTicketShifts(ticketNumber, filters = {}) {
    const params = new URLSearchParams();
    if (filters.contract_id !== undefined) params.append('contract_id', filters.contract_id);

    const query = params.toString();
    const suffix = query ? `?${query}` : '';
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/shifts${suffix}`);
  }

  /**
   * Lista os checklists (formularios) de um ticket.
   * GET /tickets/{ticket_number}/checklists?offset&limit
   *
   * Anexa response.total a partir do header X-Total-Items (padrao listEquipments).
   * Clamp de offset/limit identico aos demais metodos paginados (offset >= 1, limit 1..200).
   * Sem logica de negocio — so transporte (guardrail BE-003).
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {object} filters - { offset, limit }
   */
  async fetchTicketChecklists(ticketNumber, filters = {}) {
    const response = await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/checklists?${this._pageQuery(filters)}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista os valores extras (cobrados do cliente) de um ticket.
   * GET /tickets/{ticket_number}/extra-values?offset&limit
   *
   * Só transporte (guardrail BE-003): clamp offset >= 1 / limit 1..200 e
   * X-Total-Items → response.total.
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {object} filters - { offset, limit }
   */
  async fetchTicketExtraValues(ticketNumber, filters = {}) {
    const response = await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/extra-values?${this._pageQuery(filters)}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista os custos internos (não cobrados do cliente) de um ticket.
   * GET /tickets/{ticket_number}/internal-costs?offset&limit
   *
   * Só transporte (guardrail BE-003), mesmo padrão de fetchTicketExtraValues.
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {object} filters - { offset, limit }
   */
  async fetchTicketInternalCosts(ticketNumber, filters = {}) {
    const response = await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/internal-costs?${this._pageQuery(filters)}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista os deslocamentos e caronas LANÇADOS em um ticket (um item por apontamento).
   * GET /tickets/{ticket_number}/shift-entries?offset&limit
   *
   * Só transporte (guardrail BE-003). O `headers` da resposta segue intacto: os totais
   * do ticket inteiro (`x-total-loose-value`, `x-total-contract-value`) são lidos pelo slice.
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {object} filters - { offset, limit }
   */
  async fetchTicketShiftEntries(ticketNumber, filters = {}) {
    const response = await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/shift-entries?${this._pageQuery(filters)}`);
    return this._attachTotalItems(response);
  }

  /**
   * Querystring `offset&limit` com o clamp padrão dos métodos paginados
   * (offset >= 1, limit 1..200, default 20). O path com `makeRequest` fica
   * literal no chamador (o `swagger_analyze.py coverage` detecta endpoints por ele).
   *
   * @param {object} filters - { offset, limit }
   * @returns {string}
   * @private
   */
  _pageQuery(filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, parseInt(filters.offset, 10) || 1));
    params.append('limit', Math.min(200, Math.max(1, parseInt(filters.limit, 10) || 20)));
    return params.toString();
  }

  /**
   * Faz upload de arquivos para um ticket existente via multipart.
   * POST /tickets/{ticket_number}/files
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {Array<{content: string, filename: string}>} files - array de objetos base64
   */
  async uploadTicketFiles(ticketNumber, files) {
    try {
      const processed = this._processAttachments(files, MAX_BASE64_BYTES_25MB, '25MB');
      if (processed.error) return processed;

      const { buffer, headers } = this._buildMultipart({
        fields: [],
        files: processed.processedFiles
      });

      return await this.makeRequestBinary(`/tickets/${encodeURIComponent(ticketNumber)}/files`, 'POST', buffer, headers);
    } catch (error) {
      return { error: `Erro interno ao fazer upload de arquivos: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Remove um arquivo anexado de um ticket.
   * DELETE /tickets/{ticket_number}/files/{id}
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {string|number} fileId - ID do arquivo a remover
   */
  async deleteTicketFile(ticketNumber, fileId) {
    try {
      const response = await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/files/${encodeURIComponent(fileId)}`, 'DELETE');

      // 204 No Content — sucesso sem corpo
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }

      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar arquivo: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Busca os arquivos anexados a um ticket especifico (paginado; padrao da API = 20).
   * GET /tickets/{ticket_number}/files?offset=&limit=
   *
   * So transporte (BE-003): query offset/limit + `total` do header X-Total-Items.
   */
  async fetchTicketFiles(ticketNumber, { offset, limit } = {}) {
    if (!ticketNumber) {
      return { error: 'ticket_number é obrigatório', status: 'VALIDATION_ERROR' };
    }

    const params = new URLSearchParams();
    if (offset != null) params.append('offset', offset);
    if (limit != null) params.append('limit', limit);
    const query = params.toString();
    const base = `/tickets/${encodeURIComponent(ticketNumber)}/files`;
    const path = query ? `${base}?${query}` : base;
    return this._attachTotalItems(await this.makeRequest(path));
  }

  /**
   * Busca usuarios por nome com filtros opcionais
   * GET /users
   *
   * Nota: A API TiFlux nao suporta busca por nome no endpoint /users.
   * Implementamos filtro client-side por nome/email apos buscar da API.
   */
  async searchUsers(filters = {}) {
    const params = new URLSearchParams();

    const offset = filters.offset || 1;
    const limit = 200;
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.active !== undefined) params.append('active', filters.active);
    if (filters.type) params.append('type', filters.type);
    if (filters.gauth_enabled !== undefined) params.append('gauth_enabled', filters.gauth_enabled);

    const response = await this.makeRequest(`/users?${params.toString()}`);

    if (response.data && filters.name) {
      const searchTerm = filters.name.toLowerCase().trim();
      response.data = response.data.filter(user => {
        const nameMatch = user.name && user.name.toLowerCase().includes(searchTerm);
        const emailMatch = user.email && user.email.toLowerCase().includes(searchTerm);
        return nameMatch || emailMatch;
      });

      if (filters.limit && filters.limit < response.data.length) {
        response.data = response.data.slice(0, filters.limit);
      }
    }

    return response;
  }

  /**
   * Busca solicitantes com filtros server-side
   * GET /requestors
   *
   * Diferente de searchUsers: suporta busca por nome server-side (sem filtro client-side),
   * retorna requestor_id correto para criacao de ticket, e nao exige permissao admin.
   */
  async searchRequestors(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.name) params.append('name', filters.name);
    if (filters.email) params.append('email', filters.email);
    if (filters.telephone) params.append('telephone', filters.telephone);
    if (filters.can_open_ticket !== undefined) params.append('can_open_ticket', filters.can_open_ticket);

    return await this.makeRequest(`/requestors?${params.toString()}`);
  }

  /**
   * Busca solicitantes de um cliente especifico.
   * GET /clients/{client_id}/requestors
   *
   * Fallback de searchRequestors: o endpoint global GET /requestors e admin-only
   * (403 para atendente sem permissao de gestao global). A rota escopada por cliente
   * pode estar acessivel a atendentes com permissao naquele cliente — os clientes ja
   * vem filtrados pela permissao/mesa do atendente. Mesmos filtros que searchRequestors.
   */
  async searchClientRequestors(clientId, filters = {}) {
    if (!clientId) {
      return { error: 'clientId é obrigatório', status: 'VALIDATION_ERROR' };
    }
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.name) params.append('name', filters.name);
    if (filters.email) params.append('email', filters.email);
    if (filters.telephone) params.append('telephone', filters.telephone);
    if (filters.extension) params.append('extension', filters.extension);
    if (filters.can_open_ticket !== undefined) params.append('can_open_ticket', filters.can_open_ticket);
    if (filters.include_entity_fields) params.append('include_entity_fields', 'true');

    return this._withTotalItems(await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/requestors?${params.toString()}`));
  }

  /**
   * Busca um solicitante especifico de um cliente pelo ID
   * GET /clients/{client_id}/requestors/{id}
   *
   * @param {number|string} clientId - ID do cliente
   * @param {number|string} id - ID do solicitante
   * @param {object} options - { showEntities (boolean) } → include_entity_fields=true
   */
  async getRequestor(clientId, id, options = {}) {
    const params = new URLSearchParams();
    if (options.showEntities) params.append('include_entity_fields', 'true');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/requestors/${encodeURIComponent(id)}${qs}`);
  }

  /**
   * Remove um solicitante de um cliente.
   * DELETE /clients/{client_id}/requestors/{id}
   * A Swagger nao documenta a resposta 2xx: 204 ou corpo nulo viram `{ data: null, status: 204 }`.
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} clientId
   * @param {number|string} id
   */
  async deleteRequestor(clientId, id) {
    try {
      const response = await this.makeRequest(
        `/clients/${encodeURIComponent(clientId)}/requestors/${encodeURIComponent(id)}`,
        'DELETE'
      );
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }
      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar solicitante: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Cria um novo solicitante em um cliente
   * POST /clients/{client_id}/requestors
   *
   * @param {number|string} clientId - ID do cliente
   * @param {object} body - { name*, email, telephone, can_open_ticket, extension, country } — só `name` é obrigatório;
   *   `email` segue a configuração "Exigir e-mail no cadastro de solicitante" da organização
   */
  async createRequestor(clientId, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/requestors`, 'POST', jsonData, headers);
  }

  /**
   * Atualiza um solicitante existente (atualizacao parcial — so envia campos informados)
   * PUT /clients/{client_id}/requestors/{id}
   *
   * @param {number|string} clientId - ID do cliente
   * @param {number|string} id - ID do solicitante
   * @param {object} body - campos a atualizar
   */
  async updateRequestor(clientId, id, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/requestors/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Atualiza campos personalizados (entities) de um solicitante
   * PUT /clients/{client_id}/requestors/{id}/entities
   *
   * @param {number|string} clientId - ID do cliente
   * @param {number|string} id - ID do solicitante
   * @param {object} entitiesData - { entities[] }
   */
  async updateRequestorEntities(clientId, id, entitiesData) {
    const jsonData = JSON.stringify(entitiesData);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/requestors/${encodeURIComponent(id)}/entities`, 'PUT', jsonData, headers);
  }

  /**
   * Cria um novo usuario (admin-only)
   * POST /users
   *
   * @param {object} body - { name*, email*, technical_group_id*, whatsapp_license, tickets_license,
   *                          remote_access_license, api_license, splashtop_license }
   * @returns resposta 201: { message, user: { id|null, name, email, user_licenses } } (id null = reconvite)
   */
  async createUser(body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest('/users', 'POST', jsonData, headers);
  }

  /**
   * Exibe detalhes de um usuario (admin-only)
   * GET /users/{id}
   *
   * @param {number|string} id - ID do usuario
   * @param {object} [options={}] - opcoes adicionais (reservado para expansao futura)
   */
  async getUser(id, options = {}) {
    return await this.makeRequest(`/users/${encodeURIComponent(id)}`);
  }

  /**
   * Atualiza um usuario existente (admin-only, atualizacao parcial)
   * PUT /users/{id}
   *
   * @param {number|string} id - ID do usuario
   * @param {object} body - campos a atualizar (somente os informados)
   */
  async updateUser(id, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/users/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Atualiza o perfil do PROPRIO usuario autenticado (dono da API key / token OAuth).
   * PUT /users/profile — body JSON plano: { name, email, extension, telephone, country_code }.
   * Guardrail BE-003: so transporte.
   *
   * @param {object} body - campos a atualizar (somente os informados)
   */
  async updateMyProfile(body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest('/users/profile', 'PUT', jsonData, headers);
  }

  /**
   * Busca dados do usuario autenticado incluindo feature flags
   * GET /users/me
   */
  async fetchCurrentUser() {
    return await this.makeRequest('/users/me');
  }

  /**
   * Lista grupos de atendimento (technical groups)
   * GET /technical-groups
   */
  async listTechnicalGroups(filters = {}) {
    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);
    const response = await this.makeRequest(`/technical-groups?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista usuarios de um grupo de atendimento
   * GET /technical-groups/{id}/users
   */
  async listTechnicalGroupUsers(groupId, filters = {}) {
    if (!groupId) {
      return { error: 'groupId é obrigatório', status: 'VALIDATION_ERROR' };
    }
    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 200));
    params.append('offset', offset);
    params.append('limit', limit);
    const response = await this.makeRequest(`/technical-groups/${groupId}/users?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Busca detalhe de um grupo de atendentes (expedientes, compromisso, opcionalmente departamentos).
   * GET /technical-groups/{id}
   *
   * So transporte (BE-003): `show_departments` so entra na query quando pedido
   * (default da API ja e false). Sem schema formal na Swagger (so `example`) —
   * o slice deve ser defensivo com campos ausentes.
   *
   * @param {number|string} id
   * @param {object} [options]
   * @param {boolean} [options.showDepartments]
   */
  async getTechnicalGroup(id, { showDepartments } = {}) {
    const params = new URLSearchParams();
    if (showDepartments) params.append('show_departments', 'true');
    const query = params.toString();
    const suffix = query ? `?${query}` : '';
    return await this.makeRequest(`/technical-groups/${encodeURIComponent(id)}${suffix}`);
  }

  /**
   * Lista as mesas relacionadas a um grupo de atendentes.
   * GET /technical-groups/{id}/desks
   * So transporte (BE-003): clamp de offset/limit, surface do total (X-Total-Items).
   *
   * @param {number|string} id
   * @param {object} [filters] - { offset, limit }
   */
  async listTechnicalGroupDesks(id, filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, Number.parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, Number.parseInt(filters.limit) || 20)));
    const response = await this.makeRequest(`/technical-groups/${encodeURIComponent(id)}/desks?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista os clientes relacionados a um grupo de atendentes.
   * GET /technical-groups/{id}/clients
   * So transporte (BE-003): clamp de offset/limit, surface do total (X-Total-Items).
   *
   * @param {number|string} id
   * @param {object} [filters] - { offset, limit }
   */
  async listTechnicalGroupClients(id, filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, Number.parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, Number.parseInt(filters.limit) || 20)));
    const response = await this.makeRequest(`/technical-groups/${encodeURIComponent(id)}/clients?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista os grupos de permissoes da organizacao.
   * GET /role-groups
   * So transporte (BE-003): clamp de offset/limit, surface do total (X-Total-Items).
   *
   * @param {object} [filters] - { offset, limit }
   */
  async listRoleGroups(filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, Number.parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, Number.parseInt(filters.limit) || 20)));
    const response = await this.makeRequest(`/role-groups?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Busca detalhe de um grupo de permissoes, incluindo `roles[]` (permissoes concedidas).
   * GET /role-groups/{id}
   *
   * @param {number|string} id
   */
  async getRoleGroup(id) {
    return await this.makeRequest(`/role-groups/${encodeURIComponent(id)}`);
  }

  /**
   * Lista os usuarios de um grupo de permissoes, com filtro opcional por email.
   * GET /role-groups/{id}/users
   * So transporte (BE-003): clamp de offset/limit, `email` so entra na query quando
   * informado, surface do total (X-Total-Items).
   *
   * @param {number|string} id
   * @param {object} [filters] - { email, offset, limit }
   */
  async listRoleGroupUsers(id, filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, Number.parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, Number.parseInt(filters.limit) || 20)));
    if (filters.email != null && filters.email !== '') params.append('email', filters.email);
    const response = await this.makeRequest(`/role-groups/${encodeURIComponent(id)}/users?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista os grupos de atendentes vinculados a um grupo de permissoes.
   * GET /role-groups/{id}/technical-groups
   * So transporte (BE-003): clamp de offset/limit, surface do total (X-Total-Items).
   *
   * @param {number|string} id
   * @param {object} [filters] - { offset, limit }
   */
  async listRoleGroupTechnicalGroups(id, filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, Number.parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, Number.parseInt(filters.limit) || 20)));
    const response = await this.makeRequest(`/role-groups/${encodeURIComponent(id)}/technical-groups?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Busca um chat específico pelo ID
   * GET /chats/{id}
   */
  async getChat(id) {
    if (!id) {
      return { error: 'id é obrigatório', status: 'VALIDATION_ERROR' };
    }
    return await this.makeRequest(`/chats/${id}`);
  }

  /**
   * Lista chats da caixa de entrada (não assumidos)
   * GET /chats/inbox
   */
  async listInboxChats(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) >= 0 ? parseInt(filters.offset) : 1);
    const limit = Math.min(200, Math.max(1, filters.limit != null ? parseInt(filters.limit) : 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.department_id != null) params.append('department_id', filters.department_id);
    if (filters.client_id != null) params.append('client_id', filters.client_id);
    if (filters.requestor_id != null) params.append('requestor_id', filters.requestor_id);
    if (filters.number != null) params.append('number', filters.number);
    if (filters.origins != null) params.append('origins', filters.origins);
    if (filters.started_by != null) params.append('started_by', filters.started_by);
    appendChatDateFilters(params, filters);

    const response = await this.makeRequest(`/chats/inbox?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista chats assumidos pelo usuário da API key
   * GET /chats/mine
   */
  async listMyChats(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) >= 0 ? parseInt(filters.offset) : 1);
    const limit = Math.min(200, Math.max(1, filters.limit != null ? parseInt(filters.limit) : 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.department_id != null) params.append('department_id', filters.department_id);
    if (filters.client_id != null) params.append('client_id', filters.client_id);
    if (filters.requestor_id != null) params.append('requestor_id', filters.requestor_id);
    if (filters.number != null) params.append('number', filters.number);
    if (filters.origins != null) params.append('origins', filters.origins);
    if (filters.started_by != null) params.append('started_by', filters.started_by);
    appendChatDateFilters(params, filters);

    const response = await this.makeRequest(`/chats/mine?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista todos os chats em atendimento da organização
   * GET /chats/in_attendance
   */
  async listInAttendanceChats(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) >= 0 ? parseInt(filters.offset) : 1);
    const limit = Math.min(200, Math.max(1, filters.limit != null ? parseInt(filters.limit) : 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.department_id != null) params.append('department_id', filters.department_id);
    if (filters.client_id != null) params.append('client_id', filters.client_id);
    if (filters.requestor_id != null) params.append('requestor_id', filters.requestor_id);
    if (filters.number != null) params.append('number', filters.number);
    if (filters.origins != null) params.append('origins', filters.origins);
    if (filters.started_by != null) params.append('started_by', filters.started_by);
    if (filters.user_id != null) params.append('user_id', filters.user_id);
    if (filters.status != null) params.append('status', filters.status);
    appendChatDateFilters(params, filters);

    const response = await this.makeRequest(`/chats/in_attendance?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista chats arquivados (finalizados ou cancelados)
   * GET /chats/archived
   */
  async listArchivedChats(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) >= 0 ? parseInt(filters.offset) : 1);
    const limit = Math.min(200, Math.max(1, filters.limit != null ? parseInt(filters.limit) : 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.department_id != null) params.append('department_id', filters.department_id);
    if (filters.client_id != null) params.append('client_id', filters.client_id);
    if (filters.requestor_id != null) params.append('requestor_id', filters.requestor_id);
    if (filters.number != null) params.append('number', filters.number);
    if (filters.origins != null) params.append('origins', filters.origins);
    if (filters.started_by != null) params.append('started_by', filters.started_by);
    if (filters.canceled != null) params.append('canceled', filters.canceled ? 'true' : 'false');
    appendChatDateFilters(params, filters, { includeFinished: true });
    if (filters.order_by) params.append('order_by', filters.order_by);

    // Busca pesada no api_rails (historico inteiro de chats da org; estourava os 15s padrao em staging e
    // producao mesmo com 1 dia e limit=5): mesma opcao dos relatorios, uma tentativa so, ate 50s.
    const response = await this.makeRequest(`/chats/archived?${params.toString()}`, 'GET', null, {}, HEAVY_REPORT_REQUEST);
    return this._attachTotalItems(response);
  }

  /**
   * Atualiza um chat (transfere atendente/departamento, vincula ticket)
   * PUT /chats/{id}
   *
   * Envia apenas os campos informados em chatData (user_id/department_id/ticket_number).
   */
  async updateChat(id, chatData = {}) {
    if (!id) {
      return { error: 'id é obrigatório', status: 'VALIDATION_ERROR' };
    }

    const chatObject = {};
    if (chatData.user_id !== undefined) chatObject.user_id = chatData.user_id;
    if (chatData.department_id !== undefined) chatObject.department_id = chatData.department_id;
    if (chatData.ticket_number !== undefined) chatObject.ticket_number = chatData.ticket_number;

    const jsonData = JSON.stringify(chatObject);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(`/chats/${id}`, 'PUT', jsonData, headers);
  }

  /**
   * Envia uma mensagem (livre ou modelo HSM) por WhatsApp, criando o chat no envio
   * POST /chats/send_message
   *
   * Envia apenas os campos informados em messageData. Sucesso: 201.
   */
  async sendChatMessage(messageData = {}) {
    const messageObject = {};
    const fields = [
      'number',
      'integration_id',
      'message',
      'template_id',
      'country_code',
      'name',
      'department_id',
      'ticket_number',
      'client_id',
      'parameters',
      'header_parameters',
      'archive',
      'chat_flux_id'
    ];
    fields.forEach(field => {
      if (messageData[field] !== undefined) messageObject[field] = messageData[field];
    });

    const jsonData = JSON.stringify(messageObject);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest('/chats/send_message', 'POST', jsonData, headers);
  }

  /**
   * Finaliza (encerra) um chat
   * PUT /chats/{id}/archive
   *
   * Aceita services_catalogs_item_id quando a org usa catálogo no chat. Sucesso: 202.
   */
  async archiveChat(id, body = {}) {
    if (!id) {
      return { error: 'id é obrigatório', status: 'VALIDATION_ERROR' };
    }

    const archiveObject = {};
    if (body.services_catalogs_item_id !== undefined) {
      archiveObject.services_catalogs_item_id = body.services_catalogs_item_id;
    }

    const jsonData = JSON.stringify(archiveObject);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(`/chats/${id}/archive`, 'PUT', jsonData, headers);
  }

  /**
   * Cancela um chat (descarta o atendimento, sem ticket nem item de catálogo)
   * PUT /chats/{id}/cancel
   *
   * Sem body. Sucesso: 202 `{ status: "enqueued", job_id }` (processado de forma assíncrona).
   */
  async cancelChat(id) {
    if (!id) {
      return { error: 'id é obrigatório', status: 'VALIDATION_ERROR' };
    }

    return await this.makeRequest(`/chats/${id}/cancel`, 'PUT');
  }

  /**
   * Lista as mensagens de um chat em ordem cronológica.
   * GET /chats/{id}/messages
   *
   * @param {number} id - ID do chat (obrigatório)
   * @param {object} filters - { offset (int, default 1), limit (int, default 20, max 200),
   *   include_image_transcription (boolean; so vai na query quando true) }
   */
  async listChatMessages(id, filters = {}) {
    if (!id) {
      return { error: 'id é obrigatório', status: 'VALIDATION_ERROR' };
    }

    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(filters.offset) >= 1 ? parseInt(filters.offset) : 1);
    const limit = Math.min(200, Math.max(1, filters.limit != null ? parseInt(filters.limit) : 20));
    params.append('offset', offset);
    params.append('limit', limit);
    if (filters.include_image_transcription === true) {
      params.append('include_image_transcription', 'true');
    }

    const response = await this.makeRequest(`/chats/${id}/messages?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista campos personalizados (entities) disponiveis na organizacao.
   *
   * @param {object} filters - { active (boolean), applied_in (string), name (string), limit (int, default 20, max 200), offset (int, default 1) }
   */
  async listEntities(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.active !== undefined) params.append('active', filters.active);
    if (filters.applied_in) params.append('applied_in', filters.applied_in);
    if (filters.name) params.append('name', filters.name);

    return await this.makeRequest(`/entities?${params.toString()}`);
  }

  /**
   * Lista subcampos (entity_fields) de um campo personalizado especifico.
   *
   * @param {number} entityId - ID do campo personalizado
   * @param {object} filters - { field_type (string), required (boolean), name (string), limit (int, default 20, max 200), offset (int, default 1) }
   */
  async listEntityFields(entityId, filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.field_type) params.append('field_type', filters.field_type);
    if (filters.required !== undefined) params.append('required', filters.required);
    if (filters.name) params.append('name', filters.name);

    return await this.makeRequest(`/entities/${entityId}/fields?${params.toString()}`);
  }

  /**
   * Lista opcoes (entity_field_options) de um subcampo do tipo single_select ou checkbox.
   *
   * @param {number} entityFieldId - ID do subcampo
   * @param {object} filters - { value (string), limit (int, default 20, max 200), offset (int, default 1) }
   */
  async listEntityFieldOptions(entityFieldId, filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.value) params.append('value', filters.value);

    return await this.makeRequest(`/entity_fields/${encodeURIComponent(entityFieldId)}/options?${params.toString()}`);
  }

  /**
   * Cria um campo personalizado (entity).
   * POST /entities
   * Guardrail BE-003: so transporte.
   *
   * @param {object} body - { name, applied_in, description?, menu_item?, desk_ids?, equipment_type_id?, services_catalog_id?, services_catalogs_area_id?, services_catalogs_item_id? }
   */
  async createEntity(body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest('/entities', 'POST', jsonData, headers);
  }

  /**
   * Retorna um campo personalizado (entity) por ID, incluindo desk_ids
   * (a listagem GET /entities nao traz desk_ids).
   * GET /entities/{id}
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} id
   */
  async getEntity(id) {
    return await this.makeRequest(`/entities/${encodeURIComponent(id)}`);
  }

  /**
   * Atualiza um campo personalizado (entity). Update parcial.
   * PUT /entities/{id}
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} id
   * @param {object} body - { name?, description?, active?, menu_item?, desk_ids?, equipment_type_id? }
   */
  async updateEntity(id, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(`/entities/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Cria um subcampo (entity_field) de um campo personalizado.
   * POST /entities/{entity_id}/fields
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} entityId
   * @param {object} body - { name, field_type, required?, options?[{value}] }
   */
  async createEntityField(entityId, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(`/entities/${encodeURIComponent(entityId)}/fields`, 'POST', jsonData, headers);
  }

  /**
   * Atualiza um subcampo (entity_field). Update parcial.
   * PUT /entities/{entity_id}/fields/{id}
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} entityId
   * @param {number|string} id
   * @param {object} body - { name?, required? }
   */
  async updateEntityField(entityId, id, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(
      `/entities/${encodeURIComponent(entityId)}/fields/${encodeURIComponent(id)}`, 'PUT', jsonData, headers
    );
  }

  /**
   * Cria uma opcao de um subcampo single_select/checkbox.
   * POST /entity_fields/{entity_field_id}/options
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} entityFieldId
   * @param {object} body - { value }
   */
  async createEntityFieldOption(entityFieldId, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(`/entity_fields/${encodeURIComponent(entityFieldId)}/options`, 'POST', jsonData, headers);
  }

  /**
   * Atualiza (renomeia) uma opcao de um subcampo single_select/checkbox.
   * PUT /entity_fields/{entity_field_id}/options/{id}
   * Guardrail BE-003: so transporte.
   *
   * @param {number|string} entityFieldId
   * @param {number|string} id
   * @param {object} body - { value }
   */
  async updateEntityFieldOption(entityFieldId, id, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(
      `/entity_fields/${encodeURIComponent(entityFieldId)}/options/${encodeURIComponent(id)}`, 'PUT', jsonData, headers
    );
  }

  /**
   * Lista respostas (comunicacoes com cliente) de um ticket com paginacao
   * GET /tickets/{ticket_number}/answers
   */
  async listTicketAnswers(ticketNumber, offset = 1, limit = 20) {
    const validOffset = Math.max(1, Number.parseInt(offset) || 1);
    const validLimit = Math.min(200, Math.max(1, Number.parseInt(limit) || 20));

    const params = new URLSearchParams();
    params.append('offset', validOffset);
    params.append('limit', validLimit);

    return this._attachTotalItems(await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/answers?${params.toString()}`));
  }

  /**
   * Busca uma resposta especifica de um ticket
   * GET /tickets/{ticket_number}/answers/{id}
   */
  async getTicketAnswer(ticketNumber, answerId) {
    return await this.makeRequest(
      `/tickets/${encodeURIComponent(ticketNumber)}/answers/${encodeURIComponent(answerId)}`
    );
  }

  /**
   * Lista o historico de eventos (timeline) de um ticket com paginacao e filtros opcionais
   * GET /tickets/{ticket_number}/histories
   */
  async getTicketHistories(ticketNumber, params = {}) {
    const validOffset = Math.max(1, Number.parseInt(params.offset) || 1);
    const validLimit = Math.min(200, Math.max(1, Number.parseInt(params.limit) || 20));

    const qs = new URLSearchParams();
    qs.append('offset', validOffset);
    qs.append('limit', validLimit);

    if (params.history_of != null) qs.append('history_of', params.history_of);
    if (params.type_id_attr != null) qs.append('type_id_attr', params.type_id_attr);
    if (params.operation != null) qs.append('operation', params.operation);

    return this._attachTotalItems(await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/histories?${qs.toString()}`));
  }

  /**
   * Reabre um ticket fechado ou cancelado
   * PUT /tickets/{ticket_number}/reopen
   */
  async reopenTicket(ticketNumber, disapprovalReason) {
    // != null (e nao truthy): string vazia deve chegar a API para que ela
    // devolva o erro de validacao real, em vez de o campo ser engolido aqui.
    if (disapprovalReason != null) {
      const jsonData = JSON.stringify({ disapproval_reason: disapprovalReason });
      const headers = {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(jsonData)
      };
      return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/reopen`, 'PUT', jsonData, headers);
    }
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/reopen`, 'PUT');
  }

  /**
   * Agrupa um ticket em outro (o ticket de `mergeTicketNumber` e cancelado).
   * POST /tickets/{ticket_number}/merge — operacao irreversivel.
   *
   * @param {string|number} ticketNumber - ticket principal (mantido)
   * @param {number} mergeTicketNumber - ticket a agrupar (cancelado)
   */
  async mergeTicket(ticketNumber, mergeTicketNumber) {
    const jsonData = JSON.stringify({ merge_ticket_number: mergeTicketNumber });
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    // maxRetries: 0 — irreversivel; refazer apos timeout/erro de rede poderia mascarar um merge ja concluido.
    return await this.makeRequest(`/tickets/${encodeURIComponent(ticketNumber)}/merge`, 'POST', jsonData, headers, { maxRetries: 0 });
  }

  /**
   * Remove uma resposta de um ticket.
   * DELETE /tickets/{ticket_number}/answers/{id}
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {string|number} answerId - ID da resposta a remover
   */
  async deleteTicketAnswer(ticketNumber, answerId) {
    try {
      const response = await this.makeRequest(
        `/tickets/${encodeURIComponent(ticketNumber)}/answers/${encodeURIComponent(answerId)}`,
        'DELETE'
      );

      // 204 No Content — sucesso sem corpo
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }

      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar resposta: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Remove um arquivo de uma resposta de ticket.
   * DELETE /ticket_answers/{ticket_answer_id}/files/{id}
   *
   * @param {string|number} answerId - ID da resposta
   * @param {string|number} fileId - ID do arquivo a remover
   */
  async deleteTicketAnswerFile(answerId, fileId) {
    try {
      const response = await this.makeRequest(
        `/ticket_answers/${encodeURIComponent(answerId)}/files/${encodeURIComponent(fileId)}`,
        'DELETE'
      );

      // 204 No Content — sucesso sem corpo
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }

      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar arquivo da resposta: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Atualiza o texto de uma comunicacao interna.
   * PUT /tickets/{ticket_number}/internal_communications/{id}
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {string|number} communicationId - ID da comunicacao interna
   * @param {string} text - novo texto (HTML, ja convertido pelo slice)
   */
  async updateInternalCommunication(ticketNumber, communicationId, text) {
    const jsonData = JSON.stringify({ text });
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };

    return await this.makeRequest(
      `/tickets/${encodeURIComponent(ticketNumber)}/internal_communications/${encodeURIComponent(communicationId)}`,
      'PUT',
      jsonData,
      headers
    );
  }

  /**
   * Remove uma comunicacao interna de um ticket.
   * DELETE /tickets/{ticket_number}/internal_communications/{id}
   *
   * @param {string|number} ticketNumber - numero do ticket
   * @param {string|number} communicationId - ID da comunicacao interna
   */
  async deleteInternalCommunication(ticketNumber, communicationId) {
    try {
      const response = await this.makeRequest(
        `/tickets/${encodeURIComponent(ticketNumber)}/internal_communications/${encodeURIComponent(communicationId)}`,
        'DELETE'
      );

      // 204 No Content — sucesso sem corpo
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }

      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar comunicacao interna: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Busca um cliente especifico pelo ID
   * GET /clients/{id}
   *
   * @param {number|string} clientId - ID do cliente
   * @param {object} options - { showEntities (boolean) }
   */
  async getClient(clientId, options = {}) {
    const params = new URLSearchParams();
    if (options.showEntities) params.append('show_entities', 'true');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}${qs}`);
  }

  /**
   * Cria um novo cliente
   * POST /clients
   *
   * @param {object} body - { name*, social*, social_revenue, desk_ids[], ... }
   */
  async createClient(body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest('/clients', 'POST', jsonData, headers);
  }

  /**
   * Atualiza um cliente existente (atualizacao parcial — so envia campos informados)
   * PUT /clients/{id}
   *
   * @param {number|string} clientId - ID do cliente
   * @param {object} body - campos a atualizar
   */
  async updateClient(clientId, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}`, 'PUT', jsonData, headers);
  }

  /**
   * Atualiza campos personalizados (entities) de um cliente
   * PUT /clients/{id}/entities
   *
   * @param {number|string} clientId - ID do cliente
   * @param {object} entitiesData - { entities[] }
   */
  async updateClientEntities(clientId, entitiesData) {
    const jsonData = JSON.stringify(entitiesData);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/entities`, 'PUT', jsonData, headers);
  }

  /**
   * Lista clientes com filtros opcionais
   * GET /clients
   *
   * @param {object} filters - { active, name, social_revenue, offset, limit }
   */
  async listClients(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.active !== undefined) params.append('active', filters.active);
    if (filters.name) params.append('name', filters.name);
    if (filters.social_revenue) params.append('social_revenue', filters.social_revenue);

    return this._withTotalItems(await this.makeRequest(`/clients?${params.toString()}`));
  }

  /**
   * Lista mesas relacionadas a um cliente especifico
   * GET /clients/{id}/desks
   *
   * @param {number|string} clientId - ID do cliente
   * @param {object} options - { offset, limit }
   */
  async getClientDesks(clientId, options = {}) {
    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(options.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(options.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/desks?${params.toString()}`);
  }

  /**
   * Lista grupos tecnicos relacionados a um cliente especifico
   * GET /clients/{id}/technical-groups
   *
   * @param {number|string} clientId - ID do cliente
   * @param {object} options - { offset, limit }
   */
  async getClientTechnicalGroups(clientId, options = {}) {
    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(options.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(options.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/technical-groups?${params.toString()}`);
  }

  /**
   * Cria um usuario cliente (portal) para um cliente especifico
   * POST /clients/{id}/users
   *
   * @param {number|string} clientId - ID do cliente
   * @param {object} user - { name*, email*, extension, authorization_flow, telephone, country_code }
   */
  async createClientUser(clientId, user) {
    const jsonData = JSON.stringify({ user });
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/users`, 'POST', jsonData, headers);
  }

  /**
   * Adiciona dominio/e-mail autorizado a abrir tickets em nome do cliente
   * POST /clients/{id}/email_tickets_permissions
   *
   * @param {number|string} clientId - ID do cliente
   * @param {string} address - dominio ou email
   */
  async addClientEmailPermission(clientId, address) {
    const jsonData = JSON.stringify({ address });
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/email_tickets_permissions`, 'POST', jsonData, headers);
  }

  /**
   * Busca atendentes tecnicos com filtros server-side.
   * GET /technical-users
   *
   * Endpoint permissivo — nao exige permissao de gerenciamento de usuarios,
   * apenas licenca de tickets ativa. Retorna array plano de { id, email, name }.
   *
   * Diferente de searchUsers/smartSearchUsers: suporta busca server-side por
   * name/email e filtros de escopo desk_id/client_id (sem filtro client-side).
   * desk_id e client_id devem ser inteiros — a API retorna 422 (error_code 42201)
   * se nao forem.
   *
   * @param {object} filters - { name, email, desk_id, client_id, offset, limit }
   */
  async searchTechnicalUsers(filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, parseInt(filters.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.name) params.append('name', filters.name);
    if (filters.email) params.append('email', filters.email);
    // Coerce para inteiro — API retorna 422 se receber string ou float.
    // So envia se for inteiro valido: um valor nao-numerico (NaN) seria serializado
    // como "desk_id=NaN" e causaria 422 (que nao e 404/403, logo nao aciona fallback).
    // Nesse caso preferimos omitir o scope (busca sem filtro) a vazar erro ao usuario.
    const deskId = parseInt(filters.desk_id, 10);
    if (Number.isInteger(deskId)) params.append('desk_id', deskId);
    const clientId = parseInt(filters.client_id, 10);
    if (Number.isInteger(clientId)) params.append('client_id', clientId);

    return await this.makeRequest(`/technical-users?${params.toString()}`);
  }

  /**
   * Busca itens de catalogo de servicos de uma mesa especifica
   * GET /desks/{id}/services-catalogs-items
   */
  async searchCatalogItems(deskId, filters = {}) {
    const params = new URLSearchParams();

    const offset = Math.max(1, Number.parseInt(filters.offset, 10) || 1);
    const limit = Math.min(200, Math.max(1, Number.parseInt(filters.limit, 10) || 20));
    params.append('offset', offset);
    params.append('limit', limit);

    if (filters.area_id) params.append('area_id', filters.area_id);
    if (filters.catalog_id) params.append('catalog_id', filters.catalog_id);
    if (filters.name) params.append('name', filters.name);

    return this._attachTotalItems(await this.makeRequest(`/desks/${deskId}/services-catalogs-items?${params.toString()}`));
  }

  /**
   * Lista conhecimentos da base de conhecimento com filtros opcionais.
   * GET /knowledges
   *
   * @param {object} filters - { limit, offset, search, knowledge_folder_ids (array de int) }
   * @returns {Promise<{data, status, error}>}
   */
  async listKnowledges(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(filters.limit || 20, 200);
    const offset = Math.max(filters.offset || 1, 1);

    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.search) {
      params.append('search', filters.search);
    }

    if (Array.isArray(filters.knowledge_folder_ids) && filters.knowledge_folder_ids.length > 0) {
      params.append('knowledge_folder_ids', filters.knowledge_folder_ids.join(','));
    }

    const response = await this.makeRequest(`/knowledges?${params.toString()}`);

    // Surface o total real (header X-Total-Items) para a listagem distinguir
    // "quantidade nesta pagina" de "total que satisfaz o filtro".
    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Cria um novo conhecimento na base de conhecimento.
   * POST /knowledges
   *
   * @param {object} body - { title, description, knowledge_folder_ids, tags?, private?, client_ids?, technical_group_ids?, services_catalogs_item_ids? }
   * @returns {Promise<{data, status, error}>}
   */
  async createKnowledge(body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest('/knowledges', 'POST', jsonData, headers);
  }

  /**
   * Atualiza parcialmente um conhecimento existente.
   * PUT /knowledges/{id}
   *
   * So transporte: ID + body → makeRequest PUT (guardrail BE-003).
   * Logica (guards, markdownToHtml, formatacao) vive no slice.
   *
   * @param {number} id - ID do conhecimento
   * @param {object} body - campos a atualizar (apenas os informados)
   * @returns {Promise<{data, status, error}>}
   */
  async updateKnowledge(id, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/knowledges/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Busca detalhe de um conhecimento pelo ID.
   * GET /knowledges/{id}
   *
   * So transporte: endpoint → makeRequest (guardrail BE-003).
   * Logica (conversao HTML→Markdown, formatacao) vive no slice.
   *
   * @param {number} id - ID do conhecimento
   * @returns {Promise<{data, status, error}>}
   */
  async getKnowledge(id) {
    return await this.makeRequest(`/knowledges/${encodeURIComponent(id)}`);
  }

  /**
   * Arquiva (soft-delete) um conhecimento.
   * DELETE /knowledges/{id}
   *
   * So transporte: ID → makeRequest DELETE (guardrail BE-003).
   * Resposta de sucesso: 204 sem corpo.
   *
   * @param {number} id - ID do conhecimento a ser arquivado
   * @returns {Promise<{data, status, error}>}
   */
  async deleteKnowledge(id) {
    return await this.makeRequest(`/knowledges/${encodeURIComponent(id)}`, 'DELETE');
  }

  /**
   * Busca detalhe de uma pasta de conhecimento pelo ID.
   * GET /knowledge-folders/{id}
   *
   * So transporte: ID → makeRequest (guardrail BE-003).
   *
   * @param {number} id - ID da pasta de conhecimento
   * @returns {Promise<{data, status, error}>}
   */
  async getKnowledgeFolder(id) {
    return await this.makeRequest(`/knowledge-folders/${encodeURIComponent(id)}`);
  }

  /**
   * Cria uma nova pasta de conhecimento.
   * POST /knowledge-folders
   *
   * So transporte: body → makeRequest POST (guardrail BE-003).
   * Logica (campo obrigatorio, formatacao) vive no slice.
   *
   * @param {object} body - { title (obrigatorio), description?, icon?, tags? }
   * @returns {Promise<{data, status, error}>}
   */
  async createKnowledgeFolder(body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest('/knowledge-folders', 'POST', jsonData, headers);
  }

  /**
   * Atualiza parcialmente uma pasta de conhecimento existente.
   * PUT /knowledge-folders/{id}
   *
   * So transporte: ID + body → makeRequest PUT (guardrail BE-003).
   * Logica (guard de campo informado, formatacao) vive no slice.
   *
   * @param {number} id - ID da pasta de conhecimento
   * @param {object} body - campos a atualizar (apenas os informados: title, description, icon, tags)
   * @returns {Promise<{data, status, error}>}
   */
  async updateKnowledgeFolder(id, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/knowledge-folders/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Lista pastas de conhecimento com paginacao e busca.
   * GET /knowledge-folders
   *
   * So transporte: query params → makeRequest, com surfacing de x-total-items
   * → response.total (identico a listKnowledges — guardrail BE-003).
   *
   * @param {object} filters - { offset?, limit?, search? }
   * @returns {Promise<{data, status, total?, error}>}
   */
  async listKnowledgeFolders(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(filters.limit || 20, 200);
    const offset = Math.max(filters.offset || 1, 1);

    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.search) {
      params.append('search', filters.search);
    }

    const response = await this.makeRequest(`/knowledge-folders?${params.toString()}`);

    // Surface o total real (header X-Total-Items) para a listagem distinguir
    // "quantidade nesta pagina" de "total que satisfaz o filtro".
    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Relatório de avaliações de atendimento — chats.
   * GET /reports/feedbacks/chats
   *
   * Só transporte: query params → makeRequest (guardrail BE-003).
   * Lógica de negócio (comparação, deltas, formatação) vive no slice.
   *
   * @param {object} filters - { start_date, end_date, chats_list?, offset?, limit?,
   *                             responsible_ids?, department_ids?, technical_group_ids? }
   * @param {object} [requestOptions] - transporte extra (ex.: `{ signal }` para cancelar)
   * @returns {Promise<{data, status}|{error, status}>}
   */
  async getChatsFeedbackReport(filters = {}, requestOptions = {}) {
    const params = new URLSearchParams();

    if (filters.start_date != null) params.append('start_date', filters.start_date);
    if (filters.end_date != null) params.append('end_date', filters.end_date);
    if (filters.chats_list) params.append('chats_list', 'true');
    if (filters.offset != null) params.append('offset', filters.offset);
    if (filters.limit != null) params.append('limit', Math.min(filters.limit, 200));
    if (filters.responsible_ids != null) params.append('responsible_ids', filters.responsible_ids);
    if (filters.department_ids != null) params.append('department_ids', filters.department_ids);
    if (filters.technical_group_ids != null) params.append('technical_group_ids', filters.technical_group_ids);

    return await this.makeRequest(`/reports/feedbacks/chats?${params.toString()}`, 'GET', null, {}, { ...HEAVY_REPORT_REQUEST, ...requestOptions });
  }

  /**
   * Relatório de avaliações de atendimento — tickets.
   * GET /reports/feedbacks/tickets
   *
   * Só transporte: query params → makeRequest (guardrail BE-003).
   * Lógica de negócio (comparação, deltas, formatação) vive no slice.
   *
   * @param {object} filters - { start_date, end_date, tickets_list?, offset?, limit?,
   *                             responsible_ids?, desk_ids?, client_ids? }
   *   (department_ids/technical_group_ids sao de chats: a API de tickets da 400)
   * @param {object} [requestOptions] - transporte extra (ex.: `{ signal }` para cancelar)
   * @returns {Promise<{data, status}|{error, status}>}
   */
  async getTicketsFeedbackReport(filters = {}, requestOptions = {}) {
    const params = new URLSearchParams();

    if (filters.start_date != null) params.append('start_date', filters.start_date);
    if (filters.end_date != null) params.append('end_date', filters.end_date);
    if (filters.tickets_list) params.append('tickets_list', 'true');
    if (filters.offset != null) params.append('offset', filters.offset);
    if (filters.limit != null) params.append('limit', Math.min(filters.limit, 200));
    if (filters.responsible_ids != null) params.append('responsible_ids', filters.responsible_ids);
    if (filters.desk_ids != null) params.append('desk_ids', filters.desk_ids);
    if (filters.client_ids != null) params.append('client_ids', filters.client_ids);

    return await this.makeRequest(`/reports/feedbacks/tickets?${params.toString()}`, 'GET', null, {}, { ...HEAVY_REPORT_REQUEST, ...requestOptions });
  }

  /**
   * Saúde da carteira de clientes.
   * GET /reports/clients/health
   *
   * Só transporte: query params → makeRequest (guardrail BE-003).
   *
   * @param {object} filters - { start_date?, end_date?, client_ids?, offset?, limit?, sort?, compare? }
   * @returns {Promise<{data, status}|{error, status}>}
   */
  async getClientsHealthReport(filters = {}) {
    const params = new URLSearchParams();

    for (const key of ['start_date', 'end_date', 'client_ids', 'offset', 'limit', 'sort']) {
      if (filters[key] != null) params.append(key, filters[key]);
    }
    if (filters.compare != null) params.append('compare', filters.compare ? 'true' : 'false');

    const query = params.toString();
    const suffix = query ? '?' + query : '';
    // Relatorio pesado (compare dobra o periodo calculado): uma tentativa so, ate 50s (HEAVY_REPORT_REQUEST),
    // dentro dos 65s da Lambda. O padrao (15s + retry em timeout) estourava o prazo da funcao.
    return await this.makeRequest(`/reports/clients/health${suffix}`, 'GET', null, {}, HEAVY_REPORT_REQUEST);
  }

  // ---------------------------------------------------------------------------
  // Equipments / Recursos
  // ---------------------------------------------------------------------------

  /**
   * Lista equipamentos/recursos da organizacao com paginacao.
   * GET /equipments
   *
   * Filtros opcionais: client_id, include_manufacturer (bool), include_system (bool),
   * include_technical_info (bool — inventario de hardware: processor, memory, disks, etc.)
   * + paginacao offset/limit (default 20, max 200).
   * Anexa response.total via header X-Total-Items (padrao listTickets).
   *
   * @param {object} filters
   */
  async listEquipments(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    const offset = Math.max(1, parseInt(filters.offset) || 1);

    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.client_id != null) params.append('client_id', filters.client_id);
    if (filters.include_manufacturer) params.append('include_manufacturer', 'true');
    if (filters.include_system) params.append('include_system', 'true');
    if (filters.include_technical_info) params.append('include_technical_info', 'true');

    const response = await this.makeRequest(`/equipments?${params.toString()}`);

    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Busca um equipamento/recurso especifico pelo ID.
   * GET /equipments/{id}
   *
   * @param {number|string} equipmentId - ID do recurso
   * @param {object} options - { showEntities (boolean) }
   */
  async getEquipment(equipmentId, options = {}) {
    const params = new URLSearchParams();
    if (options.showEntities) params.append('show_entities', 'true');
    const qs = params.toString() ? `?${params.toString()}` : '';
    return await this.makeRequest(`/equipments/${encodeURIComponent(equipmentId)}${qs}`);
  }

  /**
   * Cria um novo equipamento/recurso.
   * POST /equipments
   *
   * @param {object} body - { name, client_id, equipment_type_id, equipment_group_id?,
   *                          acquisition_date?, warranty_date? }
   */
  async createEquipment(body) {
    return await this.makeRequest('/equipments', 'POST', body);
  }

  /**
   * Atualiza um equipamento/recurso existente.
   * PUT /equipments/{id}
   *
   * @param {number|string} equipmentId
   * @param {object} body - campos opcionais a atualizar
   */
  async updateEquipment(equipmentId, body) {
    return await this.makeRequest(`/equipments/${equipmentId}`, 'PUT', body);
  }

  /**
   * Lista softwares instalados em um equipamento (via agente).
   * GET /equipments/{id}/softwares
   *
   * Nao aceita offset/limit — retorna 400 se enviados (validado contra API real).
   *
   * @param {number|string} equipmentId
   */
  async listEquipmentSoftwares(equipmentId) {
    return await this.makeRequest(`/equipments/${equipmentId}/softwares`);
  }

  /**
   * Lista grupos de equipamentos com paginacao.
   * GET /equipment-groups
   *
   * Filtro opcional: client_id.
   * Anexa response.total via header X-Total-Items.
   *
   * @param {object} filters
   */
  async listEquipmentGroups(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    const offset = Math.max(1, parseInt(filters.offset) || 1);

    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.client_id != null) params.append('client_id', filters.client_id);

    const response = await this.makeRequest(`/equipment-groups?${params.toString()}`);

    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Lista tipos de equipamentos com paginacao.
   * GET /equipment-types
   *
   * Filtro opcional: name (contains, case-insensitive, validado contra API real).
   * Anexa response.total via header X-Total-Items.
   *
   * @param {object} filters
   */
  async listEquipmentTypes(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    const offset = Math.max(1, parseInt(filters.offset) || 1);

    params.append('limit', limit);
    params.append('offset', offset);

    if (filters.name != null) params.append('name', filters.name);

    const response = await this.makeRequest(`/equipment-types?${params.toString()}`);

    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  // ---------------------------------------------------------------------------
  // Pre-Tickets
  // ---------------------------------------------------------------------------

  /**
   * Lista pré-tickets da organização com paginação.
   * GET /pre-tickets
   *
   * Filtros opcionais: archived (bool), client_id, created_after, created_before,
   * include_description (bool), pre_tickets_box_id, requestor_email, title + paginação offset/limit (default 20, max 200).
   * Anexa response.total via header X-Total-Items.
   *
   * @param {object} filters
   */
  async listPreTickets(filters = {}) {
    const params = new URLSearchParams();

    const limit = Math.min(200, Math.max(1, parseInt(filters.limit) || 20));
    const offset = Math.max(1, parseInt(filters.offset) || 1);

    params.append('limit', limit);
    params.append('offset', offset);

    for (const key of ['archived', 'include_description']) {
      if (filters[key] != null) params.append(key, filters[key] ? 'true' : 'false');
    }
    for (const key of ['client_id', 'created_after', 'created_before', 'pre_tickets_box_id', 'requestor_email', 'title']) {
      if (filters[key] != null) params.append(key, filters[key]);
    }

    const response = await this.makeRequest(`/pre-tickets?${params.toString()}`);

    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }

    return response;
  }

  /**
   * Cria um novo pré-ticket via multipart/form-data.
   * POST /pre-tickets
   *
   * Aceita arquivos em base64 (objeto { content, filename }) via data.files (opcional).
   * Sempre multipart — o endpoint exige multipart/form-data mesmo sem anexos.
   *
   * @param {object} data - { title, description, requestor_name, requestor_email,
   *                          requestor_telephone, requestor_ramal?, requestor_country?,
   *                          client_id?, files? }
   */
  /**
   * Lista templates Gupshup da organização.
   * GET /templates/gupshup
   *
   * Guardrail BE-003: só transporte — querystring → makeRequest.
   * Lógica de negócio (formatação, filtros client-side) fica no slice.
   *
   * @param {object} filters - { offset, limit, integration_id }
   */
  /**
   * Anexa response.total a partir do header X-Total-Items (padrao listTickets).
   * Só transporte — não altera error/data. Retorna o mesmo response.
   */
  _attachTotalItems(response) {
    if (response && !response.error && response.headers) {
      const totalHeader = response.headers['x-total-items'] ?? response.headers['X-Total-Items'];
      const total = parseInt(totalHeader, 10);
      if (!Number.isNaN(total)) response.total = total;
    }
    return response;
  }

  /**
   * Monta a querystring de paginacao comum aos endpoints de templates
   * (limit clampado 1..200, offset >= 1, integration_id opcional). Só transporte.
   */
  _templateListParams(filters = {}) {
    const params = new URLSearchParams();
    params.append('limit', Math.min(200, Math.max(1, parseInt(filters.limit) || 20)));
    params.append('offset', Math.max(1, parseInt(filters.offset) || 1));
    if (filters.integration_id != null) params.append('integration_id', filters.integration_id);
    return params;
  }

  async listGupshupTemplates(filters = {}) {
    const params = this._templateListParams(filters);
    const response = await this.makeRequest(`/templates/gupshup?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista templates WhatsApp Cloud da organização.
   * GET /templates/whatsapp_cloud
   *
   * Guardrail BE-003: só transporte — querystring → makeRequest.
   * Lógica de negócio (formatação, filtros client-side) fica no slice.
   *
   * @param {object} filters - { offset, limit, integration_id, status }
   */
  async listWhatsappCloudTemplates(filters = {}) {
    const params = this._templateListParams(filters);
    if (filters.status != null) params.append('status', filters.status);
    const response = await this.makeRequest(`/templates/whatsapp_cloud?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Lista apontamentos globais com filtros server-side.
   * GET /appointments
   *
   * Guardrail BE-003: só transporte — querystring → makeRequest.
   * Lógica de negócio (agregação, resolução de nomes) fica no slice.
   *
   * @param {object} filters - { user_ids, desk_ids, client_ids, contract_ids, contract_group_ids, start_date, end_date, include_valorization, offset, limit }
   *   user_ids: CSV de IDs (máx 15, clampado pelo slice via capIds)
   *   desk_ids: CSV de IDs (máx 15, clampado pelo slice via capIds)
   *   start_date: YYYY-MM-DD (obrigatório)
   *   end_date: YYYY-MM-DD (obrigatório)
   *   include_valorization: boolean (opt-in)
   *   offset: nº da página (min 1, default 1)
   *   limit: itens/pág (default 20, max 200)
   * @param {object} [requestOptions] - repassado ao HttpClient (ex.: o relatório
   *   paginado limita `timeout`/`maxRetries` ao prazo da Lambda)
   */
  async listAppointmentsGlobal(filters = {}, requestOptions = {}) {
    const params = new URLSearchParams();

    params.append('offset', Math.max(1, parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, parseInt(filters.limit) || 20)));

    if (filters.start_date) params.append('start_date', filters.start_date);
    if (filters.end_date) params.append('end_date', filters.end_date);
    if (filters.user_ids) params.append('user_ids', filters.user_ids);
    if (filters.desk_ids) params.append('desk_ids', filters.desk_ids);
    if (filters.client_ids) params.append('client_ids', filters.client_ids);
    if (filters.contract_ids) params.append('contract_ids', filters.contract_ids);
    if (filters.contract_group_ids) params.append('contract_group_ids', filters.contract_group_ids);
    if (filters.include_valorization === true) params.append('include_valorization', 'true');

    const response = await this.makeRequest(`/appointments?${params.toString()}`, 'GET', null, {}, requestOptions);
    return this._attachTotalItems(response);
  }

  async createPreTicket(data) {
    try {
      const processed = this._processAttachments(data.files, MAX_BASE64_BYTES_25MB, '25MB');
      if (processed.error) return processed;

      const fieldNames = [
        'title',
        'description',
        'requestor_name',
        'requestor_email',
        'requestor_telephone',
        'requestor_ramal',
        'requestor_country',
        'client_id',
        'requestor_id'
      ];

      const fields = [];
      for (const name of fieldNames) {
        if (data[name] != null) fields.push({ name, value: String(data[name]) });
      }

      const { buffer, headers } = this._buildMultipart({
        fields,
        files: processed.processedFiles
      });

      return await this.makeRequestBinary('/pre-tickets', 'POST', buffer, headers);

    } catch (error) {
      return { error: `Erro interno ao criar pré-ticket: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  // ─── Endereços de cliente ────────────────────────────────────────────────

  /**
   * Lista enderecos de um cliente.
   * GET /clients/{client_id}/addresses
   *
   * @param {number|string} clientId
   * @param {object} options - { offset, limit }
   */
  async getClientAddresses(clientId, options = {}) {
    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(options.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(options.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/addresses?${params.toString()}`);
  }

  /**
   * Retorna um endereco especifico de um cliente.
   * GET /clients/{client_id}/addresses/{id}
   *
   * @param {number|string} clientId
   * @param {number|string} id
   */
  async getClientAddress(clientId, id) {
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/addresses/${encodeURIComponent(id)}`);
  }

  /**
   * Cria um endereco para um cliente.
   * POST /clients/{client_id}/addresses
   *
   * @param {number|string} clientId
   * @param {object} body - { address: { cep, city, neighborhood, number, state, street, complement? } }
   */
  async createClientAddress(clientId, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/addresses`, 'POST', jsonData, headers);
  }

  /**
   * Atualiza um endereco de um cliente (parcial).
   * PUT /clients/{client_id}/addresses/{id}
   *
   * @param {number|string} clientId
   * @param {number|string} id
   * @param {object} body - { address: { ...campos parciais } }
   */
  async updateClientAddress(clientId, id, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/addresses/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Remove um endereco de um cliente.
   * DELETE /clients/{client_id}/addresses/{id}
   *
   * @param {number|string} clientId
   * @param {number|string} id
   */
  async deleteClientAddress(clientId, id) {
    try {
      const response = await this.makeRequest(
        `/clients/${encodeURIComponent(clientId)}/addresses/${encodeURIComponent(id)}`,
        'DELETE'
      );
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }
      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar endereço: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  // ─── Contatos de cliente ─────────────────────────────────────────────────

  /**
   * Lista contatos de um cliente.
   * GET /clients/{client_id}/contacts
   *
   * @param {number|string} clientId
   * @param {object} options - { offset, limit }
   */
  async getClientContacts(clientId, options = {}) {
    const params = new URLSearchParams();
    const offset = Math.max(1, parseInt(options.offset) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(options.limit) || 20));
    params.append('offset', offset);
    params.append('limit', limit);
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/contacts?${params.toString()}`);
  }

  /**
   * Retorna um contato especifico de um cliente.
   * GET /clients/{client_id}/contacts/{id}
   *
   * @param {number|string} clientId
   * @param {number|string} id
   */
  async getClientContact(clientId, id) {
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/contacts/${encodeURIComponent(id)}`);
  }

  /**
   * Cria um contato para um cliente.
   * POST /clients/{client_id}/contacts
   *
   * @param {number|string} clientId
   * @param {object} body - { contact: { use, number, owner, email, country? } }
   */
  async createClientContact(clientId, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/contacts`, 'POST', jsonData, headers);
  }

  /**
   * Atualiza um contato de um cliente (parcial).
   * PUT /clients/{client_id}/contacts/{id}
   *
   * @param {number|string} clientId
   * @param {number|string} id
   * @param {object} body - { contact: { ...campos parciais } }
   */
  async updateClientContact(clientId, id, body) {
    const jsonData = JSON.stringify(body);
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(jsonData)
    };
    return await this.makeRequest(`/clients/${encodeURIComponent(clientId)}/contacts/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Remove um contato de um cliente.
   * DELETE /clients/{client_id}/contacts/{id}
   *
   * @param {number|string} clientId
   * @param {number|string} id
   */
  async deleteClientContact(clientId, id) {
    try {
      const response = await this.makeRequest(
        `/clients/${encodeURIComponent(clientId)}/contacts/${encodeURIComponent(id)}`,
        'DELETE'
      );
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }
      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar contato: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  // ─── Services Catalogs ────────────────────────────────────────────────────

  /**
   * Lista catálogos de serviços da organização.
   * GET /services-catalogs
   * Guardrail BE-003: só transporte.
   *
   * @param {object} filters - { name, offset, limit }
   */
  async listServicesCatalogs(filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, parseInt(filters.limit) || 20)));
    if (filters.name != null && filters.name !== '') params.append('name', filters.name);
    const response = await this.makeRequest(`/services-catalogs?${params.toString()}`);
    return this._attachTotalItems(response);
  }

  /**
   * Cria um catálogo de serviços.
   * POST /services-catalogs
   * Guardrail BE-003: só transporte.
   *
   * @param {object} body - { services_catalog: { name } }
   */
  async createServicesCatalog(body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest('/services-catalogs', 'POST', jsonData, headers);
  }

  /**
   * Atualiza um catálogo de serviços.
   * PUT /services-catalogs/{id}
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} id
   * @param {object} body - { services_catalog: { name } }
   */
  async updateServicesCatalog(id, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(`/services-catalogs/${encodeURIComponent(id)}`, 'PUT', jsonData, headers);
  }

  /**
   * Remove um catálogo de serviços (soft delete).
   * DELETE /services-catalogs/{id}
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} id
   */
  async deleteServicesCatalog(id) {
    try {
      const response = await this.makeRequest(`/services-catalogs/${encodeURIComponent(id)}`, 'DELETE');
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }
      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar catálogo: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Lista áreas de um catálogo de serviços.
   * GET /services-catalogs/{services_catalog_id}/areas
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} catalogId
   * @param {object} filters - { name, offset, limit }
   */
  async listServicesCatalogAreas(catalogId, filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, parseInt(filters.limit) || 20)));
    if (filters.name != null && filters.name !== '') params.append('name', filters.name);
    const response = await this.makeRequest(
      `/services-catalogs/${encodeURIComponent(catalogId)}/areas?${params.toString()}`
    );
    return this._attachTotalItems(response);
  }

  /**
   * Cria uma área em um catálogo de serviços.
   * POST /services-catalogs/{services_catalog_id}/areas
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} catalogId
   * @param {object} body - { area: { name } }
   */
  async createServicesCatalogArea(catalogId, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(
      `/services-catalogs/${encodeURIComponent(catalogId)}/areas`, 'POST', jsonData, headers
    );
  }

  /**
   * Atualiza uma área de um catálogo de serviços.
   * PUT /services-catalogs/{services_catalog_id}/areas/{id}
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} catalogId
   * @param {number|string} id
   * @param {object} body - { area: { name } }
   */
  async updateServicesCatalogArea(catalogId, id, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(
      `/services-catalogs/${encodeURIComponent(catalogId)}/areas/${encodeURIComponent(id)}`,
      'PUT', jsonData, headers
    );
  }

  /**
   * Remove uma área de um catálogo de serviços (soft delete).
   * DELETE /services-catalogs/{services_catalog_id}/areas/{id}
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} catalogId
   * @param {number|string} id
   */
  async deleteServicesCatalogArea(catalogId, id) {
    try {
      const response = await this.makeRequest(
        `/services-catalogs/${encodeURIComponent(catalogId)}/areas/${encodeURIComponent(id)}`, 'DELETE'
      );
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }
      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar área: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }

  /**
   * Lista itens de uma área de catálogo de serviços.
   * GET /services-catalogs-areas/{services_catalogs_area_id}/items
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} areaId
   * @param {object} filters - { name, offset, limit }
   */
  async listServicesCatalogItems(areaId, filters = {}) {
    const params = new URLSearchParams();
    params.append('offset', Math.max(1, parseInt(filters.offset) || 1));
    params.append('limit', Math.min(200, Math.max(1, parseInt(filters.limit) || 20)));
    if (filters.name != null && filters.name !== '') params.append('name', filters.name);
    const response = await this.makeRequest(
      `/services-catalogs-areas/${encodeURIComponent(areaId)}/items?${params.toString()}`
    );
    return this._attachTotalItems(response);
  }

  /**
   * Cria um item em uma área de catálogo de serviços.
   * POST /services-catalogs-areas/{services_catalogs_area_id}/items
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} areaId
   * @param {object} body - { item: { name, start_time, end_time } }
   */
  async createServicesCatalogItem(areaId, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(
      `/services-catalogs-areas/${encodeURIComponent(areaId)}/items`, 'POST', jsonData, headers
    );
  }

  /**
   * Atualiza um item de uma área de catálogo de serviços.
   * PUT /services-catalogs-areas/{services_catalogs_area_id}/items/{id}
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} areaId
   * @param {number|string} id
   * @param {object} body - { item: { name?, start_time?, end_time? } }
   */
  async updateServicesCatalogItem(areaId, id, body) {
    const jsonData = JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(jsonData) };
    return await this.makeRequest(
      `/services-catalogs-areas/${encodeURIComponent(areaId)}/items/${encodeURIComponent(id)}`,
      'PUT', jsonData, headers
    );
  }

  /**
   * Remove um item de uma área de catálogo de serviços (soft delete).
   * DELETE /services-catalogs-areas/{services_catalogs_area_id}/items/{id}
   * Guardrail BE-003: só transporte.
   *
   * @param {number|string} areaId
   * @param {number|string} id
   */
  async deleteServicesCatalogItem(areaId, id) {
    try {
      const response = await this.makeRequest(
        `/services-catalogs-areas/${encodeURIComponent(areaId)}/items/${encodeURIComponent(id)}`, 'DELETE'
      );
      if (response.status === 204 || (!response.error && response.data == null)) {
        return { data: null, status: 204 };
      }
      return response;
    } catch (error) {
      return { error: `Erro interno ao deletar item: ${error.message}`, status: 'INTERNAL_ERROR' };
    }
  }
}

module.exports = TiFluxAPI;
