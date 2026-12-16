/**
 * Slice: get_desk — retorna dados completos de uma mesa (30+ campos).
 *
 * Endpoint: GET /desks/{id}
 * Aceita desk_id (direto) OU desk_name (fuzzy via resolveDeskName).
 * Se ambos informados, desk_id prevalece.
 * Formata em secoes Markdown: Identificacao / Atendimento / SLA / Comportamento / Campos obrigatorios.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { resolveDeskName } = require('../_shared/deskResolver');
const { appointmentTypeWithCloseRule } = require('../_shared/deskLabels');

const schema = {
  name: 'get_desk',
  description: 'Retornar configuracoes completas de uma mesa do TiFlux (SLA, tipo de atendimento, campos obrigatorios, comportamento de tickets, etc). Aceita desk_id (numerico) OU desk_name (nome parcial/fuzzy, usa o mesmo mecanismo de Smart Name Resolution). Se ambos informados, desk_id prevalece.',
  inputSchema: {
    type: 'object',
    properties: {
      desk_id: {
        type: 'number',
        description: 'ID numerico da mesa. Se informado, usa diretamente (nao chama busca fuzzy).'
      },
      desk_name: {
        type: 'string',
        description: 'Nome (parcial, exato ou com multiplas palavras) da mesa. Aceita abreviações e tokens em qualquer ordem — ex: "cansados" ou "dev cansados" resolvem para "Dev - Cansados"; "dev experimentos" resolve para "DEV - Experimentos". Alternativa ao desk_id.'
      }
    },
    required: []
  }
};

function val(v) {
  if (v === null || v === undefined || v === '' || v === false) return null;
  if (v === true) return 'Sim';
  return v;
}

// required_fields da API v2: objeto plano de booleanos (true = obrigatorio na
// abertura e no fechamento do ticket). Chave fora deste mapa (ex.: legada
// services_catalog_id) aparece com o nome cru.
const REQUIRED_FIELD_LABELS = {
  requestor_name: 'Nome do solicitante',
  requestor_email: 'E-mail do solicitante',
  requestor_telephone: 'Telefone do solicitante',
  requestor_ramal: 'Ramal do solicitante',
  equipment_id: 'Grupo de recurso',
  attachment_file: 'Anexo'
};

/**
 * Texto da linha "Campos obrigatorios" ou null para omitir a linha.
 * - objeto de booleanos → so as chaves true, com rotulo pt-BR; nenhuma true → "Nenhum"
 * - array (formato legado) → itens unidos por virgula; vazio → omite
 * - null/ausente → omite
 */
function formatRequiredFields(requiredFields) {
  if (requiredFields === null || requiredFields === undefined || requiredFields === '') return null;
  if (Array.isArray(requiredFields)) {
    return requiredFields.length > 0 ? requiredFields.join(', ') : null;
  }
  if (typeof requiredFields !== 'object') return String(requiredFields);
  const required = Object.keys(requiredFields)
    .filter(key => requiredFields[key] === true)
    .map(key => REQUIRED_FIELD_LABELS[key] || key);
  return required.length > 0 ? required.join(', ') : 'Nenhum';
}

function formatDesk(desk) {
  const lines = [];

  lines.push(`## Mesa: ${desk.display_name || desk.name} (ID: ${desk.id})`);
  lines.push('');

  // Secao: Identificacao
  lines.push('### Identificacao');
  if (val(desk.name)) lines.push(`- **Nome interno:** ${desk.name}`);
  if (val(desk.display_name)) lines.push(`- **Nome de exibicao:** ${desk.display_name}`);
  if (val(desk.description)) lines.push(`- **Descricao:** ${desk.description}`);
  lines.push(`- **Ativa:** ${desk.active ? 'Sim' : 'Nao'}`);
  if (val(desk.internal_desk)) lines.push(`- **Mesa interna:** Sim`);
  if (val(desk.receiving_new_tickets) !== null) lines.push(`- **Recebendo novos tickets:** ${desk.receiving_new_tickets ? 'Sim' : 'Nao'}`);
  lines.push('');

  // Secao: Atendimento
  lines.push('### Atendimento');
  if (val(desk.appointment_type)) lines.push(`- **Tipo de apontamento:** ${appointmentTypeWithCloseRule(desk.appointment_type)}`);
  if (val(desk.attendance_type)) lines.push(`- **Tipo de atendimento:** ${desk.attendance_type}`);
  if (val(desk.only_attendants_can_open)) lines.push(`- **Somente atendentes podem abrir ticket:** Sim`);
  if (val(desk.user_without_access_create_ticket)) lines.push(`- **Atendentes sem acesso podem criar ticket:** Sim`);
  if (val(desk.cancelable_tickets)) lines.push(`- **Tickets cancelaveis:** Sim`);
  if (val(desk.add_ticket_feedback)) lines.push(`- **Permite avaliar tickets:** Sim`);
  if (val(desk.summary)) lines.push(`- **Enviar resumo por e-mail:** Sim`);
  if (val(desk.reminder)) lines.push(`- **Enviar lembrete por e-mail:** Sim`);
  if (val(desk.desk_exchange)) lines.push(`- **Troca de mesa permitida:** Sim`);
  lines.push('');

  // Secao: SLA
  lines.push('### SLA');
  lines.push(`- **Mesa com SLA ativo:** ${desk.desk_with_sla ? 'Sim' : 'Nao'}`);
  if (val(desk.sla_goal)) lines.push(`- **Meta de SLA:** ${desk.sla_goal}`);
  if (val(desk.can_stop_sla)) lines.push(`- **Pode parar/retomar SLA:** Sim`);
  if (val(desk.ticket_with_sla_time)) lines.push(`- **Permite adicionar tempo de SLA:** Sim`);
  lines.push('');

  // Secao: Comportamento de tickets
  lines.push('### Comportamento de tickets');
  if (val(desk.ticket_review)) lines.push(`- **Exige revisao de ticket:** Sim`);
  if (val(desk.review_type)) lines.push(`- **Tipo de revisao:** ${desk.review_type}`);
  if (val(desk.default_revised)) lines.push(`- **Tipo de revisao padrao:** ${desk.default_revised}`);
  if (val(desk.can_reopen_revised_tickets)) lines.push(`- **Pode reabrir tickets revisados:** Sim`);
  if (val(desk.time_limit_to_reopening)) lines.push(`- **Tempo limite para reabertura:** ${desk.time_limit_to_reopening}`);
  if (val(desk.behavior_billed_tickets)) lines.push(`- **Comportamento reabertura (faturados):** ${desk.behavior_billed_tickets}`);
  if (val(desk.behavior_not_billed_tickets)) lines.push(`- **Comportamento reabertura (nao faturados):** ${desk.behavior_not_billed_tickets}`);
  lines.push('');

  // Secao: Campos obrigatorios no formulario
  lines.push('### Campos obrigatorios no formulario');
  if (val(desk.require_service_catalog_open_ticket)) lines.push(`- **Exige catalogo de servicos para abrir ticket:** Sim`);
  if (val(desk.services_catalog_item)) lines.push(`- **Exige catalogo de servicos para fechar ticket:** Sim`);

  const requiredLine = formatRequiredFields(desk.required_fields);
  if (requiredLine) lines.push(`- **Campos obrigatorios:** ${requiredLine}`);

  // Remove trailing empty section if nothing was added
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  return lines.join('\n');
}

async function execute(args, { api }) {
  const { desk_id, desk_name } = args;

  if (!desk_id && !desk_name) {
    return errorResponse(
      '**Erro de validacao**\n\n' +
      '`desk_id` ou `desk_name` e obrigatorio.\n\n' +
      '*Informe o ID numerico da mesa (`desk_id`) ou um nome parcial/exato (`desk_name`).*'
    );
  }

  try {
    let finalDeskId = desk_id;

    if (desk_name && !desk_id) {
      const resolved = await resolveDeskName(api, desk_name);
      if (resolved.error) return resolved.response;
      finalDeskId = resolved.deskId;
    }

    const response = await api.getDesk(finalDeskId);

    if (response.error) {
      return errorResponse(
        `**Erro ao buscar mesa ID ${finalDeskId}**\n\n` +
        `**Codigo:** ${response.status}\n` +
        `**Mensagem:** ${response.error}\n\n` +
        `*Verifique se a mesa existe e se voce tem permissao para acessar.*`
      );
    }

    const desk = response.data || response;
    return textResponse(formatDesk(desk));
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar mesa`, error);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar mesa', execute), format: formatDesk };
