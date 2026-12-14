/**
 * Slice: create_contract_rider — gera um novo aditivo em contrato de qualquer modalidade menos Compartilhado.
 *
 * Endpoint: POST /contracts/{contract_id}/riders (via api.createContractRider) → 201.
 * O que nao for enviado e copiado do ultimo aditivo. Tipos:
 *   - during_contract: mesmo numero, versao seguinte; exige `start_date` (vale o mes).
 *   - end_of_cycle: proximo numero, a partir do dia seguinte ao fim do ultimo
 *     aditivo (so quando o ciclo de reajuste difere da vigencia, antes do vencimento).
 *   - due_date_new: proximo numero, a partir do dia seguinte ao vencimento;
 *     `contract_duration` (so aqui) troca a vigencia: null = indeterminada,
 *     ausente = mantem.
 * Reajuste: enviar os valores ja reajustados.
 * Horas cumulativas: `accumulation_cycle` aceito nos tres tipos (unica rota que muda o ciclo).
 * Livre: `max_equipments`/`additional_equipment_value`; Por atendimento: `qtd_tickets`/`surplus_ticket_value`.
 * Credito: `tax` e valores-hora (`internal_value`/`external_value`/`remote_value`); a API grava o inicio no dia 1.
 * SaaS/Produto: `items` e a lista completa do aditivo novo (sem `items`, a API copia os do
 * ultimo aditivo); `id` opcional aponta um item do ultimo aditivo. Sem guarda D1: o aditivo
 * anterior nao muda, mas o novo (que cobra daqui em diante) fica so com os itens enviados —
 * item omitido nao passa para ele. Guarda equivalente aqui e decisao pendente (PR #163).
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { requirePositiveIdField, isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { pickFields, CONTRACT_RIDER_RULES, MODALITY_RIDER_RULES, PERIODS, VALUE_WITH_ITEMS_ERROR, modalityRiderSchemaProps } = require('./contractBody');
const { buildRiderItems, riderItemsSchema, ignoredItemsWarning } = require('./riderItems');
const { formatRiderDetail, riderLabel } = require('./riderFormat');

const RIDER_TYPES = ['during_contract', 'end_of_cycle', 'due_date_new'];

const NEW_RIDER_RULES = {
  duration: CONTRACT_RIDER_RULES.duration,
  period: CONTRACT_RIDER_RULES.period,
  closing_period: CONTRACT_RIDER_RULES.closing_period,
  due_day: CONTRACT_RIDER_RULES.due_day,
  value: CONTRACT_RIDER_RULES.value,
  discount_value: CONTRACT_RIDER_RULES.discount_value,
  qtd_hours: CONTRACT_RIDER_RULES.qtd_hours,
  surplus_hour_value: CONTRACT_RIDER_RULES.surplus_hour_value,
  tax: CONTRACT_RIDER_RULES.tax,
  internal_value: CONTRACT_RIDER_RULES.internal_value,
  external_value: CONTRACT_RIDER_RULES.external_value,
  remote_value: CONTRACT_RIDER_RULES.remote_value,
  accumulation_cycle: CONTRACT_RIDER_RULES.accumulation_cycle,
  ...MODALITY_RIDER_RULES,
  description: CONTRACT_RIDER_RULES.description
};

const RIDER_422 = [
  {
    key: 'start_date', fragment: 'greater than last rider date',
    message: '`start_date` precisa ser posterior ao início do último aditivo (veja list_contract_riders).'
  },
  {
    key: 'rider_type', fragment: 'not available for this contract',
    message: 'Este tipo de aditivo não está disponível para o contrato agora. `end_of_cycle` só vale quando o ciclo de reajuste é diferente da vigência e antes do vencimento; `due_date_new` só a partir do vencimento. Confira as datas em get_contract / list_contract_riders.'
  },
  {
    key: 'duration', fragment: 'readjustment cycle',
    message: 'O ciclo de reajuste (`duration`) precisa ser menor que a vigência do contrato e dividi-la.'
  },
  {
    key: '*', fragment: 'cannot be changed in this rider type',
    message: (_m, ctx) => `\`${ctx.field}\` não muda neste tipo de aditivo (em during_contract e end_of_cycle: duration, period, closing_period e due_day ficam iguais ao último aditivo; em due_date_new: period, closing_period e due_day). Remova o campo ou use outro rider_type.`
  }
];

const PERIOD_TEXT = `em meses (${PERIODS.join(', ')})`;

const schema = {
  name: 'create_contract_rider',
  description: 'Gerar um novo aditivo (adendo) em um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API). O que não for informado é copiado do último aditivo. Em Livre, aceita max_equipments (máximo de equipamentos) e additional_equipment_value (valor por equipamento adicional); discount_value segue o tipo de desconto do contrato (se percentual, envie a fração: 0.1 = 10%). Em Por atendimento, aceita qtd_tickets (franquia de atendimentos) e surplus_ticket_value (valor do atendimento excedente). Ex.: "gera um adendo no contrato livre 123 a partir de janeiro com valor R$ 1.500" = rider_type during_contract, start_date 2027-01-01, value 1500. Em Crédito, aceita tax (valor adicional mensal) e internal_value, external_value e remote_value (valor da hora interna, externa e remota), e o aditivo sempre começa no dia 1 do mês (inclusive em during_contract). Em Horas cumulativas, accumulation_cycle (ciclo de acúmulo de horas) é aceito nos três tipos e é o único jeito de mudar o ciclo. Em SaaS/Produto, items é a lista COMPLETA dos itens do aditivo novo (nome, quantidade, valor unitário; não envie value, o valor é a soma); sem items, a API copia os itens do último aditivo; id (opcional) aponta um item do último aditivo. Para "aumenta 2 licenças" ou "passou para 12 usuários": leia os itens atuais com get_contract (último aditivo), mude a quantidade e reenvie a lista completa com os id. rider_type: "during_contract" = durante a vigência, mesmo número com versão nova (ex.: 1.0 → 1.1), exige start_date (vale o mês; o dia vem do último aditivo, inclusive em SaaS/Produto); "end_of_cycle" = no fim do ciclo de reajuste, próximo número (ex.: 1.x → 2.0), a partir do dia seguinte ao fim do último aditivo — só quando o ciclo de reajuste é diferente da vigência e antes do vencimento; "due_date_new" = no vencimento do contrato, próximo número, a partir do dia seguinte ao vencimento — aceita contract_duration para a nova vigência (null = indeterminada; omitido = mantém). Para reajuste, envie os valores já reajustados (list_contract_readjustments mostra os pendentes). Contrato cancelado, inativo ou sem aditivo é recusado; contrato vencido só aceita aditivo com reajuste pendente. Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      rider_type: { type: 'string', enum: RIDER_TYPES, description: 'during_contract (versão nova do mesmo aditivo), end_of_cycle (fim do ciclo de reajuste) ou due_date_new (no vencimento). Obrigatório.' },
      start_date: { type: 'string', description: 'Início (YYYY-MM-DD). Obrigatório e aceito SÓ em during_contract. Em Crédito, vale o dia 1 do mês informado.' },
      contract_duration: { type: ['number', 'null'], description: 'Nova vigência em meses (1 a 120), SÓ em due_date_new. null = indeterminada; omitido = mantém a vigência atual.' },
      duration: { type: 'number', description: 'Ciclo de reajuste em meses (1 a 120).' },
      period: { type: 'number', enum: PERIODS, description: `Ciclo de faturamento ${PERIOD_TEXT}.` },
      closing_period: { type: 'number', enum: PERIODS, description: `Ciclo de fechamento ${PERIOD_TEXT}.` },
      due_day: { type: 'number', description: 'Dia de vencimento (1 a 28).' },
      value: { type: 'number', description: 'Valor mensal (≥ 0; em Crédito: crédito mensal). NÃO envie em SaaS/Produto (o valor é a soma dos itens).' },
      discount_value: { type: 'number', description: 'Desconto em valor (≥ 0). Em Livre com desconto percentual, a fração (0.1 = 10%).' },
      items: riderItemsSchema('SÓ SaaS/Produto: lista COMPLETA dos itens do aditivo novo, ex.: [{"id":881,"name":"Licença Pro","qtd":12,"value":30}]. Sem items, copia os do último aditivo. id (opcional) = item do último aditivo (get_contract mostra "#id"); sem id, o item é novo.'),
      qtd_hours: { type: 'number', description: 'SÓ Horas e Horas cumulativas: horas por ciclo de fechamento (> 0).' },
      surplus_hour_value: { type: 'number', description: 'SÓ Horas e Horas cumulativas: valor da hora excedente (≥ 0).' },
      tax: { type: 'number', description: 'SÓ Crédito: valor adicional mensal (≥ 0).' },
      internal_value: { type: 'number', description: 'SÓ Crédito: valor da hora interna (≥ 0).' },
      external_value: { type: 'number', description: 'SÓ Crédito: valor da hora externa (≥ 0).' },
      remote_value: { type: 'number', description: 'SÓ Crédito: valor da hora remota (≥ 0).' },
      accumulation_cycle: { type: 'number', description: 'SÓ Horas cumulativas: ciclo de acúmulo de horas (1 a 120, no máximo o ciclo de reajuste dividido pelo ciclo de fechamento). Aceito nos três rider_type; é o único jeito de mudar o ciclo (update_contract_rider não aceita).' },
      ...modalityRiderSchemaProps(),
      description: { type: 'string', description: 'Descrição do aditivo (até 5000 caracteres).' }
    },
    required: ['contract_id', 'rider_type']
  }
};

/** Campos que dependem do tipo: start_date (during_contract) e contract_duration (due_date_new). */
function typeSpecificFields(args, riderType) {
  const extra = {};
  const hasStart = args.start_date !== undefined && args.start_date !== null;
  if (riderType === 'during_contract') {
    if (!hasStart) return { error: '`start_date` é obrigatório em `rider_type: "during_contract"` (YYYY-MM-DD; vale o mês).' };
    const r = pickFields({ start_date: args.start_date }, { start_date: { type: 'date' } });
    if (r.error) return r;
    extra.start_date = r.body.start_date;
  } else if (hasStart) {
    return { error: '`start_date` só é aceito em `rider_type: "during_contract"` — nos outros tipos a API calcula o início.' };
  }
  if (args.contract_duration !== undefined) {
    if (riderType !== 'due_date_new') return { error: '`contract_duration` só é aceito em `rider_type: "due_date_new"`.' };
    const r = pickFields({ contract_duration: args.contract_duration }, { contract_duration: { type: 'int', min: 1, max: 120, nullable: true } });
    if (r.error) return r;
    extra.contract_duration = r.body.contract_duration;
  }
  return { body: extra };
}

/** `items` (SaaS/Produto) → `{ items }`, ou `{}` sem o campo. `value` junto e recusado. */
function optionalItems(args) {
  if (args.items === undefined) return { body: {} };
  if (args.value !== undefined) return { error: VALUE_WITH_ITEMS_ERROR };
  const items = buildRiderItems(args.items);
  return items.error ? items : { body: { items: items.body } };
}

function buildRiderBody(args) {
  if (!RIDER_TYPES.includes(args.rider_type)) {
    return { error: `\`rider_type\` inválido: use ${RIDER_TYPES.join(', ')} (recebido ${JSON.stringify(args.rider_type ?? null)}).` };
  }
  const specific = typeSpecificFields(args, args.rider_type);
  if (specific.error) return specific;
  const rest = pickFields(args, NEW_RIDER_RULES);
  if (rest.error) return rest;
  const items = optionalItems(args);
  if (items.error) return items;
  return { body: { rider_type: args.rider_type, ...specific.body, ...rest.body, ...items.body } };
}

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const body = bodyOrThrow(buildRiderBody(args), 'Veja na descrição da tool o que cada rider_type aceita.');
  return runContractRequest(() => ctx.api.createContractRider(contractId, body), {
    title: `Erro ao criar aditivo no contrato #${contractId}`,
    contractId, specific: RIDER_422,
    onSuccess: (response) => {
      const rider = isObjectPayload(response.data) ? response.data : {};
      const heading = `✅ Aditivo ${riderLabel(rider)} (#${rider.id ?? '—'}) criado no contrato #${contractId}`;
      return textResponse(`${formatRiderDetail(rider, { verbosity: ctx.verbosity, heading })}${ignoredItemsWarning(body.items, rider)}`);
    }
  });
}

module.exports = {
  name: schema.name, schema,
  execute: withValidationResponse('Erro ao criar aditivo', execute),
  RIDER_TYPES, buildRiderBody
};
