/**
 * Corpo das escritas de contrato (spec 2026-11-25-contratos-horas-...; Crédito: spec
 * 2026-12-01-contratos-credito-escrita-pendencias-faturamento-automatico; Livre e Por atendimento:
 * spec 2026-12-14-contratos-livre-por-atendimento-escrita; Compartilhado/grupo: spec
 * 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos, secao no fim do arquivo).
 *
 * - `pickFields(src, rules)`: allow-list + validacao de forma/enum por regra
 *   declarativa. Chave fora das regras nunca vai no body (a API responde 400
 *   para parametro nao permitido). Usado por todos os slices de escrita de
 *   contrato (contrato, aditivo, deslocamento, notificacao, previa, update_contract).
 * - `buildContractBody(args, { mode })`: corpo de `create_contract` (mode
 *   'create', com obrigatorios) e `update_contract_full` (mode 'full', nada
 *   obrigatorio; `rider` pode ser null). Os dois corpos tem o mesmo conjunto de
 *   campos.
 *
 * SaaS/Produto (spec 2026-12-09-contratos-saas-produto-itens-do-aditivo): `rider.items`
 * (itens do aditivo, validados em `riderItems.js`) no lugar de `rider.value`; os dois
 * juntos sao recusados (nenhuma modalidade aceita).
 *
 * So forma e enum sao checados aqui. As regras de calendario (periodo divide o
 * fechamento, ciclo de reajuste divide a vigencia...) NAO sao replicadas: a API
 * responde 422 e o slice traduz.
 */

const { ISO_DATE_PATTERN, isRealDate } = require('../_shared/validators');

const PERIODS = [1, 2, 3, 6, 12];

function isBlank(v) {
  return v === undefined || v === null || v === '';
}

/** Numero finito (number ou string numerica). null quando invalido. */
function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value.trim()))) return Number(value.trim());
  return null;
}

function rangeText(rule) {
  if (rule.gt !== undefined) return `maior que ${rule.gt}`;
  if (rule.max !== undefined) return `de ${rule.min} a ${rule.max}`;
  return `maior ou igual a ${rule.min}`;
}

function inRange(n, rule) {
  if (rule.gt !== undefined && n <= rule.gt) return false;
  if (rule.min !== undefined && n < rule.min) return false;
  return !(rule.max !== undefined && n > rule.max);
}

const CHECKERS = {
  int(value, rule, label) {
    const n = toNumber(value);
    if (n === null || !Number.isInteger(n)) return { error: `\`${label}\` deve ser um número inteiro.` };
    if (!inRange(n, rule)) return { error: `\`${label}\` deve ser ${rangeText(rule)} (recebido ${n}).` };
    return { value: n };
  },
  number(value, rule, label) {
    const n = toNumber(value);
    if (n === null) return { error: `\`${label}\` deve ser um número.` };
    if (!inRange(n, rule)) return { error: `\`${label}\` deve ser ${rangeText(rule)} (recebido ${n}).` };
    return { value: n };
  },
  enum(value, rule, label) {
    const n = toNumber(value);
    if (n === null || !rule.values.includes(n)) {
      return { error: `\`${label}\` aceita só ${rule.values.join(', ')} (recebido ${JSON.stringify(value)}).` };
    }
    return { value: n };
  },
  bool(value, _rule, label) {
    if (typeof value !== 'boolean') return { error: `\`${label}\` deve ser true ou false.` };
    return { value };
  },
  string(value, rule, label) {
    if (typeof value !== 'string') return { error: `\`${label}\` deve ser texto.` };
    const text = rule.trim ? value.trim() : value;
    if (rule.nonBlank && text.trim() === '') return { error: `\`${label}\` não pode ser vazio.` };
    if (rule.maxLength && text.length > rule.maxLength) {
      return { error: `\`${label}\` tem ${text.length} caracteres; o máximo é ${rule.maxLength}.` };
    }
    return { value: text };
  },
  date(value, _rule, label) {
    const m = typeof value === 'string' ? value.trim().match(ISO_DATE_PATTERN) : null;
    if (!m || !isRealDate(m[1], m[2], m[3])) return { error: `\`${label}\` deve ser uma data válida no formato YYYY-MM-DD (recebido ${JSON.stringify(value)}).` };
    return { value: value.trim() };
  }
};

/**
 * Valida um valor contra a regra. `null` so passa com `rule.nullable`.
 * @returns {{value: *}|{error: string}}
 */
function checkValue(value, rule, label) {
  if (value === null) {
    return rule.nullable ? { value: null } : { error: `\`${label}\` não aceita null.` };
  }
  return CHECKERS[rule.type](value, rule, label);
}

/**
 * Allow-list + validacao. So as chaves de `rules` presentes (≠ undefined) em
 * `src` entram no body.
 *
 * @param {object} src - argumentos (ou sub-objeto, ex.: `args.rider`)
 * @param {Object<string, object>} rules - { campo: { type, min, max, gt, values, nullable, maxLength, nonBlank, trim } }
 * @param {string} [prefix] - prefixo das mensagens (ex.: 'rider.')
 * @returns {{body: object}|{error: string}}
 */
function pickFields(src, rules, prefix = '') {
  const body = {};
  const source = src && typeof src === 'object' ? src : {};
  for (const [field, rule] of Object.entries(rules)) {
    if (source[field] === undefined) continue;
    const r = checkValue(source[field], rule, `${prefix}${field}`);
    if (r.error) return { error: r.error };
    body[field] = r.value;
  }
  return { body };
}

/** Campos ausentes (undefined/null/'') entre os obrigatorios. */
function missingFields(src, required, prefix = '') {
  const source = src && typeof src === 'object' ? src : {};
  return required.filter(f => isBlank(source[f])).map(f => `\`${prefix}${f}\``);
}

const MONEY = { type: 'number', min: 0 };

/** Regras dos campos de topo do contrato (POST /contracts e PUT /contracts/{id}/full). */
const CONTRACT_RULES = {
  name: { type: 'string', nonBlank: true, trim: true, maxLength: 255 },
  client_id: { type: 'int', min: 1 },
  contract_type_id: { type: 'int', min: 1 },
  contract_duration: { type: 'int', min: 1, max: 120, nullable: true },
  automatic_renewal: { type: 'bool' },
  billing_in_batch: { type: 'bool' },
  automatic_billing: { type: 'bool' },
  billing_days_before: { type: 'int', min: 0, max: 28, nullable: true },
  // So Livre e SaaS/Produto (fora delas a API responde 400).
  permit_appointments_readjustment: { type: 'bool' },
  technical_observations: { type: 'string', maxLength: 5000 }
};

/** Campos so de Livre e so de Por atendimento (spec 2026-12-14-contratos-livre-por-atendimento-escrita). */
const FREE_RIDER_RULES = {
  max_equipments: { type: 'int', min: 0, max: 999999999, nullable: true },
  additional_equipment_value: MONEY
};
const PER_TICKET_RIDER_RULES = {
  qtd_tickets: { type: 'int', min: 0, max: 2147483647 },
  surplus_ticket_value: MONEY
};
/** Os 4 campos de modalidade (Livre + Por atendimento), reaproveitados pelas escritas de aditivo. */
const MODALITY_RIDER_RULES = { ...FREE_RIDER_RULES, ...PER_TICKET_RIDER_RULES };

/** Regras do aditivo 1.0 (`rider`) no create/full. */
const CONTRACT_RIDER_RULES = {
  start_date: { type: 'date' },
  duration: { type: 'int', min: 1, max: 120 },
  period: { type: 'enum', values: PERIODS },
  closing_period: { type: 'enum', values: PERIODS },
  // 0 (antecipada) so em Livre e SaaS/Produto; Livre exige o campo (a API nao aplica o padrao 1 la).
  billing: { type: 'enum', values: [0, 1] },
  due_day: { type: 'int', min: 1, max: 28 },
  value: MONEY,
  discount_value: MONEY,
  qtd_hours: { type: 'number', gt: 0 },
  surplus_hour_value: MONEY,
  // So Credito: valor adicional mensal (opcional, vazio grava 0) e valores-hora (obrigatorios em Credito; a API valida).
  tax: MONEY,
  internal_value: MONEY,
  external_value: MONEY,
  remote_value: MONEY,
  // So Horas cumulativas (obrigatorio la; a API valida o teto: ciclo de reajuste / ciclo de fechamento).
  accumulation_cycle: { type: 'int', min: 1, max: 120 },
  // So Livre (max_equipments, additional_equipment_value) e so Por atendimento (qtd_tickets, surplus_ticket_value).
  ...MODALITY_RIDER_RULES,
  description: { type: 'string', maxLength: 5000 }
};

const CREATE_REQUIRED = ['name', 'client_id', 'contract_type_id'];
// So o comum a todas as modalidades (D1 da spec de Credito): o MCP nao conhece a modalidade do
// contract_type_id sem uma leitura extra; os obrigatorios por modalidade (qtd_hours/
// surplus_hour_value em Horas, valores-hora em Credito, billing em Livre, qtd_tickets/
// surplus_ticket_value em Por atendimento) a API recusa campo a campo (422 traduzido).
// `value` OU `items` (SaaS/Produto): conferido a parte em `riderValueOrItems`.
const CREATE_RIDER_REQUIRED = ['start_date', 'period', 'closing_period', 'due_day'];

const VALUE_WITH_ITEMS_ERROR = 'Em SaaS/Produto não envie `value`: o valor do aditivo é a soma de quantidade × valor unitário dos itens.';

/**
 * `rider.items` (SaaS/Produto) validado, ou `{}` quando ausente. Recusa `value` junto.
 * Require tardio: `riderItems.js` reusa `checkValue` deste arquivo (dependencia circular).
 */
function riderValueOrItems(rawRider, mode) {
  const hasItems = rawRider.items !== undefined;
  if (!hasItems) {
    return mode === 'create' && isBlank(rawRider.value)
      ? { error: 'Informe `rider.value` (valor mensal; em Crédito, crédito mensal) ou, em SaaS/Produto, `rider.items` (itens do aditivo).' }
      : {};
  }
  if (rawRider.value !== undefined) return { error: VALUE_WITH_ITEMS_ERROR };
  const { buildRiderItems } = require('./riderItems');
  const items = buildRiderItems(rawRider.items, { prefix: 'rider.items' });
  return items.error ? items : { items: items.body };
}

function buildRider(rawRider, mode) {
  if (rawRider === null && mode === 'full') return { rider: null };
  if (rawRider === undefined) return mode === 'create' ? { error: '`rider` é obrigatório (aditivo 1.0 do contrato).' } : {};
  if (typeof rawRider !== 'object' || Array.isArray(rawRider) || rawRider === null) {
    return { error: '`rider` deve ser um objeto com os campos do aditivo 1.0.' };
  }
  if (mode === 'create') {
    const missing = missingFields(rawRider, CREATE_RIDER_REQUIRED, 'rider.');
    if (missing.length > 0) return { error: `Campos obrigatórios do aditivo ausentes: ${missing.join(', ')}.` };
  }
  const items = riderValueOrItems(rawRider, mode);
  if (items.error) return items;
  const picked = pickFields(rawRider, CONTRACT_RIDER_RULES, 'rider.');
  if (picked.error) return picked;
  return { rider: items.items ? { ...picked.body, items: items.items } : picked.body };
}

/**
 * Corpo de create_contract / update_contract_full.
 * @param {object} args
 * @param {{mode: 'create'|'full'}} opts
 * @returns {{body: object}|{error: string}}
 */
function buildContractBody(args, { mode }) {
  if (mode === 'create') {
    const missing = missingFields(args, CREATE_REQUIRED);
    if (missing.length > 0) return { error: `Campos obrigatórios ausentes: ${missing.join(', ')}.` };
  }
  const top = pickFields(args, CONTRACT_RULES);
  if (top.error) return top;
  const riderResult = buildRider(args.rider, mode);
  if (riderResult.error) return riderResult;
  const body = { ...top.body };
  if (riderResult.rider !== undefined) body.rider = riderResult.rider;

  if (mode === 'create' && isBlank(body.contract_duration) && isBlank(body.rider?.duration)) {
    return { error: 'Informe `contract_duration` (vigência em meses, 1 a 120) ou, para vigência indeterminada (`contract_duration: null`), `rider.duration` (ciclo de reajuste).' };
  }
  if (mode === 'full' && Object.keys(body).length === 0) {
    return { error: 'Nenhum campo para alterar. Informe ao menos um campo do contrato ou do `rider`.' };
  }
  return { body };
}

function riderItemsSchemaLazy(description) {
  return require('./riderItems').riderItemsSchema(description);
}

/** Schema dos 4 campos de Livre e Por atendimento (create/full, aditivos e update_contract). */
function modalityRiderSchemaProps() {
  return {
    max_equipments: { type: ['number', 'null'], description: 'SÓ Livre: máximo de equipamentos (inteiro de 0 a 999.999.999; opcional, null grava 0).' },
    additional_equipment_value: { type: 'number', description: 'SÓ Livre: valor por equipamento adicional (≥ 0; opcional, vazio grava 0).' },
    qtd_tickets: { type: 'number', description: 'SÓ Por atendimento (obrigatório lá): franquia de atendimentos (tickets) por ciclo de fechamento (inteiro ≥ 0).' },
    surplus_ticket_value: { type: 'number', description: 'SÓ Por atendimento (obrigatório lá): valor do atendimento excedente (≥ 0).' }
  };
}

const PERIOD_DESCRIPTION = 'em meses: 1 (mensal), 2 (bimestral), 3 (trimestral), 6 (semestral) ou 12 (anual)';

/** Propriedades de schema compartilhadas por create_contract e update_contract_full. */
function contractBodySchemaProps() {
  return {
    name: { type: 'string', description: 'Nome do contrato (até 255 caracteres).' },
    client_id: { type: 'number', description: 'ID do cliente (search_client). Precisa estar ativo e no grupo técnico do agente.' },
    contract_type_id: { type: 'number', description: 'ID do tipo de contrato (list_contract_types) de modalidade Livre, Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). Tipo Compartilhado: envie também subcontracts (cria um grupo de contrato).' },
    contract_duration: { type: ['number', 'null'], description: 'Vigência em meses (1 a 120). null = indeterminada (aí rider.duration é obrigatório).' },
    automatic_renewal: { type: 'boolean', description: 'Renovação automática. Horas cumulativas e Por atendimento não têm renovação automática: true dá erro (false é aceito).' },
    billing_in_batch: { type: 'boolean', description: 'Faturamento em lote.' },
    automatic_billing: { type: 'boolean', description: 'Faturamento automático (exige billing_days_before). Com a integração Asaas ativa na organização, ligar (true) exige o cadastro completo do cliente: endereço (create_client_address), CPF/CNPJ e e-mail financeiro (update_client: social_revenue, email_financial) e a integração Asaas do cliente (só pelo portal).' },
    billing_days_before: { type: ['number', 'null'], description: 'Faturar quantos dias antes do vencimento (0 a 28). Obrigatório com automatic_billing: true.' },
    permit_appointments_readjustment: { type: 'boolean', description: 'SÓ Livre e SaaS/Produto: permitir apontar com reajuste pendente. Em outra modalidade, não envie.' },
    technical_observations: { type: 'string', description: 'Observações técnicas (até 5000 caracteres).' },
    rider: {
      type: ['object', 'null'],
      description: 'Aditivo 1.0 do contrato (adendo). Comum: start_date, period, closing_period, due_day e value (em SaaS/Produto, items no lugar de value). Horas e Horas cumulativas: qtd_hours e surplus_hour_value (+ accumulation_cycle em Horas cumulativas). Crédito: internal_value, external_value e remote_value (obrigatórios) e tax (opcional); o início é sempre o dia 1 do mês. SaaS/Produto: items (nome, quantidade, valor unitário) e NÃO value; closing_period sempre 1; o início vale o dia enviado (1 a 28). Livre: billing OBRIGATÓRIO (0 antecipada ou 1 postecipada); closing_period sempre 1; o início vale o dia enviado (1 a 28); max_equipments e additional_equipment_value opcionais. Por atendimento (Por ticket na API): qtd_tickets e surplus_ticket_value OBRIGATÓRIOS; billing só 1; o início é sempre o dia 1 do mês.',
      properties: {
        start_date: { type: 'string', description: 'Início (YYYY-MM-DD). Em Crédito, Horas, Horas cumulativas e Por atendimento a API usa o dia 1 do mês informado; em Livre e SaaS/Produto vale o dia enviado (1 a 28).' },
        duration: { type: 'number', description: 'Ciclo de reajuste em meses (1 a 120). Sem ele, o ciclo é a vigência.' },
        period: { type: 'number', enum: PERIODS, description: `Ciclo de faturamento ${PERIOD_DESCRIPTION}.` },
        closing_period: { type: 'number', enum: PERIODS, description: `Ciclo de fechamento ${PERIOD_DESCRIPTION}; múltiplo do ciclo de faturamento. Em Livre e SaaS/Produto, sempre 1.` },
        billing: { type: 'number', enum: [0, 1], description: 'Cobrança: 0 = antecipada, 1 = postecipada. OBRIGATÓRIO em Livre (0 ou 1). Antecipada (0) só em Livre e SaaS/Produto; nas demais só 1 (padrão 1 quando omitido).' },
        due_day: { type: 'number', description: 'Dia de vencimento (1 a 28).' },
        value: { type: 'number', description: 'Valor mensal (em Crédito: crédito mensal). NÃO envie em SaaS/Produto (o valor é a soma dos itens).' },
        discount_value: { type: 'number', description: 'Desconto em valor (R$). Em Livre, segue o tipo de desconto já gravado no contrato (get_contract mostra R$ ou %); se for percentual, envie a fração (0.1 = 10%).' },
        qtd_hours: { type: 'number', description: 'SÓ Horas e Horas cumulativas (obrigatório lá): horas por ciclo de fechamento (maior que zero).' },
        surplus_hour_value: { type: 'number', description: 'SÓ Horas e Horas cumulativas (obrigatório lá): valor da hora excedente (≥ 0).' },
        tax: { type: 'number', description: 'SÓ Crédito: valor adicional mensal (≥ 0, opcional; vazio grava 0).' },
        internal_value: { type: 'number', description: 'SÓ Crédito (obrigatório lá): valor da hora interna (≥ 0).' },
        external_value: { type: 'number', description: 'SÓ Crédito (obrigatório lá): valor da hora externa (≥ 0).' },
        remote_value: { type: 'number', description: 'SÓ Crédito (obrigatório lá): valor da hora remota (≥ 0).' },
        accumulation_cycle: { type: 'number', description: 'SÓ Horas cumulativas (obrigatório lá): ciclo de acúmulo de horas — quantos ciclos de fechamento as horas não usadas valem como crédito. Inteiro de 1 a 120, no máximo o ciclo de reajuste dividido pelo ciclo de fechamento.' },
        items: riderItemsSchemaLazy('SÓ SaaS/Produto (obrigatório lá, no lugar de value): itens do aditivo, ex.: [{"name":"Licença Pro","qtd":10,"value":30}]. O valor do aditivo é a soma de qtd × value. Na edição completa (update_contract_full), é a lista COMPLETA: item com id é mantido/atualizado, sem id é criado, e item gravado fora da lista seria removido (o MCP só remove com remove_item_ids).'),
        ...modalityRiderSchemaProps(),
        description: { type: 'string', description: 'Descrição do aditivo.' }
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Grupo de contrato (Compartilhado) — spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos.
// Franquia (`value`), adicional mensal (`tax`) e desconto ficam no grupo e sao espelhados nos
// subcontratos; so os valores-hora sao por subcontrato (`subcontracts[]`, enviado como `contracts`).
// Os campos de outras modalidades a API IGNORA em silencio no grupo: o MCP recusa localmente (D6).
// ---------------------------------------------------------------------------

/** Dica comum: onde ficam os valores-hora no grupo. */
const GROUP_HOUR_VALUES_HINT = 'no grupo, valores-hora vão em `subcontracts[]`, por subcontrato (internal_value, external_value, remote_value)';

/** Campos de outras modalidades que a API ignoraria no aditivo de grupo. */
const GROUP_FOREIGN_RIDER_FIELDS = [
  'items', 'qtd_hours', 'surplus_hour_value', 'accumulation_cycle',
  'max_equipments', 'additional_equipment_value', 'qtd_tickets', 'surplus_ticket_value'
];
const HOUR_VALUE_FIELDS = ['internal_value', 'external_value', 'remote_value'];

/** Regras do aditivo de grupo (POST riders; `start_date`/`contract_duration` ficam no slice, por tipo). */
const GROUP_RIDER_RULES = {
  duration: CONTRACT_RIDER_RULES.duration,
  period: CONTRACT_RIDER_RULES.period,
  closing_period: CONTRACT_RIDER_RULES.closing_period,
  due_day: CONTRACT_RIDER_RULES.due_day,
  value: MONEY,
  tax: MONEY,
  discount_value: MONEY,
  description: CONTRACT_RIDER_RULES.description
};

/** Regras do aditivo 1.0 do grupo (create/full): billing so 1 (postecipada) em Compartilhado. */
const GROUP_CONTRACT_RIDER_RULES = {
  start_date: { type: 'date' },
  ...GROUP_RIDER_RULES,
  billing: { type: 'enum', values: [1] }
};

/** Campos de topo do grupo (POST /contract-groups e PUT /full): sem `permit_appointments_readjustment`. */
const GROUP_RULES = Object.fromEntries(Object.entries(CONTRACT_RULES).filter(([field]) => field !== 'permit_appointments_readjustment'));

/** "`rider.a`, `rider.b`" */
function fieldList(fields, prefix) {
  return fields.map(f => `\`${prefix}${f}\``).join(', ');
}

/**
 * Recusa local dos campos que a API ignoraria no grupo (D6). `src` = args ou `args.rider`.
 * @returns {{error: string}|null}
 */
function rejectGroupForeignFields(src, { prefix = '', hourValuesAtRoot = true } = {}) {
  const source = src && typeof src === 'object' ? src : {};
  const hourValues = hourValuesAtRoot ? HOUR_VALUE_FIELDS.filter(f => source[f] !== undefined) : [];
  if (hourValues.length > 0) {
    return { error: `${fieldList(hourValues, prefix)} não vale no grupo de contrato: ${GROUP_HOUR_VALUES_HINT}.` };
  }
  const foreign = GROUP_FOREIGN_RIDER_FIELDS.filter(f => source[f] !== undefined);
  if (foreign.length > 0) {
    return {
      error: `${fieldList(foreign, prefix)} não vale no grupo de contrato (Compartilhado): a API ignoraria. ` +
        `No grupo, o aditivo tem value (crédito mensal), tax (valor adicional mensal), discount_value (R$) e description; ${GROUP_HOUR_VALUES_HINT}.`
    };
  }
  return null;
}

const SUBCONTRACT_VALUE_RULES = { internal_value: MONEY, external_value: MONEY, remote_value: MONEY };
const SUBCONTRACT_NAME_RULE = { type: 'string', nonBlank: true, trim: true, maxLength: 255 };

/**
 * Modos de `subcontracts[]` (o que cada rota aceita):
 * - rider-create: `{id, valores-hora?}` (POST riders; sem id = recusa, dica create_contract_subcontract)
 * - rider-update: `{id, name?, valores-hora?}` (PUT riders; sem `deleted`, sem item novo — D3)
 * - group-create: `{name, allow_appointment?, 3 valores-hora}` (POST /contract-groups; sem id)
 * - group-full: com id edita (`name?`, `allow_appointment?`, valores-hora?); sem id cria (name + 3 valores-hora)
 * - readjust: `{id, valores-hora?}`
 */
const SUBCONTRACT_MODES = {
  'rider-create': { id: 'required', rules: SUBCONTRACT_VALUE_RULES },
  'rider-update': { id: 'required', rules: { name: SUBCONTRACT_NAME_RULE, ...SUBCONTRACT_VALUE_RULES } },
  'group-create': { id: 'forbidden', rules: { name: SUBCONTRACT_NAME_RULE, allow_appointment: { type: 'bool' }, ...SUBCONTRACT_VALUE_RULES } },
  'group-full': { id: 'optional', rules: { name: SUBCONTRACT_NAME_RULE, allow_appointment: { type: 'bool' }, ...SUBCONTRACT_VALUE_RULES } },
  readjust: { id: 'required', rules: SUBCONTRACT_VALUE_RULES }
};

const NEW_SUBCONTRACT_REQUIRED = ['name', ...HOUR_VALUE_FIELDS];

const MISSING_ID_HINTS = {
  'rider-create': 'para incluir subcontrato, use `create_contract_subcontract`; aqui cada item precisa do `id` de um subcontrato do grupo (get_contract_group)',
  'rider-update': 'para incluir subcontrato, use `create_contract_subcontract`; aqui cada item precisa do `id` de um subcontrato do grupo (get_contract_group)',
  readjust: 'cada item precisa do `id` de um subcontrato ativo do grupo (get_contract_group)'
};

/** Chave fora das regras do modo: dica do lugar certo. */
function unknownSubcontractKey(key, mode, label) {
  if (key === 'deleted') return `\`${label}.deleted\` não é aceito: para remover um subcontrato, use \`delete_contract_subcontract\` (cancela com a data de hoje).`;
  if (key === 'allow_appointment') return `\`${label}.allow_appointment\` não é aceito aqui: Permitir apontar muda com \`update_contract_subcontract\`.`;
  if (key === 'name') return `\`${label}.name\` não é aceito aqui: o nome do subcontrato muda com \`update_contract_rider\` (contract_group_id + subcontracts).`;
  if (key === 'id' && mode === 'group-create') return `\`${label}.id\` não é aceito na criação do grupo: todos os subcontratos são novos.`;
  return `\`${label}.${key}\` não é aceito em subcontracts.`;
}

function checkSubcontractId(raw, mode, label) {
  const { id } = SUBCONTRACT_MODES[mode];
  if (raw.id === undefined || raw.id === null) {
    return id === 'required' ? { error: `\`${label}\` sem \`id\`: ${MISSING_ID_HINTS[mode]}.` } : { value: undefined };
  }
  if (id === 'forbidden') return { error: unknownSubcontractKey('id', mode, label) };
  return checkValue(raw.id, { type: 'int', min: 1 }, `${label}.id`);
}

function buildSubcontract(raw, mode, label) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: `\`${label}\` deve ser um objeto.` };
  const { rules } = SUBCONTRACT_MODES[mode];
  const unknown = Object.keys(raw).find(k => k !== 'id' && !(k in rules));
  if (unknown) return { error: unknownSubcontractKey(unknown, mode, label) };
  const id = checkSubcontractId(raw, mode, label);
  if (id.error) return id;
  const isNew = id.value === undefined;
  if (isNew && (mode === 'group-create' || mode === 'group-full')) {
    const missing = missingFields(raw, NEW_SUBCONTRACT_REQUIRED, `${label}.`);
    if (missing.length > 0) return { error: `Subcontrato novo exige nome e os 3 valores-hora; faltam: ${missing.join(', ')}.` };
  }
  const picked = pickFields(raw, rules, `${label}.`);
  if (picked.error) return picked;
  return { body: isNew ? picked.body : { id: id.value, ...picked.body } };
}

/**
 * `subcontracts[]` validado no formato da API (`contracts`). Recusa id repetido.
 * @param {*} raw
 * @param {'rider-create'|'rider-update'|'group-create'|'group-full'|'readjust'} mode
 * @param {string} [label] - prefixo das mensagens
 * @returns {{body: object[]}|{error: string}}
 */
function buildSubcontracts(raw, mode, label = 'subcontracts') {
  if (!Array.isArray(raw)) return { error: `\`${label}\` deve ser uma lista de subcontratos.` };
  if (raw.length === 0 && (mode === 'group-create' || mode === 'group-full')) {
    return { error: `\`${label}\` precisa de ao menos 1 subcontrato (nome e os 3 valores-hora).` };
  }
  const body = [];
  const seen = new Set();
  for (const [index, item] of raw.entries()) {
    const r = buildSubcontract(item, mode, `${label}[${index}]`);
    if (r.error) return r;
    if (r.body.id !== undefined) {
      if (seen.has(r.body.id)) return { error: `O subcontrato #${r.body.id} aparece mais de uma vez em \`${label}\`.` };
      seen.add(r.body.id);
    }
    body.push(r.body);
  }
  return { body };
}

function buildGroupRider(rawRider, mode) {
  if (rawRider === undefined) return mode === 'create' ? { error: '`rider` é obrigatório (aditivo 1.0 do grupo).' } : {};
  if (!rawRider || typeof rawRider !== 'object' || Array.isArray(rawRider)) {
    return { error: '`rider` deve ser um objeto com os campos do aditivo 1.0 do grupo.' };
  }
  const foreign = rejectGroupForeignFields(rawRider, { prefix: 'rider.' });
  if (foreign) return foreign;
  if (mode === 'create') {
    const missing = missingFields(rawRider, [...CREATE_RIDER_REQUIRED, 'value'], 'rider.');
    if (missing.length > 0) return { error: `Campos obrigatórios do aditivo ausentes: ${missing.join(', ')}.` };
  }
  const picked = pickFields(rawRider, GROUP_CONTRACT_RIDER_RULES, 'rider.');
  return picked.error ? picked : { rider: picked.body };
}

/**
 * Corpo de create_contract (com `subcontracts`, mode 'create') e update_contract_full com
 * `contract_group_id` (mode 'full'). `subcontracts` vira `contracts`.
 * @returns {{body: object}|{error: string}}
 */
/** Recusas e obrigatorios de topo do corpo de grupo; `null` quando ok. */
function groupBodyPrecheck(args, mode) {
  if (args.permit_appointments_readjustment !== undefined) {
    return { error: '`permit_appointments_readjustment` não vale no grupo de contrato (só em Livre e SaaS/Produto).' };
  }
  const missing = mode === 'create' ? missingFields(args, CREATE_REQUIRED) : [];
  return missing.length > 0 ? { error: `Campos obrigatórios ausentes: ${missing.join(', ')}.` } : null;
}

function buildContractGroupBody(args, { mode }) {
  const precheck = groupBodyPrecheck(args, mode);
  if (precheck) return precheck;
  const top = pickFields(args, GROUP_RULES);
  if (top.error) return top;
  const riderResult = buildGroupRider(args.rider === null ? undefined : args.rider, mode);
  if (riderResult.error) return riderResult;
  const body = { ...top.body };
  if (riderResult.rider !== undefined) body.rider = riderResult.rider;
  if (args.subcontracts !== undefined) {
    const subs = buildSubcontracts(args.subcontracts, mode === 'create' ? 'group-create' : 'group-full');
    if (subs.error) return subs;
    body.contracts = subs.body;
  }
  if (mode === 'create' && isBlank(body.contract_duration) && isBlank(body.rider?.duration)) {
    return { error: 'Informe `contract_duration` (vigência em meses, 1 a 120) ou, para vigência indeterminada (`contract_duration: null`), `rider.duration` (ciclo de reajuste).' };
  }
  if (mode === 'full' && Object.keys(body).length === 0) {
    return { error: 'Nenhum campo para alterar. Informe ao menos um campo do grupo, do `rider` ou `subcontracts`.' };
  }
  return { body };
}

/** Schema de `subcontracts` (itens) por modo. */
function subcontractsSchema(description, mode) {
  const valueProps = {
    internal_value: { type: 'number', description: 'Valor da hora interna (≥ 0).' },
    external_value: { type: 'number', description: 'Valor da hora externa (≥ 0).' },
    remote_value: { type: 'number', description: 'Valor da hora remota (≥ 0).' }
  };
  const idProp = { id: { type: 'number', description: 'ID do subcontrato (get_contract_group, lista de subcontratos).' } };
  const nameProp = { name: { type: 'string', description: 'Nome do subcontrato (até 255 caracteres, sem repetir no grupo).' } };
  const allowProp = { allow_appointment: { type: 'boolean', description: 'Permitir apontar neste subcontrato (padrão true).' } };
  const byMode = {
    'rider-create': { properties: { ...idProp, ...valueProps }, required: ['id'] },
    'rider-update': { properties: { ...idProp, ...nameProp, ...valueProps }, required: ['id'] },
    'group-create': { properties: { ...nameProp, ...allowProp, ...valueProps }, required: ['name', ...HOUR_VALUE_FIELDS] },
    'group-full': { properties: { ...idProp, ...nameProp, ...allowProp, ...valueProps } },
    readjust: { properties: { ...idProp, ...valueProps }, required: ['id'] }
  };
  return { type: 'array', description, items: { type: 'object', ...byMode[mode] } };
}

module.exports = {
  PERIODS,
  CONTRACT_RULES,
  CONTRACT_RIDER_RULES,
  MODALITY_RIDER_RULES,
  CREATE_RIDER_REQUIRED,
  VALUE_WITH_ITEMS_ERROR,
  checkValue,
  pickFields,
  missingFields,
  buildContractBody,
  contractBodySchemaProps,
  modalityRiderSchemaProps,
  GROUP_HOUR_VALUES_HINT,
  GROUP_RIDER_RULES,
  GROUP_CONTRACT_RIDER_RULES,
  GROUP_FOREIGN_RIDER_FIELDS,
  HOUR_VALUE_FIELDS,
  rejectGroupForeignFields,
  buildSubcontracts,
  buildContractGroupBody,
  subcontractsSchema
};
