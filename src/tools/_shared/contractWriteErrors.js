/**
 * Erros comuns das tools de escrita/leitura de contrato (spec 2026-11-25-contratos-horas-criar-aditivos-
 * notificacoes-deslocamentos; Credito e pendencias do faturamento automatico: spec 2026-12-01-contratos-credito-
 * escrita-pendencias-faturamento-automatico; Livre e Por atendimento: spec 2026-12-14-contratos-livre-por-
 * atendimento-escrita). A API grava Livre, Credito, Horas, Horas cumulativas, SaaS/Produto e Por atendimento
 * pelas rotas /contracts; Compartilhado (grupo de contrato) tem rotas proprias em /contract-groups (spec
 * 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos) e so volta 422 de modalidade quando chega
 * pela rota de contrato.
 *
 * Os 422 do concern `ContractWritable` da API v2 se repetem em praticamente
 * todas as rotas de escrita (modalidade, cancelado, inativo, vencido, sem
 * aditivo ativo, tipo invalido). Aqui fica o mapeamento `detail` → mensagem
 * acionavel em pt-BR; cada slice injeta os 422 especificos da sua rota
 * (`specific`), avaliados ANTES dos comuns. Os 422 vem 42202 (regra do model) ou
 * 42201 (validadores de corpo, ex.: `FreeRider`/`PerTicketRider`) — o mapeamento e
 * pelo status 422 + `detail`, nunca por error_code, entao os dois caem no mesmo lugar.
 *
 * O MCP NAO replica a regra de modalidade no cliente: quando a API liberar
 * outra modalidade, o 422 deixa de vir e a tool passa a funcionar sem release.
 */

const { apiFailureResponse, extractApiErrorCode, extractApiErrorDetail, toolErrorResponse } = require('./errors');
const { ValidationError } = require('./validators');
const {
  contractsLicenseErrorResponse, contractApiErrorResponse, contractsAccessDeniedResponse
} = require('./contractShared');

/** Mensagens (strings) de um campo do `detail`. */
function detailMessages(detail, key) {
  return [detail?.[key]].flat().filter(m => typeof m === 'string');
}

/** `key` = '*' procura em qualquer campo do `detail`. */
function detailIncludes(detail, key, fragment) {
  if (!detail || typeof detail !== 'object') return false;
  const keys = key === '*' ? Object.keys(detail) : [key];
  return keys.some(k => detailMessages(detail, k).some(m => m.includes(fragment)));
}

/**
 * 422 `modality` "not supported" na rota /contracts: so Compartilhado (grupo de contrato) chega aqui, e o
 * grupo tem rotas proprias. O nome historico (ONLY_HOURS_MESSAGE) fica por compatibilidade de import.
 */
const ONLY_HOURS_MESSAGE =
  'Contrato **Compartilhado** (grupo de contrato) é gravado pelas rotas de grupo: informe `contract_group_id` ' +
  '(linha "· grupo" de `list_contracts`) em vez de `contract_id`. Para criar um grupo, use `create_contract` com ' +
  '`subcontracts` (ao menos um subcontrato, com os 3 valores-hora).';

/** Contrato-membro (subcontrato) de grupo: a operacao vai pelo grupo. */
const SHARED_MEMBER_MESSAGE =
  'O ID é de um subcontrato (contrato-membro) de grupo de contrato (Compartilhado). Subcontratos são alterados pelo ' +
  'grupo: informe `contract_group_id` (ache o grupo na linha "· grupo" de `list_contracts`; `get_contract_group` ' +
  'lista os subcontratos). Permitir apontar de um subcontrato: `update_contract_subcontract`.';

/** 422 `automatic_renewal`: cita a modalidade do texto da API (en.yml `*_automatic_renewal_not_available`). */
function automaticRenewalMessage(msg) {
  const text = String(msg);
  let subject = 'Contratos de **Horas cumulativas** e **Por atendimento** não têm';
  if (text.includes('Per ticket')) subject = 'Contrato **Por atendimento** não tem';
  else if (text.includes('Cumulative')) subject = 'Contrato de **Horas cumulativas** não tem';
  return `${subject} renovação automática: envie \`automatic_renewal: false\` ou omita o campo.`;
}

/**
 * 422 de `automatic_billing` ao ligar o faturamento automatico com Asaas ativo na
 * organizacao e cadastro do cliente incompleto. Texto da API: en "Complete the client
 * registration to enable automatic billing. Missing: ..." / pt "Complete o cadastro do
 * cliente ... Falta: ...". Cada item da lista vira a acao correspondente; item
 * desconhecido (ou lista ausente) cai nas acoes completas. A mensagem crua vai ao fim.
 */
const PENDENCY_ACTIONS = [
  { labels: ['address', 'endereço'], action: 'endereço: `create_client_address`' },
  { labels: ['cpf/cnpj'], action: 'CPF/CNPJ: `update_client` (`social_revenue`)' },
  { labels: ['main sending email', 'e-mail principal de envio'], action: 'e-mail principal de envio: `update_client` (`email_financial`)' },
  { labels: ['asaas integration', 'integração asaas'], action: 'integração Asaas do cliente: só pelo portal do TiFlux' }
];

const ALL_PENDENCY_ACTIONS = PENDENCY_ACTIONS.map(p => p.action);

/** Acoes para os itens de "Missing:"/"Falta:"; todas se algum item nao for reconhecido. */
function pendencyActions(msg) {
  const text = String(msg);
  const marker = ['Missing:', 'Falta:'].find(m => text.includes(m));
  if (!marker) return ALL_PENDENCY_ACTIONS;
  const items = text.slice(text.lastIndexOf(marker) + marker.length).split(',').map(i => i.trim().replace(/\.$/, '').toLowerCase()).filter(Boolean);
  const actions = items.map(item => PENDENCY_ACTIONS.find(p => p.labels.includes(item))?.action);
  if (actions.length === 0 || actions.includes(undefined)) return ALL_PENDENCY_ACTIONS;
  return [...new Set(actions)];
}

const AUTOMATIC_BILLING_PENDENCIES_MESSAGE = (msg) =>
  'O cliente não tem o cadastro completo exigido pelo faturamento automático (integração Asaas ativa na organização). ' +
  `**Como resolver:** ${pendencyActions(msg).join('; ')}. Depois ligue o faturamento automático de novo. ` +
  `(API: ${msg})`;

/**
 * 422 do grupo de contrato e dos subcontratos (spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos;
 * mensagens literais em api-analysis.md da spec). Fragmentos exclusivos das rotas /contract-groups.
 */
const GROUP_422 = [
  {
    key: '*', fragment: 'has appointments in this rider',
    message: 'O subcontrato tem apontamentos neste aditivo: nome e valores-hora não mudam mais nele. Para mudar o valor da hora, gere um novo aditivo do grupo com `create_contract_rider` (contract_group_id + subcontracts).'
  },
  {
    key: '*', fragment: 'is not a contract of this contract group',
    message: 'O subcontrato não pertence ao grupo ou não está ativo no último aditivo. Confira os subcontratos com `get_contract_group`; para incluir um novo, use `create_contract_subcontract`.'
  },
  {
    key: '*', fragment: 'only existing contract',
    message: 'Não dá para remover o único subcontrato ativo do grupo. Para encerrar o grupo inteiro, use `cancel_contract` com `contract_group_id`.'
  },
  {
    key: '*', fragment: 'mandatory to contain at least 1 registered contract',
    message: 'O grupo precisa manter ao menos 1 subcontrato ativo.'
  },
  {
    key: '*', fragment: 'Contract group empty',
    message: 'O grupo precisa de ao menos 1 subcontrato em `subcontracts` (nome e os 3 valores-hora).'
  },
  {
    key: '*', fragment: 'name duplicate',
    message: 'Já existe um subcontrato ativo com esse nome no grupo. Use outro nome.'
  },
  {
    key: '*', fragment: 'must list every active contract',
    message: (msg) => `O reajuste de grupo precisa listar TODOS os subcontratos ativos do grupo em \`subcontracts\` (${msg}). Confira com \`get_contract_group\` ou envie \`percentage\` para o MCP completar os ausentes.`
  },
  {
    key: '*', fragment: 'Percentage discount is not allowed',
    message: 'Neste tipo de contrato (inclusive grupo Compartilhado) o desconto é só em R$: envie `discount_value` em reais.'
  },
  {
    key: '*', fragment: 'Contract group not found',
    message: 'Grupo de contrato não encontrado nesta organização. Confira o ID na linha "· grupo" de `list_contracts`.'
  },
  {
    key: '*', fragment: 'already been readjusted',
    message: 'O grupo já foi reajustado (o `rider_id` não é mais o último aditivo). Confira os pendentes em `list_contract_readjustments`.'
  }
];

/** Rotulos dos campos de `contracts[N].campo` (subcontratos). */
const SUBCONTRACT_FIELD_LABELS = {
  internal_value: 'hora interna',
  external_value: 'hora externa',
  remote_value: 'hora remota',
  name: 'nome',
  id: 'ID',
  allow_appointment: 'Permitir apontar'
};

const SUBCONTRACT_KEY = /^contracts\[(\d+)\](?:\.(\w+))?$/;

/**
 * Rotulo do subcontrato de uma chave `contracts[N]`. A API usa a POSICAO na lista enviada (validador, PUT,
 * POST /contract-groups) ou o ID do contrato (cascata do POST riders e do cancel) — o slice diz qual em `ref.mode`:
 * 'position' | 'id' | 'auto' (ID quando N e um subcontrato conhecido; senao posicao).
 *
 * @param {number} n
 * @param {{mode: string, sent?: Array<number|undefined>, sentNames?: string[], names?: Map<number,string>}} ref
 */
function describeSubcontract(n, ref) {
  const sent = ref.sent || [];
  const names = ref.names || new Map();
  let id = null;
  if (ref.mode === 'id') id = n;
  else if (ref.mode === 'auto' && (names.has(n) || sent.includes(n))) id = n;
  else id = sent[n] ?? null;
  if (id === null) {
    const sentName = ref.sentNames?.[n];
    return sentName ? `subcontrato "${sentName}"` : `subcontrato na posição ${n} da lista`;
  }
  const name = names.get(id);
  const nameTag = name ? ` (${name})` : '';
  return `subcontrato #${id}${nameTag}`;
}

/**
 * Mapeamentos comuns. `key` = campo do detail ('*' = qualquer), `fragment` =
 * trecho da mensagem em ingles, `message` = texto ou `(msg, ctx) => texto`.
 */
const COMMON_422 = [
  { key: 'modality', fragment: '(shared)', message: SHARED_MEMBER_MESSAGE },
  { key: 'modality', fragment: 'not supported', message: ONLY_HOURS_MESSAGE },
  { key: 'automatic_billing', fragment: 'Complete the client registration', message: AUTOMATIC_BILLING_PENDENCIES_MESSAGE },
  { key: 'automatic_billing', fragment: 'Complete o cadastro do cliente', message: AUTOMATIC_BILLING_PENDENCIES_MESSAGE },
  {
    key: '*', fragment: 'cancelled contract',
    message: (_m, ctx) => (ctx.subject.startsWith('O grupo de contrato')
      ? `${ctx.subject} está cancelado. Desfazer o cancelamento de grupo não é feito pelo MCP: use o portal do TiFlux.`
      : `${ctx.subject} está cancelado. Só \`delete_contract_rider\` (excluir o aditivo de cancelamento) desfaz o cancelamento.`)
  },
  { key: '*', fragment: 'inactive contract', message: (_m, ctx) => `${ctx.subject} está inativo e não aceita esta operação.` },
  {
    key: '*', fragment: 'expired contract',
    message: (_m, ctx) => `${ctx.subject} está vencido. Contrato vencido só aceita novo aditivo quando há reajuste pendente (\`create_contract_rider\`; veja \`list_contract_readjustments\`).`
  },
  {
    key: '*', fragment: 'no active rider',
    message: (_m, ctx) => `${ctx.subject} não tem aditivo ativo, então não aceita esta operação pela API.`
  },
  {
    key: 'contract_type_id', fragment: 'is invalid',
    message: 'Tipo de contrato inválido: não existe ou é de outra organização (ou é de outra modalidade). Liste os tipos com `list_contract_types`; tipo Compartilhado só cria grupo, com `subcontracts` em `create_contract`.'
  },
  { key: 'automatic_renewal', fragment: 'do not have automatic renewal', message: automaticRenewalMessage },
  // Livre e Por atendimento (spec 2026-12-14-contratos-livre-por-atendimento-escrita; en.yml:778-781, contract.rb:97-102).
  {
    key: 'qtd_tickets', fragment: "can't be blank",
    message: 'Em **Por atendimento**, informe `qtd_tickets` (franquia de atendimentos) e `surplus_ticket_value` (valor do atendimento excedente).'
  },
  {
    key: 'surplus_ticket_value', fragment: "can't be blank",
    message: 'Em **Por atendimento**, informe `qtd_tickets` (franquia de atendimentos) e `surplus_ticket_value` (valor do atendimento excedente).'
  },
  {
    key: '*', fragment: 'Percentage discount must be a fraction',
    message: 'O desconto deste aditivo é **percentual**: envie a fração em `discount_value` (0.1 = 10%). Confirme com o usuário o percentual desejado.'
  },
  {
    key: '*', fragment: 'only available for Free and SaaS',
    message: 'Permitir apontar com reajuste pendente (`permit_appointments_readjustment`) só existe em contratos **Livre** e **SaaS/Produto**. Remova o campo nesta modalidade.'
  },
  {
    // Validado antes do model (validacao viva 2026-11-30): sem o campo vem `accumulation_cycle: can't be blank`.
    key: 'accumulation_cycle', fragment: "can't be blank",
    message: 'Em Horas cumulativas, informe `accumulation_cycle` (ciclo de acúmulo de horas, inteiro de 1 a 120).'
  },
  {
    key: '*', fragment: 'Need to report a contract accumulation cycle',
    message: 'Em Horas cumulativas, informe `accumulation_cycle` (ciclo de acúmulo de horas, inteiro de 1 a 120).'
  },
  {
    key: '*', fragment: 'accumulation cycle must be greater than 0',
    message: '`accumulation_cycle` (ciclo de acúmulo de horas) precisa ser maior que zero.'
  },
  {
    key: '*', fragment: 'accumulation cycle cannot be greater than the number of Contract closings',
    message: '`accumulation_cycle` não pode passar da quantidade de fechamentos do ciclo de reajuste (ciclo de reajuste ÷ ciclo de fechamento). Reduza o ciclo de acúmulo ou aumente o ciclo de reajuste (`duration`).'
  },
  {
    key: 'client_id', fragment: 'is invalid',
    message: 'Cliente inválido: precisa estar ativo, ser da sua organização e do grupo técnico do agente. Ache o ID com `search_client`.'
  },
  {
    key: 'billing_days_before', fragment: 'Required when automatic billing',
    message: 'Com `automatic_billing: true`, informe também `billing_days_before` (0 a 28 dias antes do vencimento).'
  },
  {
    key: 'qtd_hours', fragment: 'greater than zero',
    message: '`qtd_hours` (horas por ciclo de fechamento) precisa ser maior que zero.'
  },
  // Itens do aditivo SaaS/Produto (spec 2026-12-09-contratos-saas-produto-itens-do-aditivo; en.yml:802-803, contract.rb:647-734).
  {
    key: 'items', fragment: 'at least 1 registered item',
    message: 'Contrato SaaS/Produto precisa de ao menos 1 item em `items` (nome, quantidade e valor unitário).'
  },
  {
    key: '*', fragment: 'There is already an item with this name',
    message: 'Dois itens com o mesmo nome (sem diferenciar maiúsculas nem espaços). Renomeie ou junte os dois.'
  },
  {
    key: '*', fragment: 'is invalid',
    match: (field) => /^items\.\d+\.id$/.test(field),
    message: (_m, ctx) => `O \`id\` do item ${ctx.field.split('.')[1]} não pertence ao aditivo (na edição) nem ao último aditivo (no aditivo novo). Confira com \`get_contract_rider\`, ou omita o \`id\` para criar o item.`
  },
  {
    key: 'id', fragment: 'Only the last rider can be edited',
    message: 'Só o último aditivo é editável. Veja `list_contract_riders`.'
  },
  {
    key: '*', fragment: 'Billing has to be a complete period',
    message: 'No aditivo durante a vigência, os meses até o fim do ciclo precisam fechar ciclos de faturamento inteiros. Ajuste `start_date` ou use `end_of_cycle`.'
  },
  {
    key: 'closing_period', fragment: 'is not included in the list',
    message: 'Em SaaS/Produto, o ciclo de fechamento (`closing_period`) é sempre 1 (mensal).'
  },
  {
    key: '*', fragment: 'Discount value cannot be greater than contract value',
    message: 'O desconto passa do valor do aditivo (em SaaS/Produto, a soma de quantidade × valor unitário dos itens).'
  },
  {
    key: 'id', fragment: 'already has billings',
    message: 'O aditivo já tem faturamento, então os valores não podem mais ser alterados. Para mudar valores, gere um novo aditivo com `create_contract_rider`.'
  },
  ...GROUP_422
];

function resolveMessage(mapping, msg, ctx) {
  return typeof mapping.message === 'function' ? mapping.message(msg, ctx) : mapping.message;
}

/**
 * Traduz cada mensagem do `detail`: mapeada → bullet em pt-BR; nao mapeada →
 * `• **campo:** mensagem original`. Mensagens repetidas (mesma traducao) saem 1x.
 *
 * @returns {{lines: string[], known: boolean}}
 */
/**
 * Mensagens legiveis de um valor do `detail`: achata arrays em qualquer nivel e
 * objetos aninhados viram `chave: mensagem` (nunca "[object Object]").
 */
function flattenDetailMessages(raw) {
  if (raw === null || raw === undefined) return [];
  if (Array.isArray(raw)) return raw.flatMap(flattenDetailMessages);
  if (typeof raw === 'object') {
    return Object.entries(raw).flatMap(([key, value]) => flattenDetailMessages(value).map(m => `${key}: ${m}`));
  }
  return [String(raw)];
}

/** `contracts[N].campo` → { prefix "subcontrato #id (nome) — campo", innerField } ou null. */
function subcontractField(field, ctx) {
  const m = SUBCONTRACT_KEY.exec(field);
  if (!m || !ctx.subcontractRef) return null;
  const who = describeSubcontract(Number(m[1]), ctx.subcontractRef);
  const inner = m[2] || 'base';
  const label = m[2] ? ` — ${SUBCONTRACT_FIELD_LABELS[inner] || inner}` : '';
  return { prefix: `**${who}${label}:**`, innerField: inner };
}

/** Linha traduzida de uma mensagem do `detail` (`hit` = mapeamento achado ou undefined). */
function detailLine(field, msg, mappings, context) {
  const sub = subcontractField(field, context);
  const matchField = sub ? sub.innerField : field;
  const hit = mappings.find(m => (m.key === '*' || m.key === matchField) && (!m.match || m.match(matchField)) && msg.includes(m.fragment));
  const text = hit ? resolveMessage(hit, msg, { ...context, field: matchField }) : null;
  if (sub) return { hit, line: `• ${sub.prefix} ${text || msg}` };
  return { hit, line: text ? `• ${text}` : `• **${field}:** ${msg}` };
}

function translateDetail(detail, specific, ctx) {
  const mappings = [...specific, ...COMMON_422];
  const lines = [];
  let known = false;
  const context = { subject: `O contrato${ctx.label || ''}`, ...ctx };
  // `detail` fora do formato `{campo: [msgs]}` (string/array solto) vira um campo unico.
  const fields = detail && typeof detail === 'object' && !Array.isArray(detail) ? detail : { detail };
  for (const [field, raw] of Object.entries(fields)) {
    for (const msg of flattenDetailMessages(raw)) {
      const { hit, line } = detailLine(field, msg, mappings, context);
      if (hit) known = true;
      if (!lines.includes(line)) lines.push(line);
    }
  }
  return { lines, known };
}

const DEFAULT_WRITE_PERMISSION_HINT =
  '*Esta operação exige a permissão "Gerenciar contratos" + Licença Tickets (usuário-cliente não tem acesso). ' +
  'A API também responde 403 quando o contrato não pertence à sua organização — confira o ID em `list_contracts`.*';

const DEFAULT_READ_PERMISSION_HINT =
  '*Esta consulta exige a permissão "Visualizar contratos" ou "Gerenciar contratos" + Licença Tickets.*';

/**
 * Dica de 404 nas rotas de aditivo/arquivo/PDF/previa: contrato inexistente,
 * inativo OU membro de grupo (Compartilhado) — a API nao distingue no corpo.
 */
function contractSubresourceNotFoundHint(contractId, extra = '') {
  const tail = extra ? ` ${extra}` : '';
  return `*Isto acontece quando: (1) o contrato #${contractId} não existe ou é de outra organização; ` +
    `(2) o contrato está **inativo**; ou (3) ele é MEMBRO de um grupo de contrato (Compartilhado) — consulte pelo grupo ` +
    `com \`get_contract_group\` (linha "· grupo" de \`list_contracts\`) e repita com \`contract_group_id\`.${tail}*`;
}

/** Dica de 404 nas rotas /contract-groups/{id}/*: grupo inexistente, de outra organizacao ou inativo. */
function groupSubresourceNotFoundHint(groupId, extra = '') {
  const tail = extra ? ` ${extra}` : '';
  return `*Isto acontece quando o grupo de contrato #${groupId} não existe, é de outra organização ou está **inativo**. ` +
    `O ID precisa vir de uma linha "· grupo" de \`list_contracts\` (grupos e contratos têm IDs independentes); confira com \`get_contract_group\`.${tail}*`;
}

/**
 * Opcoes de erro por dono (`resolveContractOwner`): grupo → `groupId` (mensagens e 404 do grupo);
 * contrato → `contractId` (como antes).
 */
function ownerScope(owner) {
  return owner.isGroup ? { groupId: owner.ownerId } : { contractId: owner.ownerId };
}

/** Dica de 404 da sub-rota por dono, com o complemento `extra`. */
function ownerNotFoundHint(owner, extra = '') {
  return owner.isGroup ? groupSubresourceNotFoundHint(owner.ownerId, extra) : contractSubresourceNotFoundHint(owner.ownerId, extra);
}

/** Status do transporte para falha sem resposta HTTP (timeout / erro de rede). */
const UNCERTAIN_STATUSES = new Set(['TIMEOUT', 'CONNECTION_ERROR']);

/**
 * Escrita sem resposta (timeout/erro de rede): as escritas de contrato vao sem
 * retry, entao o resultado e INCERTO — a API pode ter gravado. Devolve erro que
 * manda conferir o estado antes de tentar de novo; `null` se nao for o caso.
 */
function isUncertainWrite(response) {
  return UNCERTAIN_STATUSES.has(response?.status);
}

function uncertainWriteResponse(title, response) {
  if (!isUncertainWrite(response)) return null;
  return apiFailureResponse(`**❌ ${title}: resultado incerto**`, response,
    '*A API não respondeu a tempo, então não dá para saber se a operação foi gravada. Ela NÃO foi repetida automaticamente. ' +
    'Confira o estado atual (ex.: `get_contract`, `list_contract_riders`) antes de tentar de novo, para não duplicar nem repetir a operação.*');
}

/**
 * 429 (limite de requisicoes): a API recusou ANTES de processar, entao nada foi
 * gravado. As escritas de contrato nao repetem sozinhas (decisao do dono do
 * produto: nenhuma escrita com retry automatico — melhor errar e o usuario
 * decidir do que gravar/excluir em duplicidade); a mensagem deixa claro que e
 * seguro tentar de novo. `null` se nao for 429.
 */
function rateLimitedResponse(title, response) {
  if (response?.status !== 429) return null;
  return apiFailureResponse(`**❌ ${title}: limite de requisições da API**`, response,
    '*A API recusou a requisição por excesso de chamadas (429) antes de processá-la: **nada foi gravado**. ' +
    'Ela NÃO foi repetida automaticamente. Aguarde alguns segundos e tente de novo.*');
}

const CREDIT_ONLY_PARAMS = [':tax', ':internal_value', ':external_value', ':remote_value'];
const ITEMS_ONLY_HINT = '`items` só vale em contratos **SaaS/Produto**. Nas outras modalidades, use `value`.';
const VALUE_IN_ITEMS_HINT = 'Em SaaS/Produto não envie `value`: o valor é a soma dos itens. Envie `items`.';
const HOURS_ONLY_PARAMS = [':qtd_hours', ':surplus_hour_value'];
const FREE_ONLY_PARAMS = [':max_equipments', ':additional_equipment_value', ':discount_type'];
const PER_TICKET_ONLY_PARAMS = [':qtd_tickets', ':surplus_ticket_value'];

/** O 400 cita algum destes parametros (":tax" nao casa ":tax_x"). */
function citesParam(error, params) {
  return params.some(p => new RegExp(`${p}(?![a-z_])`).test(error));
}

/**
 * Dica do 400 "found unpermitted parameter(s)". Validacao viva na base de teste: a API
 * recusa com 400 (sem gravar) campo de outra modalidade — `accumulation_cycle` fora de
 * Horas cumulativas (2026-11-30); `tax`/valores-hora em Horas e `qtd_hours`/
 * `surplus_hour_value` em Credito (2026-12-02, POST/PUT de contrato e de aditivo).
 */
function unpermittedHint(error) {
  if (!error.includes('unpermitted parameter')) return '*A API recusou um parâmetro não permitido ou malformado. Envie só os campos documentados na tool.*';
  const hints = [];
  if (error.includes(':accumulation_cycle')) {
    hints.push('`accumulation_cycle` (ciclo de acúmulo de horas) só vale em contratos de **Horas cumulativas**. Em Horas, remova o campo e tente de novo.');
  }
  if (citesParam(error, CREDIT_ONLY_PARAMS)) {
    hints.push('`tax`, `internal_value`, `external_value` e `remote_value` só valem em contratos de **Crédito**. Nas outras modalidades, remova esses campos.');
  }
  if (citesParam(error, HOURS_ONLY_PARAMS)) {
    hints.push('`qtd_hours` e `surplus_hour_value` só valem em contratos de **Horas** e **Horas cumulativas**. Nas outras modalidades, remova esses campos.');
  }
  if (citesParam(error, FREE_ONLY_PARAMS)) {
    hints.push('`max_equipments`, `additional_equipment_value` e `discount_type` só valem em contratos **Livre**. Nas outras modalidades, remova esses campos.');
  }
  if (citesParam(error, PER_TICKET_ONLY_PARAMS)) {
    hints.push('`qtd_tickets` e `surplus_ticket_value` só valem em contratos **Por atendimento** (Por ticket na API). Nas outras modalidades, remova esses campos.');
  }
  if (citesParam(error, [':permit_appointments_readjustment'])) {
    hints.push('`permit_appointments_readjustment` só vale em contratos **Livre** e **SaaS/Produto**. Remova o campo nesta modalidade.');
  }
  // SaaS/Produto: `items` fora da modalidade e `value` dentro dela (contract_writable.rb, contracts_controller.rb).
  if (citesParam(error, [':items'])) hints.push(ITEMS_ONLY_HINT);
  if (citesParam(error, [':value'])) hints.push(VALUE_IN_ITEMS_HINT);
  if (hints.length === 0) hints.push('A API recusou um parâmetro não permitido ou malformado. Envie só os campos documentados na tool.');
  return `*${hints.join(' ')} Nada foi gravado.*`;
}

/**
 * 400 (parametro nao permitido). Validacao viva 2026-11-30: `accumulation_cycle`
 * em contrato de Horas volta 400 "found unpermitted parameter" — so vale em Horas cumulativas.
 */
function badRequestResponse(title, response) {
  return contractApiErrorResponse(title, response, unpermittedHint(String(response.error || '')));
}

/** Dica padrao de 404: grupo, contrato ou generica. */
function defaultNotFoundHint(contractId, groupId) {
  if (groupId) return groupSubresourceNotFoundHint(groupId);
  return contractId ? contractSubresourceNotFoundHint(contractId) : '*Confira os IDs informados.*';
}

/** Contexto das mensagens comuns dos 422 (sujeito "O contrato #N" ou "O grupo de contrato #N"). */
function unprocessableContext(contractId, groupId, subcontractRef) {
  const ctx = { contractId, label: contractId ? ` #${contractId}` : '', subcontractRef };
  if (groupId) ctx.subject = `O grupo de contrato #${groupId}`;
  return ctx;
}

/**
 * Resposta de erro da API para as tools de contrato de Credito, Horas e Horas cumulativas.
 *
 * @param {object} response - resposta de erro do transporte (`{error, status, ...}`)
 * @param {object} opts
 * @param {string} opts.title - titulo sem Markdown (ex: "Erro ao criar aditivo no contrato #12")
 * @param {number} [opts.contractId] - entra nas mensagens comuns ("O contrato #12 está...")
 * @param {number} [opts.groupId] - grupo de contrato: mensagens comuns e 404 falam do grupo
 * @param {object} [opts.subcontractRef] - traduz `contracts[N]` em "subcontrato #id (nome)" (ver describeSubcontract)
 * @param {boolean} [opts.write=true] - escolhe a dica padrao de permissao
 * @param {string} [opts.permissionHint] - dica do 403 (sobrescreve a padrao)
 * @param {string} [opts.notFoundHint] - dica do 404 (padrao: contrato inexistente/inativo/membro de grupo)
 * @param {Array<{key: string, fragment: string, message: string|Function}>} [opts.specific] - 422 da rota
 * @param {string} [opts.rejectionNote] - frase final dos 422
 */
function contractWriteErrorResponse(response, {
  title, contractId, groupId, subcontractRef, write = true, permissionHint, notFoundHint, specific = [],
  rejectionNote = 'O TiFlux recusou a operação pelos motivos acima.'
}) {
  // Falhas sem processamento conhecido: timeout/rede numa escrita (incerto) e 429 (nada gravado).
  const transport = (write ? uncertainWriteResponse(title, response) : null) || rateLimitedResponse(title, response);
  if (transport) return transport;

  const errorCode = extractApiErrorCode(response);
  if (errorCode === 40304) return contractsLicenseErrorResponse();

  if (errorCode === 40301 || response.status === 403) {
    const hint = permissionHint || (write ? DEFAULT_WRITE_PERMISSION_HINT : DEFAULT_READ_PERMISSION_HINT);
    return contractsAccessDeniedResponse(`${title}: sem permissão`, response, errorCode, hint);
  }

  if (errorCode === 40401 || response.status === 404) {
    return contractApiErrorResponse(`${title}: não encontrado`, response, notFoundHint || defaultNotFoundHint(contractId, groupId));
  }

  if (response.status === 422) {
    const { lines } = translateDetail(extractApiErrorDetail(response), specific, unprocessableContext(contractId, groupId, subcontractRef));
    const body = lines.length > 0 ? `${lines.join('\n')}\n\n` : '';
    return contractApiErrorResponse(title, response, `${body}*${rejectionNote}*`);
  }

  if (response.status === 400) return badRequestResponse(title, response);

  return apiFailureResponse(`**❌ ${title}**`, response, '*Verifique os dados informados e suas permissões.*');
}

/**
 * Chamada padrao das tools de contrato de Credito, Horas e Horas cumulativas: executa `call()`, traduz erro
 * da API com `contractWriteErrorResponse` e formata o sucesso com `onSuccess`.
 * Excecao vira `toolErrorResponse` (validacao → "Problema / Como resolver").
 *
 * @param {Function} call - `() => Promise<response>`
 * @param {object} opts - mesmas opcoes de `contractWriteErrorResponse` + `onSuccess(response)`
 */
/** O 422 cita algum `contracts[N]`? */
function citesSubcontract(response) {
  if (response?.status !== 422) return false;
  const detail = extractApiErrorDetail(response);
  return !!detail && typeof detail === 'object' && Object.keys(detail).some(k => SUBCONTRACT_KEY.test(k));
}

/**
 * Nomes dos subcontratos para a traducao de `contracts[N]` (best-effort: falha → sem nomes).
 * `lookup` = `async () => Map<id, nome>`.
 */
async function subcontractNames(lookup) {
  try {
    return (await lookup()) || new Map();
  } catch {
    return new Map();
  }
}

/**
 * Opcoes extras: `subcontractLookup` (async → Map id→nome), lido so quando o 422 cita `contracts[N]`,
 * para o rotulo "subcontrato #id (nome)".
 */
async function runContractRequest(call, { onSuccess, subcontractLookup, ...errorOpts }) {
  try {
    const response = await call();
    if (response?.error) {
      if (subcontractLookup && errorOpts.subcontractRef && citesSubcontract(response)) {
        const names = await subcontractNames(subcontractLookup);
        return contractWriteErrorResponse(response, { ...errorOpts, subcontractRef: { ...errorOpts.subcontractRef, names } });
      }
      return contractWriteErrorResponse(response, errorOpts);
    }
    return await onSuccess(response);
  } catch (error) {
    return toolErrorResponse(errorOpts.title, error);
  }
}

/**
 * Resultado `{ body } | { error }` dos montadores de corpo → body, ou
 * `ValidationError` (vira "Problema / Como resolver" no `withValidationResponse`).
 */
function bodyOrThrow(result, hint) {
  if (result.error) throw new ValidationError(result.error, hint ? { hint } : {});
  return result.body;
}

module.exports = {
  runContractRequest,
  bodyOrThrow,
  ONLY_HOURS_MESSAGE,
  SHARED_MEMBER_MESSAGE,
  GROUP_422,
  describeSubcontract,
  groupSubresourceNotFoundHint,
  ownerScope,
  ownerNotFoundHint,
  automaticRenewalMessage,
  COMMON_422,
  DEFAULT_WRITE_PERMISSION_HINT,
  DEFAULT_READ_PERMISSION_HINT,
  detailMessages,
  detailIncludes,
  translateDetail,
  contractSubresourceNotFoundHint,
  unpermittedHint,
  citesParam,
  isUncertainWrite,
  uncertainWriteResponse,
  rateLimitedResponse,
  contractWriteErrorResponse
};
