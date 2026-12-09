const https = require('https');
const http = require('http');
const { URL } = require('url');
const FormData = require('form-data');
const { APIError, TimeoutError, NetworkError, AbortedError } = require('../../utils/errors');

/**
 * HttpClient robusto com retry, timeout, interceptors e suporte a multipart
 *
 * Features:
 * - Retry automático com backoff exponencial
 * - Timeout configurável por requisição (`timeout` = ociosidade do socket; com
 *   `hardTimeout: true` vira também prazo total da requisição)
 * - Cancelamento por `signal` (AbortSignal) — rejeita com AbortedError, sem retry
 * - Orçamento de retentativas (`retryBudgetMs`, opt-in): não inicia nova tentativa se
 *   (decorrido desde a 1a + backoff + timeout da tentativa) passar do orçamento
 * - Request/Response interceptors
 * - Suporte completo a multipart/form-data
 * - Headers customizáveis
 * - Error handling inteligente
 */
class HttpClient {
  constructor(config = {}, container = null) {
    this.config = {
      timeout: 30000,
      maxRetries: 3,
      retryDelay: 1000,
      retryMultiplier: 2,
      retryCondition: this._defaultRetryCondition,
      ...config
    };

    this.container = container;
    this.logger = config.logger || container?.resolve('logger') || this._createSilentLogger();

    // Interceptors
    this.requestInterceptors = [];
    this.responseInterceptors = [];

    // Default headers — o User-Agent NAO e definido aqui de proposito. O ponto
    // canonico e TiFluxAPI.makeRequest/makeRequestBinary: todo trafego para a
    // API v2 passa por la e injeta o header por-request, que vence o merge com
    // defaultHeaders. Centralizar num so lugar evita divergencia silenciosa.
    // Ver spec 2026-04-24-telemetria-user-agent-dinamico. Callers que precisem
    // de um User-Agent proprio ainda podem fornece-lo via config.defaultHeaders.
    this.defaultHeaders = {
      'Accept': 'application/json',
      ...config.defaultHeaders
    };
  }

  /**
   * Adiciona interceptor de requisição
   */
  addRequestInterceptor(interceptor) {
    this.requestInterceptors.push(interceptor);
    return this;
  }

  /**
   * Adiciona interceptor de resposta
   */
  addResponseInterceptor(interceptor) {
    this.responseInterceptors.push(interceptor);
    return this;
  }

  /**
   * GET request
   */
  async get(url, options = {}) {
    return this.request({
      method: 'GET',
      url,
      ...options
    });
  }

  /**
   * POST request
   */
  async post(url, data = null, options = {}) {
    return this.request({
      method: 'POST',
      url,
      data,
      ...options
    });
  }

  /**
   * PUT request
   */
  async put(url, data = null, options = {}) {
    return this.request({
      method: 'PUT',
      url,
      data,
      ...options
    });
  }

  /**
   * DELETE request
   */
  async delete(url, options = {}) {
    return this.request({
      method: 'DELETE',
      url,
      ...options
    });
  }

  /**
   * Request principal com retry automático
   */
  async request(options) {
    const requestId = Math.random().toString(36).substring(7);
    const timer = this.logger.startTimer?.(`http_request_${requestId}`);

    let lastError;
    const maxRetries = options.maxRetries ?? this.config.maxRetries;
    const startedAt = this._now();

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        if (options.signal?.aborted) throw new AbortedError('Request aborted');

        this.logger.debug?.(`HTTP Request attempt ${attempt + 1}/${maxRetries + 1}`, {
          requestId,
          method: options.method,
          url: options.url,
          attempt: attempt + 1
        });

        const response = await this._executeRequest(options, requestId);

        timer?.();
        this.logger.info?.(`HTTP Request successful`, {
          requestId,
          method: options.method,
          url: options.url,
          status: response.statusCode,
          attempt: attempt + 1
        });

        return response;

      } catch (error) {
        lastError = error;

        // Não tenta retry se não deve (cancelamento pelo chamador nunca retenta)
        const retryCondition = options.retryCondition ?? this.config.retryCondition;
        if (attempt >= maxRetries || error instanceof AbortedError || !retryCondition(error, attempt)) {
          break;
        }

        // Calcula delay para próxima tentativa
        const retryDelay = this._calculateRetryDelay(attempt, options);

        if (this._exceedsRetryBudget(startedAt, retryDelay, options)) {
          this.logger.warn?.('HTTP Request retry skipped: retry budget exhausted', {
            requestId,
            method: options.method,
            url: options.url,
            attempt: attempt + 1,
            error: error.message,
            elapsedMs: this._now() - startedAt
          });
          break;
        }

        this.logger.warn?.(`HTTP Request failed, retrying in ${retryDelay}ms`, {
          requestId,
          method: options.method,
          url: options.url,
          attempt: attempt + 1,
          error: error.message,
          retryIn: retryDelay
        });

        await this._delay(retryDelay);
      }
    }

    timer?.();
    this.logger.error?.(`HTTP Request failed after ${maxRetries + 1} attempts`, {
      requestId,
      method: options.method,
      url: options.url,
      error: lastError.message
    });

    throw lastError;
  }

  /**
   * Executa uma requisição HTTP
   */
  async _executeRequest(options, requestId) {
    // Aplica interceptors de requisição
    let processedOptions = { ...options };
    for (const interceptor of this.requestInterceptors) {
      processedOptions = await interceptor(processedOptions);
    }

    const urlObj = new URL(processedOptions.url);
    const isHttps = urlObj.protocol === 'https:';
    const httpModule = isHttps ? https : http;

    const requestOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: processedOptions.method,
      headers: {
        ...this.defaultHeaders,
        ...processedOptions.headers
      },
      timeout: processedOptions.timeout ?? this.config.timeout
    };

    // Prepara body da requisição
    let requestBody = null;
    if (processedOptions.data) {
      if (processedOptions.data instanceof FormData) {
        // FormData - multipart
        requestBody = processedOptions.data;
        Object.assign(requestOptions.headers, processedOptions.data.getHeaders());
      } else if (Buffer.isBuffer(processedOptions.data)) {
        // Buffer binário (ex: multipart construído manualmente via _buildMultipart)
        // Content-Type e Content-Length já foram definidos pelo caller nos headers
        requestBody = processedOptions.data;
      } else if (typeof processedOptions.data === 'object') {
        // JSON
        this.logger.debug?.('HTTP Client: Preparing JSON body', {
          requestId,
          dataKeys: Object.keys(processedOptions.data),
          dataValues: JSON.stringify(processedOptions.data)
        });
        requestBody = JSON.stringify(processedOptions.data);
        requestOptions.headers['Content-Type'] = 'application/json';
        requestOptions.headers['Content-Length'] = Buffer.byteLength(requestBody);
      } else {
        // String
        requestBody = processedOptions.data;
        requestOptions.headers['Content-Length'] = Buffer.byteLength(requestBody);
      }
    }

    return new Promise((resolvePromise, rejectPromise) => {
      const { signal, hardTimeout } = processedOptions;
      let deadlineTimer = null;
      let onAbort = null;
      // Limpa o prazo total e o listener do signal em qualquer desfecho: nada fica
      // pendurado depois que a requisição termina (Lambda congela o container).
      const cleanup = () => {
        if (deadlineTimer) clearTimeout(deadlineTimer);
        if (onAbort) signal.removeEventListener('abort', onAbort);
      };
      const resolve = (value) => { cleanup(); resolvePromise(value); };
      const reject = (error) => { cleanup(); rejectPromise(error); };

      if (signal?.aborted) {
        reject(new AbortedError('Request aborted'));
        return;
      }

      const request = httpModule.request(requestOptions, async (response) => {
        try {
          const rawBuffer = await this._collectResponseData(response, { raw: true });
          // `responseType: 'buffer'` (ex.: PDF) devolve o Buffer cru em 2xx — decodificar
          // como UTF-8 corromperia o binario. Erro (>= 400) continua como texto/JSON.
          const wantsBuffer = processedOptions.responseType === 'buffer' && response.statusCode < 400;
          const responseData = wantsBuffer ? rawBuffer : rawBuffer.toString('utf8');

          const responseObj = {
            statusCode: response.statusCode,
            statusMessage: response.statusMessage,
            headers: response.headers,
            data: responseData,
            rawData: responseData,
            request: {
              method: processedOptions.method,
              url: processedOptions.url,
              headers: requestOptions.headers
            }
          };

          // Tenta parsear JSON se content-type for application/json
          const contentType = response.headers['content-type'] || '';
          if (!wantsBuffer && contentType.includes('application/json') && responseData) {
            try {
              responseObj.data = JSON.parse(responseData);
            } catch (parseError) {
              this.logger.warn?.(`Failed to parse JSON response`, {
                requestId,
                error: parseError.message,
                contentType,
                responseLength: responseData.length
              });
            }
          }

          // Aplica interceptors de resposta
          let processedResponse = responseObj;
          for (const interceptor of this.responseInterceptors) {
            processedResponse = await interceptor(processedResponse);
          }

          // Verifica se é erro HTTP
          if (response.statusCode >= 400) {
            const apiError = new APIError(
              `HTTP ${response.statusCode}: ${response.statusMessage}`,
              response.statusCode,
              processedResponse.data
            );
            apiError.response = processedResponse;
            reject(apiError);
            return;
          }

          resolve(processedResponse);

        } catch (error) {
          reject(error);
        }
      });

      // Error handlers
      request.on('error', (error) => {
        reject(new NetworkError(`Network error: ${error.message}`, error));
      });

      request.on('timeout', () => {
        request.destroy();
        reject(new TimeoutError(`Request timeout after ${requestOptions.timeout}ms`));
      });

      // O `timeout` do http.request é por ociosidade do socket: uma resposta que chega
      // aos poucos reinicia o relógio. Com `hardTimeout`, o mesmo valor também é o prazo
      // total (opt-in: uploads grandes continuam só com o timeout de ociosidade).
      if (hardTimeout && requestOptions.timeout > 0) {
        deadlineTimer = setTimeout(() => {
          request.destroy();
          reject(new TimeoutError(`Request timeout after ${requestOptions.timeout}ms`));
        }, requestOptions.timeout);
      }

      if (signal) {
        onAbort = () => {
          request.destroy();
          reject(new AbortedError('Request aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
      }

      // Envia body se existir
      if (requestBody) {
        if (requestBody instanceof FormData) {
          requestBody.pipe(request);
        } else {
          request.write(requestBody);
          request.end();
        }
      } else {
        request.end();
      }
    });
  }

  /**
   * Coleta dados da resposta
   */
  _collectResponseData(response, { raw = false } = {}) {
    return new Promise((resolve, reject) => {
      // Acumula os Buffers e decodifica uma vez no fim: `data += chunk` decodificava
      // cada chunk isolado e partia caracteres UTF-8 multibyte na fronteira ("d��vida").
      const chunks = [];

      response.on('data', (chunk) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      });

      response.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve(raw ? body : body.toString('utf8'));
      });

      response.on('error', (error) => {
        reject(new NetworkError(`Response error: ${error.message}`, error));
      });
    });
  }

  /**
   * Condição de retry padrão
   */
  _defaultRetryCondition(error, attempt) {
    // Retry em errors de rede
    if (error instanceof NetworkError || error instanceof TimeoutError) {
      return true;
    }

    // Retry em alguns códigos HTTP específicos
    if (error instanceof APIError) {
      const retryStatusCodes = [429, 500, 502, 503, 504];
      return retryStatusCodes.includes(error.statusCode);
    }

    return false;
  }

  /**
   * Calcula delay para retry com backoff exponencial
   */
  _calculateRetryDelay(attempt, options) {
    const baseDelay = options.retryDelay ?? this.config.retryDelay;
    const multiplier = options.retryMultiplier ?? this.config.retryMultiplier;

    return Math.min(baseDelay * Math.pow(multiplier, attempt), 30000); // Max 30s
  }

  /**
   * Orçamento total de retentativas (`retryBudgetMs`, por request ou config). Nova
   * tentativa só começa se, no pior caso (backoff + timeout inteiro da tentativa),
   * terminar dentro do orçamento contado desde a 1a tentativa. Falha rápida
   * (429/5xx/rede) cabe e retenta; timeout repetido não. Nunca encurta uma
   * tentativa em curso. Sem orçamento (null/undefined/<= 0) → comportamento antigo.
   */
  _exceedsRetryBudget(startedAt, retryDelay, options) {
    const budget = options.retryBudgetMs ?? this.config.retryBudgetMs;
    if (typeof budget !== 'number' || budget <= 0) return false;
    const attemptTimeout = options.timeout ?? this.config.timeout;
    return this._now() - startedAt + retryDelay + attemptTimeout > budget;
  }

  _now() {
    return Date.now();
  }

  /**
   * Delay assíncrono
   */
  _delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Cria FormData para upload de arquivos
   */
  createFormData() {
    return new FormData();
  }

  /**
   * Helper para adicionar arquivo ao FormData
   */
  addFileToFormData(formData, fieldName, filePath, filename = null) {
    const fs = require('fs');
    const path = require('path');

    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }

    const actualFilename = filename || path.basename(filePath);
    formData.append(fieldName, fs.createReadStream(filePath), actualFilename);

    return formData;
  }

  /**
   * Configuração atual do cliente
   */
  getConfig() {
    return { ...this.config };
  }

  /**
   * Atualiza configuração
   */
  updateConfig(newConfig) {
    this.config = { ...this.config, ...newConfig };
    return this;
  }

  _createSilentLogger() {
    const noop = () => {};
    return { error: noop, warn: noop, info: noop, debug: noop };
  }
}

module.exports = HttpClient;