/**
 * Slice: create_contract — cria um contrato de Crédito, Horas, Horas cumulativas ou SaaS/Produto com o aditivo 1.0.
 *
 * Endpoint: POST /contracts (via api.createContract) → 201 objeto contrato
 * (mesmo formato do GET /contracts/{id}; a resposta reusa o formatter do
 * get_contract). Corpo montado/validado em `contractBody.js` (forma e enum);
 * as regras de calendario ficam na API (422 traduzido). Notificacao,
 * deslocamento e arquivo vao pelas tools proprias.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { buildContractBody, contractBodySchemaProps } = require('./contractBody');
const { format: formatContract } = require('./getContract');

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
    message: 'Contratos de Crédito, Horas e Horas cumulativas só aceitam cobrança postecipada: `rider.billing` = 1 (ou omita).'
  }
];

const NEXT_STEPS =
  '*Avisos de vencimento/reajuste, deslocamentos e arquivos não vão no cadastro: use `create_contract_notification` e ' +
  '`create_contract_shift` (arquivo, pelo portal). Antes de mudar vencimento ou faturamento depois, rode `preview_contract_billing`.*';

const schema = {
  name: 'create_contract',
  description: 'Criar um contrato de Crédito, Horas, Horas cumulativas (chamada de "Horas acumuladas" na documentação da API) ou SaaS/Produto com o aditivo (adendo) 1.0. Em SaaS/Produto, informe os itens (nome, quantidade, valor unitário) em rider.items e não informe rider.value: o valor do aditivo é a soma de quantidade × valor unitário (ex.: rider.items [{"name":"Licença Pro","qtd":10,"value":30}] = R$ 300,00 por mês). Obrigatórios: name, client_id, contract_type_id (tipo de modalidade Crédito, Horas, Horas cumulativas ou SaaS/Produto — list_contract_types) e rider com start_date, period, closing_period, due_day e value (ou rider.items em SaaS/Produto); além de contract_duration (vigência, 1 a 120 meses) ou, com vigência indeterminada (contract_duration null), rider.duration (ciclo de reajuste). Por modalidade: Horas e Horas cumulativas exigem rider.qtd_hours e rider.surplus_hour_value (em Horas cumulativas, também rider.accumulation_cycle — ciclo de acúmulo de horas, 1 a 120, no máximo o ciclo de reajuste dividido pelo ciclo de fechamento); Crédito exige rider.internal_value, rider.external_value e rider.remote_value (valor da hora interna, externa e remota, ≥ 0), aceita rider.tax (valor adicional mensal, opcional) e value é o crédito mensal; SaaS/Produto exige rider.items (ao menos 1 item, nomes sem repetir) e closing_period 1. Em Crédito, Horas e Horas cumulativas o início é o dia 1 do mês informado; em SaaS/Produto vale o dia enviado (1 a 28). Ciclos (period/closing_period) aceitam 1, 2, 3, 6 ou 12 meses; o fechamento é múltiplo do faturamento; cobrança só postecipada (billing 1); vencimento dia 1 a 28; billing_days_before 0 a 28, obrigatório com automatic_billing. Com a integração Asaas ativa na organização, automatic_billing true exige o cadastro completo do cliente (endereço, CPF/CNPJ, e-mail financeiro e integração Asaas do cliente). Horas cumulativas não tem renovação automática (automatic_renewal true é recusado). Os obrigatórios por modalidade e as regras de calendário são validados pela API e o erro é traduzido. Avisos (create_contract_notification) e deslocamentos (create_contract_shift) são cadastrados depois, pelas tools próprias. Livre, Compartilhado e Por atendimento ainda não são gravados pelo MCP; use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: contractBodySchemaProps(),
    required: ['name', 'client_id', 'contract_type_id', 'rider']
  }
};

async function execute(args, ctx) {
  const body = bodyOrThrow(buildContractBody(args, { mode: 'create' }), 'Confira os campos obrigatórios e as faixas na descrição da tool.');
  return runContractRequest(() => ctx.api.createContract(body), {
    title: 'Erro ao criar contrato',
    specific: CONTRACT_BODY_422,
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
