/**
 * Slice: create_contract — cria um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento
 * com o aditivo 1.0 (Compartilhado a API recusa).
 *
 * Endpoint: POST /contracts (via api.createContract) → 201 objeto contrato
 * (mesmo formato do GET /contracts/{id}; a resposta reusa o formatter do
 * get_contract). Corpo montado/validado em `contractBody.js` (forma e enum);
 * as regras de calendario ficam na API (422 traduzido). Notificacao,
 * deslocamento e arquivo vao pelas tools proprias.
 *
 * Grupo de contrato (Compartilhado, spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos):
 * com `subcontracts` → POST /contract-groups (aditivo 1.0 do grupo + subcontratos, enviados como
 * `contracts`); sem ele → POST /contracts, como antes (D7). A resposta do grupo reusa o formatter do
 * get_contract_group.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { buildContractBody, contractBodySchemaProps, buildContractGroupBody, subcontractsSchema } = require('./contractBody');
const { format: formatContract } = require('./getContract');
const { formatGroupSaved } = require('./contractGroupWrite');

/** 422 de calendario/regra do corpo de contrato (create e full). */
const CONTRACT_BODY_422 = [
  {
    key: 'base', fragment: 'Value Adjustment and Contract Duration can not be empty',
    message: 'Informe `contract_duration` (vigência) ou `rider.duration` (ciclo de reajuste): os dois não podem ficar vazios.'
  },
  {
    key: 'closing_period', fragment: 'will not be completed with billing period',
    message: '`rider.closing_period` (fechamento) precisa ser múltiplo de `rider.period` (faturamento) — ex.: faturamento 1 com fechamento 3.'
  },
  {
    key: 'closing_period', fragment: 'complete period',
    message: 'A vigência precisa conter um número inteiro de ciclos de faturamento/fechamento. Ajuste `contract_duration`/`rider.duration` ou os ciclos.'
  },
  {
    key: 'duration', fragment: 'readjustment cycle',
    message: '`rider.duration` (ciclo de reajuste) precisa ser menor que a vigência (`contract_duration`) e dividi-la.'
  },
  {
    key: 'billing', fragment: 'less than or equal to 1',
    message: 'Cobrança antecipada (`rider.billing: 0`) só existe em Livre e SaaS/Produto; nesta modalidade use 1 (ou omita).'
  },
  // Livre e Por atendimento (spec 2026-12-14; en.yml:766, :775; contract.rb:556-561, contract_rider.rb:296-301).
  {
    key: 'billing', fragment: "can't be blank",
    message: 'Em contrato **Livre**, informe `rider.billing`: 0 (antecipada) ou 1 (postecipada).'
  },
  {
    key: 'base', fragment: 'You can not have anticipated billing',
    message: 'Cobrança antecipada (`rider.billing: 0`) só existe em Livre e SaaS/Produto; nesta modalidade use 1.'
  },
  {
    key: 'closing_period', fragment: 'cannot be changed in this rider type',
    message: 'Em Livre e SaaS/Produto o ciclo de fechamento (`rider.closing_period`) é sempre 1.'
  }
];

/** 422 de modalidade no POST /contracts: tipo Compartilhado sem `subcontracts`. */
const INDIVIDUAL_MODALITY_422 = [
  {
    key: 'modality', fragment: 'not supported',
    message: 'O tipo é **Compartilhado** (grupo de contrato): envie `subcontracts` com ao menos um subcontrato e os 3 valores-hora (internal_value, external_value, remote_value) para criar o grupo.'
  }
];

const GROUP_NEXT_STEPS =
  '*Crédito mensal, valor adicional e desconto são do grupo e valem para todos os subcontratos; o início é sempre o dia 1 do mês. ' +
  'Avisos, deslocamentos e lembretes de consumo vão pelas tools próprias com `contract_group_id`; mais subcontratos, com `create_contract_subcontract`.*';

const NEXT_STEPS =
  '*Avisos de vencimento/reajuste, deslocamentos e arquivos não vão no cadastro: use `create_contract_notification` e ' +
  '`create_contract_shift` (arquivo, pelo portal). Antes de mudar vencimento ou faturamento depois, rode `preview_contract_billing`.*';

const schema = {
  name: 'create_contract',
  description: 'Criar um contrato com o aditivo (adendo) 1.0, de modalidade Livre, Crédito, Horas, Horas cumulativas (chamada de "Horas acumuladas" na documentação da API), SaaS/Produto ou Por atendimento (Por ticket na API). Obrigatórios: name, client_id, contract_type_id (tipo da modalidade — list_contract_types) e rider com start_date, period, closing_period, due_day e value (ou rider.items em SaaS/Produto); além de contract_duration (vigência, 1 a 120 meses) ou, com vigência indeterminada (contract_duration null), rider.duration (ciclo de reajuste). Por modalidade: Livre exige rider.billing (0 = cobrança antecipada, 1 = postecipada), closing_period sempre 1, o início vale o dia enviado (1 a 28) e aceita rider.max_equipments (máximo de equipamentos) e rider.additional_equipment_value (valor por equipamento adicional), opcionais; Por atendimento exige rider.qtd_tickets (franquia de atendimentos por ciclo de fechamento) e rider.surplus_ticket_value (valor do atendimento excedente), cobrança só postecipada e sem renovação automática (ex.: 20 atendimentos a R$ 2.000 com excedente de R$ 120 = rider.value 2000, rider.qtd_tickets 20, rider.surplus_ticket_value 120); Horas e Horas cumulativas exigem rider.qtd_hours e rider.surplus_hour_value (em Horas cumulativas, também rider.accumulation_cycle — ciclo de acúmulo de horas, 1 a 120, no máximo o ciclo de reajuste dividido pelo ciclo de fechamento); Crédito exige rider.internal_value, rider.external_value e rider.remote_value (valor da hora interna, externa e remota, ≥ 0), aceita rider.tax (valor adicional mensal, opcional) e value é o crédito mensal; SaaS/Produto exige rider.items (ao menos 1 item, nomes sem repetir; não envie rider.value: o valor é a soma de quantidade × valor unitário, ex.: [{"name":"Licença Pro","qtd":10,"value":30}] = R$ 300,00 por mês) e closing_period 1. Livre e SaaS/Produto aceitam permit_appointments_readjustment (permitir apontar com reajuste pendente) e cobrança antecipada (billing 0); nas demais, só billing 1. Em Crédito, Horas, Horas cumulativas e Por atendimento o início é o dia 1 do mês informado. Em Livre, discount_value segue o tipo de desconto do contrato (R$; se for percentual, fração: 0.1 = 10%). Ciclos (period/closing_period) aceitam 1, 2, 3, 6 ou 12 meses; o fechamento é múltiplo do faturamento; vencimento dia 1 a 28; billing_days_before 0 a 28, obrigatório com automatic_billing. Com a integração Asaas ativa na organização, automatic_billing true exige o cadastro completo do cliente (endereço, CPF/CNPJ, e-mail financeiro e integração Asaas do cliente). Horas cumulativas e Por atendimento não têm renovação automática (automatic_renewal true é recusado). Os obrigatórios por modalidade e as regras de calendário são validados pela API e o erro é traduzido. Avisos (create_contract_notification) e deslocamentos (create_contract_shift) são cadastrados depois, pelas tools próprias. Compartilhado (grupo de contrato): envie subcontracts — a presença dele cria um GRUPO (contract_type_id de modalidade Compartilhado), com ao menos um subcontrato [{name, allow_appointment?, internal_value, external_value, remote_value}] (os 3 valores-hora obrigatórios); no rider do grupo vão start_date (sempre levado ao dia 1), period, closing_period, due_day, value (crédito mensal), tax (valor adicional mensal), discount_value (sempre em R$), duration, billing só 1 e description, e esses valores valem para todos os subcontratos; qtd_hours, items, valores-hora no rider e permit_appointments_readjustment são recusados no grupo. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      ...contractBodySchemaProps(),
      subcontracts: subcontractsSchema('SÓ Compartilhado: subcontratos do grupo novo (ao menos 1), ex.: [{"name":"Filial SP","internal_value":150,"external_value":200,"remote_value":120}]. Com subcontracts, cria um grupo de contrato; sem ele, um contrato comum.', 'group-create')
    },
    required: ['name', 'client_id', 'contract_type_id', 'rider']
  }
};

async function executeGroup(args, ctx) {
  const body = bodyOrThrow(buildContractGroupBody(args, { mode: 'create' }), 'Confira os campos obrigatórios e as faixas na descrição da tool (grupo: subcontracts com nome e os 3 valores-hora).');
  return runContractRequest(() => ctx.api.createContractGroup(body), {
    title: 'Erro ao criar grupo de contrato',
    specific: CONTRACT_BODY_422,
    subcontractRef: { mode: 'position', sent: [], sentNames: body.contracts.map(c => c.name) },
    notFoundHint: '*Confira client_id (search_client) e contract_type_id (list_contract_types).*',
    onSuccess: (response) => {
      const group = response.data && typeof response.data === 'object' ? response.data : {};
      return textResponse(formatGroupSaved(`Grupo de contrato #${group.id ?? '—'} criado`, group, ctx.verbosity, [GROUP_NEXT_STEPS]));
    }
  });
}

async function execute(args, ctx) {
  if (args.subcontracts !== undefined) return executeGroup(args, ctx);
  const body = bodyOrThrow(buildContractBody(args, { mode: 'create' }), 'Confira os campos obrigatórios e as faixas na descrição da tool.');
  return runContractRequest(() => ctx.api.createContract(body), {
    title: 'Erro ao criar contrato',
    specific: [...INDIVIDUAL_MODALITY_422, ...CONTRACT_BODY_422],
    notFoundHint: '*Confira client_id (search_client) e contract_type_id (list_contract_types).*',
    onSuccess: (response) => {
      const contract = isObjectPayload(response.data) ? response.data : {};
      const head = `**✅ Contrato #${contract.id ?? '—'} criado**`;
      return textResponse(`${head}\n\n${formatContract(contract, ctx.verbosity)}\n\n${NEXT_STEPS}`);
    }
  });
}

module.exports = {
  name: schema.name, schema,
  execute: withValidationResponse('Erro ao criar contrato', execute),
  CONTRACT_BODY_422
};
