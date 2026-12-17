/**
 * Slice: update_contract — edicao parcial de um contrato individual, em escopo restrito.
 *
 * Endpoint: PUT /contracts/{id} (via api.updateContract). Body flat.
 *
 * Campos de cadastro (UPDATABLE_FIELDS), faturamento (`automatic_billing`,
 * `billing_days_before`, `billing_in_batch`) e o objeto `rider` (allow-list
 * RIDER_FIELDS: `due_day`, `description`, `value`, `discount_value`,
 * `qtd_hours`, `surplus_hour_value` em Horas; `tax` em Credito; `max_equipments`,
 * `additional_equipment_value` em Livre; `qtd_tickets`, `surplus_ticket_value` em Por atendimento). Reabre a
 * decisao do PR #131 (2026-11-10), que deixava aditivo e faturamento de fora:
 * a API passou a documentar esses campos no PUT (Swagger da API v2, spec
 * 2026-11-25-contratos-horas-criar-aditivos-notificacoes-deslocamentos). A API
 * valida o que vale por modalidade; o MCP so filtra chave desconhecida.
 * `due_day` e `description` valem mesmo em aditivo faturado. A description
 * recomenda `preview_contract_billing` antes de mexer em vencimento/faturamento.
 * Args fora da allow-list nunca vao no body.
 *
 * Regras da API (Swagger 2026-11-10 + validacao viva na base de teste):
 *   - Permissao "Gerenciar contratos" (403 sem ela; usuario-cliente nunca tem).
 *   - Todas as modalidades menos Compartilhado sao editaveis; contrato-membro de grupo
 *     Compartilhado responde 422 `modality: "...(shared) is not supported..."`
 *     (o GET do mesmo membro responde 404 — inconsistencia reportada a API).
 *   - So aceita ID de CONTRATO. Grupo de contrato nao tem PUT na API v2 e e
 *     outra tabela, com numeracao INDEPENDENTE: um ID de grupo que coincida com
 *     o ID de um contrato individual editavel da mesma organizacao edita ESSE
 *     contrato (nao ha 422). Sem pre-voo contra a colisao (decisao do PR #131);
 *     a description avisa e a saida mostra o nome do contrato alterado.
 *   - 422 (42202 ou 42201) — o mapeamento e por `detail`, nao por error_code.
 *   - Cada campo alterado grava uma linha no historico (`get_contract_history`,
 *     descricao com prefixo `[API]`).
 *
 * Grupo de contrato (`contract_group_id`, spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos):
 * PUT /contract-groups/{id} com name, automatic_renewal, billing_in_batch, automatic_billing,
 * billing_days_before, technical_observations e `rider{due_day, description}`. `allow_appointment` e por
 * subcontrato (update_contract_subcontract) e `permit_appointments_readjustment` nao existe no grupo: os dois
 * e as demais chaves de `rider` sao recusados localmente (a API responderia 400). Com `contract_group_id`
 * explicito, a colisao de ID grupo × contrato (BL-036) acaba para quem usa o parametro.
 */

const { textResponse } = require('../_shared/response');
const {
  errorResponse, toolErrorResponse, withValidationResponse, apiFailureResponse,
  extractApiErrorCode, extractApiErrorDetail, formatApiErrorDetail
} = require('../_shared/errors');
const { dateTime, currencyBRL } = require('../_shared/format');
const {
  contractsLicenseErrorResponse, contractApiErrorResponse, requirePositiveIdField,
  PRE_WRITE_READ_OPTIONS, discountCell
} = require('../_shared/contractShared');
const {
  translateDetail, uncertainWriteResponse, rateLimitedResponse, unpermittedHint, citesParam,
  runContractRequest, bodyOrThrow, SHARED_MEMBER_MESSAGE, ONLY_HOURS_MESSAGE
} = require('../_shared/contractWriteErrors');
const { resolveContractOwner } = require('../_shared/contractShared');
const { pickFields, CONTRACT_RIDER_RULES, MODALITY_RIDER_RULES, CONTRACT_RULES } = require('./contractBody');
const { formatGroupSaved } = require('./contractGroupWrite');

const UPDATABLE_FIELDS = [
  'allow_appointment',
  'permit_appointments_readjustment',
  'automatic_renewal',
  'name',
  'technical_observations',
  'automatic_billing',
  'billing_days_before',
  'billing_in_batch'
];

const BOOLEAN_FIELDS = new Set(['allow_appointment', 'permit_appointments_readjustment', 'automatic_renewal', 'automatic_billing', 'billing_in_batch']);

/**
 * Allow-list do objeto `rider` (Horas: os 6 primeiros; Credito: due_day, description, value, discount_value, tax;
 * Livre: + max_equipments, additional_equipment_value; Por atendimento: + qtd_tickets, surplus_ticket_value).
 */
const RIDER_RULES = {
  due_day: CONTRACT_RIDER_RULES.due_day,
  description: CONTRACT_RIDER_RULES.description,
  value: CONTRACT_RIDER_RULES.value,
  discount_value: CONTRACT_RIDER_RULES.discount_value,
  qtd_hours: CONTRACT_RIDER_RULES.qtd_hours,
  surplus_hour_value: CONTRACT_RIDER_RULES.surplus_hour_value,
  tax: CONTRACT_RIDER_RULES.tax,
  ...MODALITY_RIDER_RULES
};
const RIDER_FIELDS = Object.keys(RIDER_RULES);

const BILLING_DAYS_RULE = { type: 'int', min: 0, max: 28, nullable: true };

const FIELD_LABELS = {
  allow_appointment: 'Permite apontar',
  permit_appointments_readjustment: 'Permite apontamento pendente de reajuste',
  automatic_renewal: 'Renovação automática',
  name: 'Nome',
  technical_observations: 'Observações técnicas',
  automatic_billing: 'Faturamento automático',
  billing_days_before: 'Faturar dias antes do vencimento',
  billing_in_batch: 'Faturamento em lote'
};

const RIDER_LABELS = {
  due_day: 'Dia de vencimento',
  description: 'Descrição do aditivo',
  value: 'Valor mensal',
  discount_value: 'Desconto',
  qtd_hours: 'Horas por ciclo',
  surplus_hour_value: 'Valor da hora excedente',
  tax: 'Valor adicional mensal',
  max_equipments: 'Máx. de equipamentos',
  additional_equipment_value: 'Valor por equipamento adicional',
  qtd_tickets: 'Franquia de atendimentos',
  surplus_ticket_value: 'Valor do atendimento excedente'
};

const NAME_MAX = 255;

const MANAGE_PERMISSION_HINT =
  '*Editar contrato exige a permissão "Gerenciar contratos" (usuário-cliente não tem acesso). ' +
  'A API também responde 403 quando o contrato não pertence à sua organização — confira o ID em `list_contracts`.*';

const schema = {
  name: 'update_contract',
  description: 'Editar um contrato individual (PUT parcial — só os campos informados são enviados): cadastro, faturamento e o aditivo vigente. contract_id aceita SOMENTE ID de contrato (o ID de list_contracts kind=contract, linha sem sufixo "· grupo", ou o de get_contract): grupo e contrato têm numerações independentes, e um ID de grupo em contract_id altera o contrato avulso que tiver o mesmo número. Grupo de contrato (Compartilhado, linha "· grupo" de list_contracts): informe contract_group_id em vez de contract_id; no grupo valem name, automatic_renewal, billing_in_batch, automatic_billing, billing_days_before, technical_observations e rider só com due_day e description (crédito mensal, adicional e desconto mudam com update_contract_rider ou create_contract_rider; Permitir apontar é por subcontrato: update_contract_subcontract). Contrato-membro (subcontrato) de grupo é recusado pela API (422 de modalidade): use o grupo. Campos de cadastro: allow_appointment ("Permitir apontar"; com false, os aditivos do contrato somem de get_ticket_service_types e create_appointment é recusado), permit_appointments_readjustment, automatic_renewal, name e technical_observations. Faturamento: automatic_billing, billing_days_before (0 a 28; obrigatório com automatic_billing true) e billing_in_batch. Com a integração Asaas ativa na organização, ligar automatic_billing exige o cadastro completo do cliente — endereço (create_client_address), CPF/CNPJ e e-mail financeiro (update_client: social_revenue, email_financial) e a integração Asaas do cliente (só pelo portal); sem isso a API recusa e lista o que falta. ATENÇÃO — campos de faturamento e do objeto rider mexem na cobrança do cliente: confirme os valores com o usuário antes de chamar (a resposta mostra o valor anterior ao lado do novo, quando o contrato pôde ser lido antes). Aditivo vigente (objeto rider): due_day (1 a 28), description, value, discount_value e, em Horas, qtd_hours e surplus_hour_value (em Crédito, tax — valor adicional mensal; em Livre, max_equipments e additional_equipment_value, e discount_value segue o tipo de desconto do contrato — se percentual, fração: 0.1 = 10%; em Por atendimento (Por ticket na API), qtd_tickets — franquia de atendimentos — e surplus_ticket_value — valor do atendimento excedente); due_day e description valem mesmo em aditivo já faturado, os valores não. Os valores-hora de Crédito (internal_value, external_value, remote_value) NÃO são editáveis aqui: use update_contract_rider (último aditivo, sem apontamentos) ou create_contract_rider. Antes de mudar rider.due_day, automatic_billing ou billing_days_before, rode preview_contract_billing (prévia sem gravar das parcelas que ficariam com data no passado). Contrato cancelado com data passada só aceita os campos de faturamento; contrato vencido não altera automatic_renewal, allow_appointment nem os valores do aditivo. Em SaaS/Produto, o objeto rider aceita só due_day e description (os itens mudam com update_contract_rider, no último aditivo sem faturamento, ou create_contract_rider). Para mudar valores a partir de uma data, gere um novo aditivo com create_contract_rider. Contratos Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto e Por atendimento são editáveis com contract_id; grupo Compartilhado, com contract_group_id. permit_appointments_readjustment só existe em Livre e SaaS/Produto. Horas cumulativas e Por atendimento não têm renovação automática (automatic_renewal true é recusado, salvo se já estiver gravado assim); o ciclo de acúmulo de Horas cumulativas não muda aqui (use create_contract_rider). Cada campo alterado grava uma linha no histórico do contrato (get_contract_history, prefixo "[API]"). Requer a permissão "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: {
        type: 'number',
        description: 'ID do contrato — SOMENTE contrato (list_contracts kind=contract, linha sem sufixo "· grupo", ou get_contract). Nunca um ID de grupo: as numerações são independentes e o PUT editaria o contrato avulso de mesmo número (para grupo, use contract_group_id). Informe este OU contract_group_id.'
      },
      contract_group_id: {
        type: 'number',
        description: 'ID do grupo de contrato (Compartilhado) — linha "· grupo" de list_contracts. Informe este OU contract_id.'
      },
      allow_appointment: {
        type: 'boolean',
        description: '"Permitir apontar". false bloqueia novos apontamentos nos aditivos deste contrato; true libera.'
      },
      permit_appointments_readjustment: {
        type: 'boolean',
        description: 'Permitir apontamento quando o contrato está pendente de reajuste (o último aditivo vencido continua aceitando apontamentos até o reajuste). Só Livre e SaaS/Produto.'
      },
      automatic_renewal: {
        type: 'boolean',
        description: 'Renovação automática. Em Horas cumulativas e Por atendimento, true só é aceito se já estiver gravado assim (as modalidades não têm renovação automática); use false.'
      },
      name: {
        type: 'string',
        description: 'Novo nome do contrato (até 255 caracteres).'
      },
      technical_observations: {
        type: 'string',
        description: 'Observações técnicas (substitui o texto atual).'
      },
      automatic_billing: {
        type: 'boolean',
        description: 'Faturamento automático. true exige billing_days_before e, com Asaas ativo na organização, o cadastro completo do cliente (endereço, CPF/CNPJ, e-mail financeiro e integração Asaas). Rode preview_contract_billing antes.'
      },
      billing_days_before: {
        type: ['number', 'null'],
        description: 'Faturar quantos dias antes do vencimento (0 a 28). Rode preview_contract_billing antes.'
      },
      billing_in_batch: {
        type: 'boolean',
        description: 'Faturamento em lote.'
      },
      rider: {
        type: 'object',
        description: 'Campos do aditivo vigente (só os informados). Chaves desconhecidas são descartadas.',
        properties: {
          due_day: { type: 'number', description: 'Dia de vencimento (1 a 28). Vale mesmo em aditivo faturado. Rode preview_contract_billing antes.' },
          description: { type: 'string', description: 'Descrição do aditivo. Vale mesmo em aditivo faturado.' },
          value: { type: 'number', description: 'Valor mensal (≥ 0). Recusado em aditivo faturado.' },
          discount_value: { type: 'number', description: 'Desconto em valor (≥ 0).' },
          qtd_hours: { type: 'number', description: 'Horas — horas por ciclo de fechamento (> 0).' },
          surplus_hour_value: { type: 'number', description: 'Horas — valor da hora excedente (≥ 0).' },
          tax: { type: 'number', description: 'Crédito — valor adicional mensal (≥ 0).' },
          max_equipments: { type: ['number', 'null'], description: 'Livre — máximo de equipamentos (inteiro de 0 a 999.999.999; null grava 0).' },
          additional_equipment_value: { type: 'number', description: 'Livre — valor por equipamento adicional (≥ 0).' },
          qtd_tickets: { type: 'number', description: 'Por atendimento — franquia de atendimentos por ciclo de fechamento (inteiro ≥ 0).' },
          surplus_ticket_value: { type: 'number', description: 'Por atendimento — valor do atendimento excedente (≥ 0).' }
        }
      }
    },
    required: []
  }
};

function buildBody(args) {
  const body = {};
  for (const field of UPDATABLE_FIELDS) {
    if (args[field] !== undefined) body[field] = args[field];
  }
  if (typeof body.name === 'string') body.name = body.name.trim();
  return body;
}

/** Objeto `rider` filtrado pela allow-list e validado. Devolve { rider } (pode ser undefined) ou { error }. */
function buildRider(raw) {
  if (raw === undefined) return {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '`rider` deve ser um objeto (ex.: { "due_day": 10 }).' };
  const picked = pickFields(raw, RIDER_RULES, 'rider.');
  if (picked.error) return picked;
  return Object.keys(picked.body).length > 0 ? { rider: picked.body } : {};
}

function invalid(contractId, message) {
  return errorResponse(`**❌ Não foi possível atualizar o contrato #${contractId}**\n\n${message}`);
}

/** Guardas locais (sem request). Devolve resposta de erro ou null. */
function validateBody(contractId, body) {
  if (Object.keys(body).length === 0) {
    return invalid(contractId, `Nenhum campo para atualizar. Informe ao menos um entre: ${UPDATABLE_FIELDS.join(', ')} ou rider.{${RIDER_FIELDS.join(', ')}}.\n\n` +
      '*Chaves desconhecidas dentro de `rider` são descartadas.*');
  }
  for (const field of BOOLEAN_FIELDS) {
    if (body[field] !== undefined && typeof body[field] !== 'boolean') {
      return invalid(contractId, `\`${field}\` deve ser true ou false.`);
    }
  }
  if (body.name !== undefined) {
    if (typeof body.name !== 'string' || body.name.trim() === '') return invalid(contractId, '`name` não pode ser vazio.');
    if (body.name.length > NAME_MAX) return invalid(contractId, `\`name\` tem ${body.name.length} caracteres; o máximo é ${NAME_MAX}.`);
  }
  if (body.technical_observations !== undefined && typeof body.technical_observations !== 'string') {
    return invalid(contractId, '`technical_observations` deve ser texto.');
  }
  if (body.billing_days_before !== undefined) {
    const r = pickFields({ billing_days_before: body.billing_days_before }, { billing_days_before: BILLING_DAYS_RULE });
    if (r.error) return invalid(contractId, r.error);
    body.billing_days_before = r.body.billing_days_before;
  }
  return null;
}

/** 422 especificos do update_contract (avaliados antes dos comuns de `contractWriteErrors`). */
const UPDATE_422 = [
  { key: 'modality', fragment: '(shared)', message: SHARED_MEMBER_MESSAGE },
  { key: 'modality', fragment: 'not supported', message: ONLY_HOURS_MESSAGE },
  {
    key: '*', fragment: 'cancelled contract',
    message: (_m, ctx) => `O contrato${ctx.label} está cancelado e não pode ser editado (contrato cancelado com data passada só aceita os campos de faturamento, sem \`rider\`).`
  },
  { key: '*', fragment: 'inactive contract', message: (_m, ctx) => `O contrato${ctx.label} está inativo e não pode ser editado.` },
  { key: '*', fragment: 'no active rider', message: (_m, ctx) => `O contrato${ctx.label} não tem aditivo ativo, então não pode ser editado pela API.` }
];

const SAAS_RIDER_HINT =
  'Em SaaS/Produto, `update_contract` só altera `due_day` e `description` do aditivo. Para itens, use `update_contract_rider` ' +
  '(último aditivo sem faturamento) ou `create_contract_rider`.';

/**
 * 400 "found unpermitted parameter". Em SaaS/Produto o PUT /contracts/{id} nao aceita
 * campo de valor no `rider` (contract.rb `4 => []`): `:value` citado → dica propria
 * (os itens nao mudam aqui). Demais casos: dica comum das escritas de contrato.
 */
function updateBadRequestHint(error) {
  if (error.includes('unpermitted parameter') && citesParam(error, [':value'])) return `*${SAAS_RIDER_HINT} Nada foi gravado.*`;
  return unpermittedHint(error);
}

function apiErrorResult(contractId, response) {
  const errorCode = extractApiErrorCode(response);
  const title = `Erro ao atualizar contrato #${contractId}`;

  const uncertain = uncertainWriteResponse(title, response);
  if (uncertain) return uncertain;
  const rateLimited = rateLimitedResponse(title, response);
  if (rateLimited) return rateLimited;

  if (errorCode === 40304) return contractsLicenseErrorResponse();

  if (errorCode === 40301 || response.status === 403) {
    return contractApiErrorResponse(`Sem permissão para editar o contrato #${contractId}`, response, MANAGE_PERMISSION_HINT);
  }

  if (errorCode === 40401 || response.status === 404) {
    return contractApiErrorResponse(
      `Contrato #${contractId} não encontrado`,
      response,
      '*Confira o ID em `list_contracts` (linhas sem "· grupo"). Grupo de contrato não é editável por esta tool.*'
    );
  }

  if (response.status === 400) {
    return contractApiErrorResponse(title, response, updateBadRequestHint(String(response.error || '')));
  }

  if (response.status === 422) {
    const detail = extractApiErrorDetail(response);
    const { lines, known } = translateDetail(detail, UPDATE_422, { contractId, label: ` #${contractId}` });
    if (known) return contractApiErrorResponse(title, response, lines.join('\n'));
    const fields = formatApiErrorDetail(response);
    return contractApiErrorResponse(
      `${title}: dados inválidos`,
      response,
      `${fields}\n*Corrija o(s) campo(s) indicado(s) e tente novamente.*`
    );
  }

  return apiFailureResponse(`**❌ ${title}**`, response, '*Verifique os dados informados e suas permissões.*');
}

const BILLING_FIELDS = ['automatic_billing', 'billing_days_before', 'billing_in_batch'];

/** Envio mexe em cobranca (rider ou faturamento)? So entao lemos o estado anterior. */
function touchesBilling(body) {
  return body.rider !== undefined || BILLING_FIELDS.some(f => body[f] !== undefined);
}

/**
 * Estado ANTERIOR do contrato (GET /contracts/{id}), best-effort: so para ecoar
 * "antes → depois" na resposta. Falha/erro nunca bloqueia o PUT → `null`.
 * Sem retry e com timeout curto (PRE_WRITE_READ_OPTIONS): a leitura e cosmetica e
 * nao pode consumir o tempo da Lambda que o PUT precisa.
 */
async function fetchPrevious(api, contractId) {
  try {
    const response = await api.getContract(contractId, PRE_WRITE_READ_OPTIONS);
    const data = response?.data;
    return !response?.error && data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

/** "160:30" → 160.5; qualquer outra coisa volta como veio. */
function hoursToDecimal(value) {
  const match = typeof value === 'string' ? /^(\d+):(\d{2})$/.exec(value) : null;
  return match ? Math.round((Number(match[1]) + Number(match[2]) / 60) * 100) / 100 : value;
}

/**
 * Valor de um campo do aditivo lido da API. `qtd_hours` vem "160:00" e
 * `qtd_hours_decimal` 160: normaliza para decimal (mesmo formato do valor
 * enviado), para "antes" e "depois" sairem no mesmo formato.
 */
function riderFieldValue(rider, field) {
  if (!rider || typeof rider !== 'object') return undefined;
  if (field !== 'qtd_hours') return rider[field];
  return rider.qtd_hours_decimal !== undefined ? rider.qtd_hours_decimal : hoursToDecimal(rider.qtd_hours);
}

function withPrevious(text, previousText) {
  return previousText === undefined ? text : `${text} (antes: ${previousText})`;
}

function displayValue(field, value) {
  if (value === null || value === undefined) return '—';
  if (BOOLEAN_FIELDS.has(field)) return value ? 'Sim' : 'Não';
  return String(value);
}

/**
 * Valor de exibicao de um campo do aditivo. `discount_value` segue o `discount_type`
 * gravado (R$ ou %, como em get_contract); sem o tipo conhecido sai cru, sem unidade,
 * para a confirmacao com o usuario nao afirmar R$ num desconto percentual.
 */
function riderDisplay(field, value, discountType) {
  if (value === null || value === undefined) return '—';
  if (field === 'discount_value') return discountCell(discountType, value);
  if (['value', 'surplus_hour_value', 'tax', 'additional_equipment_value', 'surplus_ticket_value'].includes(field)) return currencyBRL(value);
  return String(value);
}

/**
 * Linhas do aditivo alterado: valor final de `last_rider` quando a API devolver;
 * senao o enviado. Com `prevRider`, ecoa o valor anterior.
 */
function riderUpdatedLines(rider, lastRider, prevRider) {
  if (!rider) return [];
  const final = lastRider && typeof lastRider === 'object' ? lastRider : {};
  // O MCP nao envia discount_type: o desconto segue o tipo ja gravado (resposta ou leitura anterior).
  const discountType = final.discount_type ?? prevRider?.discount_type;
  return Object.keys(rider).map(field => {
    const finalValue = riderFieldValue(final, field);
    const value = finalValue !== undefined ? finalValue : rider[field];
    const prev = riderFieldValue(prevRider, field);
    const prevText = prev === undefined ? undefined : riderDisplay(field, prev, prevRider?.discount_type ?? discountType);
    return withPrevious(`- Aditivo — ${RIDER_LABELS[field]}: ${riderDisplay(field, value, discountType)}`, prevText);
  });
}

function formatUpdated(contractId, body, data, previous = null) {
  const c = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const lines = [
    `**✅ Contrato #${c.id ?? contractId} atualizado**`,
    '',
    `**Contrato:** ${c.name || body.name || '—'} (#${c.id ?? contractId})`,
    '**Campos alterados:**'
  ];
  for (const field of Object.keys(body)) {
    if (field === 'rider') continue;
    // Mostra o valor que a API devolveu (estado final); cai no enviado se a resposta nao trouxer o campo.
    const value = c[field] !== undefined ? c[field] : body[field];
    const line = `- ${FIELD_LABELS[field]}: ${displayValue(field, value)}`;
    const showPrev = previous && BILLING_FIELDS.includes(field) && previous[field] !== undefined;
    lines.push(showPrev ? withPrevious(line, displayValue(field, previous[field])) : line);
  }
  lines.push(...riderUpdatedLines(body.rider, c.last_rider, previous?.last_rider));
  if (c.updated_at) lines.push('', `**Atualizado em:** ${dateTime(c.updated_at)}`);
  if (body.rider?.due_day !== undefined || body.automatic_billing !== undefined || body.billing_days_before !== undefined) {
    lines.push('', '*Vencimento/faturamento alterado: confira as próximas parcelas em `get_contract_usage` (a prévia é `preview_contract_billing`).*');
  }
  lines.push('', '*Cada campo alterado grava uma linha no histórico do contrato (`get_contract_history`, descrição com prefixo "[API]").*');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Grupo de contrato (contract_group_id)
// ---------------------------------------------------------------------------

const GROUP_FIELD_RULES = {
  name: CONTRACT_RULES.name,
  automatic_renewal: CONTRACT_RULES.automatic_renewal,
  billing_in_batch: CONTRACT_RULES.billing_in_batch,
  automatic_billing: CONTRACT_RULES.automatic_billing,
  billing_days_before: CONTRACT_RULES.billing_days_before,
  technical_observations: CONTRACT_RULES.technical_observations
};
const GROUP_RIDER_EDIT_RULES = { due_day: CONTRACT_RIDER_RULES.due_day, description: CONTRACT_RIDER_RULES.description };

/** Corpo do PUT /contract-groups/{id}, com as recusas locais. */
function buildGroupBody(args) {
  if (args.allow_appointment !== undefined) {
    return { error: 'No grupo de contrato, Permitir apontar é por subcontrato: use `update_contract_subcontract` (contract_group_id + subcontract_id).' };
  }
  if (args.permit_appointments_readjustment !== undefined) {
    return { error: '`permit_appointments_readjustment` não existe no grupo de contrato (só em contratos Livre e SaaS/Produto).' };
  }
  const top = pickFields(args, GROUP_FIELD_RULES);
  if (top.error) return top;
  const body = top.body;
  if (args.rider !== undefined) {
    if (!args.rider || typeof args.rider !== 'object' || Array.isArray(args.rider)) return { error: '`rider` deve ser um objeto (ex.: { "due_day": 10 }).' };
    const other = Object.keys(args.rider).filter(k => !(k in GROUP_RIDER_EDIT_RULES));
    if (other.length > 0) {
      return {
        error: `No grupo, \`rider\` aceita só due_day e description (recebido: ${other.join(', ')}). ` +
          'Crédito mensal, adicional e desconto mudam com `update_contract_rider` (último aditivo sem faturamento) ou `create_contract_rider`.'
      };
    }
    const rider = pickFields(args.rider, GROUP_RIDER_EDIT_RULES, 'rider.');
    if (rider.error) return rider;
    if (Object.keys(rider.body).length > 0) body.rider = rider.body;
  }
  if (Object.keys(body).length === 0) {
    return { error: `Nenhum campo para atualizar. No grupo, informe ao menos um entre: ${Object.keys(GROUP_FIELD_RULES).join(', ')} ou rider.{due_day, description}.` };
  }
  return { body };
}

async function executeGroup(args, api, verbosity, groupId) {
  const body = bodyOrThrow(buildGroupBody(args));
  return runContractRequest(() => api.updateContractGroup(groupId, body), {
    title: `Erro ao atualizar o grupo de contrato #${groupId}`,
    groupId, permissionHint: MANAGE_PERMISSION_HINT,
    onSuccess: (response) => {
      const notes = [];
      if (body.rider?.due_day !== undefined || body.automatic_billing !== undefined || body.billing_days_before !== undefined) {
        notes.push('*Vencimento/faturamento alterado: os ciclos em aberto foram recalculados (a prévia é `preview_contract_billing` com contract_group_id).*');
      }
      notes.push(`*Campos enviados: ${Object.keys(body).join(', ')}.*`);
      return textResponse(formatGroupSaved(`Grupo de contrato #${groupId} atualizado`, response.data, verbosity, notes));
    }
  });
}

async function execute(args, { api, verbosity }) {
  const owner = resolveContractOwner(args);
  if (owner.isGroup) return executeGroup(args, api, verbosity, owner.ownerId);
  const contract_id = requirePositiveIdField(args, 'contract_id');
  const body = buildBody(args);
  const riderResult = buildRider(args.rider);
  if (riderResult.error) return invalid(contract_id, riderResult.error);
  if (riderResult.rider) body.rider = riderResult.rider;

  const invalidResponse = validateBody(contract_id, body);
  if (invalidResponse) return invalidResponse;

  try {
    // Escopo de cobranca (rider/faturamento): le o estado anterior so para ecoar "antes".
    const previous = touchesBilling(body) ? await fetchPrevious(api, contract_id) : null;
    const response = await api.updateContract(contract_id, body);
    if (response.error) return apiErrorResult(contract_id, response);
    return textResponse(formatUpdated(contract_id, body, response.data, previous));
  } catch (error) {
    return toolErrorResponse(`Erro ao atualizar contrato #${contract_id}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao atualizar contrato', execute), UPDATABLE_FIELDS, RIDER_FIELDS };
