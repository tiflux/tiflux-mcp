/**
 * Slice: send_message — envia mensagem (livre ou modelo HSM) por WhatsApp.
 *
 * Se ja existe chat nao finalizado com o numero na mesma integracao, a API usa esse
 * chat (nao abre outro). `chat_flux_id` (opcional) poe o chat numa etapa do chatbot,
 * sem atendente; o ID nao e descobrivel pela API e muda a cada publicacao do chatbot.
 *
 * Endpoint: POST /chats/send_message (via api.sendChatMessage).
 * Obrigatórios pela API: number, integration_id. Exige também ao menos um de message/template_id.
 * NÃO converte Markdown->HTML em `message`: WhatsApp é texto plano com marcação própria
 * (asterisco para negrito, underscore para itálico); HTML apareceria literal. Sucesso: 201.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { requireIntField, parseIntStrict, ValidationError } = require('../_shared/validators');
const { chatWriteApiError } = require('./chatWriteErrors');

const schema = {
  name: 'send_message',
  description: `Enviar uma mensagem por WhatsApp pelo TiFlux. Se já existe um chat aberto com o número na mesma integração, a mensagem vai para esse chat (não abre outro); com chat_flux_id, esse chat sai do atendente e volta ao chatbot. Sem chat aberto, o envio cria o chat. Use para mensagem livre (message) OU modelo HSM/modelo de chat (template_id), nunca os dois juntos.

Obrigatorios: number (telefone destino) e integration_id (integracao WhatsApp; tipos aceitos: gupshup, whatsapp_cloud; IDs em list_integrations). Por padrao o numero e validado como brasileiro — para outro pais informe country_code (ISO 3166-1 alpha-2, ex.: US).

**message e texto plano (NAO Markdown/HTML):** o WhatsApp usa marcacao propria (*negrito*, _italico_); nao envie HTML, apareceria literal.

Para HSM com variaveis use parameters (corpo) e header_parameters (cabecalho, apenas whatsapp_cloud). archive=true cria e manda direto para encerrados.`,
  inputSchema: {
    type: 'object',
    properties: {
      number: {
        type: 'number',
        description: 'Telefone de destino. BR por padrão; outro país exige country_code.'
      },
      integration_id: {
        type: 'number',
        description: 'ID da integração WhatsApp. Tipos aceitos: gupshup, whatsapp_cloud.'
      },
      message: {
        type: 'string',
        description: 'Mensagem livre (texto plano). Use message OU template_id, não ambos. NÃO use Markdown/HTML — o WhatsApp usa marcação própria (*negrito*, _itálico_).'
      },
      template_id: {
        type: 'number',
        description: 'ID do modelo HSM / modelo de chat. Use parameters/header_parameters para as variáveis.'
      },
      country_code: {
        type: 'string',
        description: 'Código de país ISO 3166-1 alpha-2 (ex.: US). Default BR.'
      },
      name: {
        type: 'string',
        description: 'Nome do solicitante (opcional).'
      },
      department_id: {
        type: 'number',
        description: 'Vincula o chat criado a um departamento (opcional).'
      },
      ticket_number: {
        type: 'number',
        description: 'Vincula o chat criado a um ticket (opcional). Exige client_id: a API só vincula o ticket quando o chat tem um cliente associado. Condições do vínculo: ticket aberto, do mesmo cliente informado em client_id, numa mesa em que o usuário autenticado pode abrir ticket — caso contrário a API ignora o vínculo silenciosamente.'
      },
      client_id: {
        type: 'number',
        description: 'Vincula o chat criado a um cliente (opcional).'
      },
      parameters: {
        type: 'array',
        items: { type: 'string' },
        description: 'Valores das variáveis do corpo do modelo HSM (template_id).'
      },
      header_parameters: {
        type: 'array',
        items: { type: 'string' },
        description: 'Valores das variáveis de cabeçalho do HSM — apenas whatsapp_cloud.'
      },
      archive: {
        type: 'boolean',
        description: 'Default false. true = cria e envia direto para encerrados.'
      },
      chat_flux_id: {
        type: 'number',
        description: 'ID da etapa do chatbot em que o chat fica após o envio. Use SÓ quando o usuário informar o número da etapa. NUNCA invente nem deduza pelo nome do fluxo: nenhuma ferramenta lista as etapas. A etapa precisa estar publicada e aguardar resposta do cliente. O ID muda a cada publicação do chatbot. Não use com archive=true. O chat fica sem atendente.'
      }
    },
    required: ['number', 'integration_id']
  }
};

const NUMBER_HINT = 'Informe number com o telefone de destino só com dígitos, com DDD e sem "+", espaços ou traços (ex: 11999998888). Para outro país, informe também country_code.';
const INTEGRATION_ID_HINT = 'Informe integration_id com o ID da integração WhatsApp (inteiro). O ID aparece em list_integrations (type whatsapp_cloud ou gupshup) e em list_whatsapp_cloud_templates / list_gupshup_templates.';
const CHAT_FLUX_HINT = 'Informe chat_flux_id como inteiro positivo com o ID da etapa que o usuário informou. Se o usuário não deu o número, pergunte: nenhuma ferramenta lista as etapas do chatbot.';
const CHAT_FLUX_422_HINT = 'A etapa não existe, não está publicada ou não aguarda resposta do cliente. O ID da etapa muda a cada publicação do chatbot: peça ao usuário o ID atual. Nenhuma ferramenta lista as etapas.';
const DEFAULT_422_HINT = 'Verifique o number (e country_code se não-BR), o integration_id e o conteúdo (message ou template_id).';

/** chat_flux_id opcional: inteiro > 0 (a API exige numericality > 0). */
function parseChatFluxId(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const id = parseIntStrict(value, 'chat_flux_id', { hint: CHAT_FLUX_HINT });
  if (id < 1) throw new ValidationError('chat_flux_id deve ser um número inteiro positivo', { hint: CHAT_FLUX_HINT });
  return id;
}

/** O erro da API cita o chat_flux_id? (422 da etapa ou da combinacao com archive) */
function mentionsChatFlux(response) {
  return typeof response?.error === 'string' && response.error.includes('chat_flux_id');
}

async function execute(args, { api }) {
  // Coerção estrita de number/integration_id: rejeita telefone formatado
  // ("+55 11 99999-9999") que parseInt truncaria silenciosamente (M1).
  const number = requireIntField(args, 'number', null, { hint: NUMBER_HINT });
  const integration_id = requireIntField(args, 'integration_id', null, { hint: INTEGRATION_ID_HINT });

  const {
    message,
    template_id,
    country_code,
    name,
    department_id,
    ticket_number,
    client_id,
    parameters,
    header_parameters,
    archive
  } = args;

  // message só conta se tiver conteúdo real (whitespace-only não vale — B3).
  const hasMessage = typeof message === 'string' && message.trim() !== '';
  if (!hasMessage && template_id === undefined) {
    return errorResponse(
      `**⚠️ Conteúdo da mensagem obrigatório**\n\n` +
      `*Informe message (mensagem livre) OU template_id (modelo HSM). NÃO converta para HTML — o WhatsApp usa texto plano.*`
    );
  }

  // H15: a API só vincula o ticket ao chat quando há client_id — sem ele o
  // vínculo é ignorado silenciosamente (achado da auditoria 2026-10-06).
  // Erro local ANTES de chamar a API, para não afirmar um vínculo que não ocorreu.
  if (ticket_number !== undefined && client_id === undefined) {
    return errorResponse(
      `**⚠️ client_id obrigatório para vincular ticket_number**\n\n` +
      `*Informe client_id: a API só vincula o ticket quando o chat tem um cliente associado — sem ele, o vínculo é ignorado sem aviso. ` +
      `Condições do vínculo: ticket aberto, do mesmo cliente, numa mesa em que você pode abrir ticket.*`
    );
  }

  const chatFluxId = parseChatFluxId(args.chat_flux_id);
  // A API recusa a combinacao (422); erro local evita a chamada e explica o porque.
  if (chatFluxId !== undefined && (archive === true || archive === 'true')) {
    return errorResponse(
      `**⚠️ chat_flux_id não combina com archive=true**\n\n` +
      `*\`chat_flux_id\` não combina com \`archive=true\`: o chat iria para encerrados e não ficaria com o chatbot. Remova um dos dois.*`
    );
  }

  try {
    const messageData = { number, integration_id };

    // message: texto plano, sem conversão Markdown->HTML (WhatsApp não renderiza HTML)
    if (hasMessage) messageData.message = message;
    if (template_id !== undefined) messageData.template_id = parseIntStrict(template_id, 'template_id');
    if (country_code !== undefined) messageData.country_code = country_code;
    if (name !== undefined) messageData.name = name;
    if (department_id !== undefined) messageData.department_id = parseIntStrict(department_id, 'department_id');
    if (ticket_number !== undefined) messageData.ticket_number = parseIntStrict(ticket_number, 'ticket_number');
    if (client_id !== undefined) messageData.client_id = parseIntStrict(client_id, 'client_id');
    if (parameters !== undefined) messageData.parameters = parameters;
    if (header_parameters !== undefined) messageData.header_parameters = header_parameters;
    if (archive !== undefined) messageData.archive = archive;
    if (chatFluxId !== undefined) messageData.chat_flux_id = chatFluxId;

    const response = await api.sendChatMessage(messageData);

    if (response.error) {
      return chatWriteApiError(response, {
        label: 'enviar mensagem',
        validationHint: mentionsChatFlux(response) ? CHAT_FLUX_422_HINT : DEFAULT_422_HINT
      });
    }

    const kind = template_id !== undefined ? `Modelo HSM (template_id ${messageData.template_id})` : 'Mensagem livre';
    let detailsText = '**Detalhes:**\n';
    detailsText += `• Tipo: ${kind}\n`;
    detailsText += `• Número: ${number}\n`;
    detailsText += `• Integração: ${integration_id}\n`;
    if (messageData.ticket_number !== undefined) detailsText += `• Ticket vinculado: #${messageData.ticket_number}\n`;
    if (messageData.department_id !== undefined) detailsText += `• Departamento: ID ${messageData.department_id}\n`;
    if (messageData.client_id !== undefined) detailsText += `• Cliente: ID ${messageData.client_id}\n`;
    if (chatFluxId !== undefined) detailsText += `• Etapa do chatbot: ID ${chatFluxId} (sem atendente; o chatbot trata a próxima resposta do cliente)\n`;
    if (archive) detailsText += `• Arquivado após envio: sim\n`;
    if (response.data?.job_id) detailsText += `• Job: ${response.data.job_id}\n`;

    // H19: a API aceita o pedido e enfileira o envio — NÃO é garantia de entrega
    // (confirmado ao vivo: sucesso afirmado para mensagem cuja entrega falhou).
    return textResponse(
      `**📨 Envio enfileirado**\n\n` +
      `${detailsText}\n` +
      `*Confira a entrega com \`list_chat_messages\`.*`
    );
  } catch (error) {
    return toolErrorResponse(`Erro ao enviar mensagem`, error);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao enviar mensagem', execute) };
