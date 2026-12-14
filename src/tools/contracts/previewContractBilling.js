/**
 * Slice: preview_contract_billing — previa (sem gravar) do impacto de mudar o
 * dia de vencimento ou o faturamento automatico de um contrato de Credito, Horas ou Horas cumulativas.
 *
 * Endpoint: POST /contracts/{id}/billing-preview (via api.previewContractBilling) → 200.
 * Corpo opcional: due_day (1..28), automatic_billing, billing_days_before (0..28).
 * Resposta: affected_cycles[] + contadores de ciclos cuja data de vencimento ou
 * de faturamento cairia no passado. Inativo ou membro de grupo → 404.
 */

const { textResponse } = require('../_shared/response');
const { withValidationResponse } = require('../_shared/errors');
const { listVerbosity, renderUnpagedList } = require('../_shared/format');
const { requirePositiveIdField, isObjectPayload } = require('../_shared/contractShared');
const { runContractRequest, bodyOrThrow } = require('../_shared/contractWriteErrors');
const { pickFields } = require('./contractBody');
const { listTail } = require('./riderFormat');

// A previa nao grava nada, mas a rota exige "Gerenciar contratos" (badge da Swagger):
// a dica de 403 nao pode dizer que e uma operacao de escrita.
const PREVIEW_PERMISSION_HINT =
  '*A prévia é só uma simulação (não grava nada), mas a API exige a permissão "Gerenciar contratos" + Licença Tickets ' +
  '("Visualizar contratos" não basta). A API também responde 403 quando o contrato não pertence à sua organização — confira o ID em `list_contracts`.*';

const PREVIEW_RULES = {
  due_day: { type: 'int', min: 1, max: 28 },
  automatic_billing: { type: 'bool' },
  billing_days_before: { type: 'int', min: 0, max: 28, nullable: true }
};

const schema = {
  name: 'preview_contract_billing',
  description: 'Prévia, SEM GRAVAR nada, do impacto nas parcelas de um contrato Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto ou Por atendimento (Por ticket na API) ao mudar o dia de vencimento (due_day) e/ou o faturamento automático (automatic_billing, billing_days_before). Lista os ciclos afetados (vencimento atual → novo, nova data de faturamento) e destaca os que ficariam com vencimento ou faturamento no PASSADO. Rode antes de update_contract com rider.due_day, automatic_billing ou billing_days_before. Sem nenhum campo, a prévia usa a configuração atual. Contrato inativo ou membro de grupo responde "não encontrado". Compartilhado (grupo de contrato): use o portal. Requer "Gerenciar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: { type: 'number', description: 'ID do contrato (list_contracts). Inteiro positivo, obrigatório.' },
      due_day: { type: 'number', description: 'Novo dia de vencimento (1 a 28).' },
      automatic_billing: { type: 'boolean', description: 'Faturamento automático ligado/desligado.' },
      billing_days_before: { type: ['number', 'null'], description: 'Faturar quantos dias antes do vencimento (0 a 28).' }
    },
    required: ['contract_id']
  }
};

function pastFlags(c) {
  const flags = [];
  if (c.will_due_date_be_in_past) flags.push('vencimento no passado');
  if (c.will_billing_payment_date_be_in_past) flags.push('faturamento no passado');
  return flags;
}

function formatCycle(c, verbosity) {
  const flags = pastFlags(c);
  if (verbosity === 'compact') {
    const tag = flags.length > 0 ? ` | ⚠ ${flags.join(', ')}` : '';
    return `${c.billing_date || '—'} | venc ${c.current_due_date || '—'}→${c.new_due_date || '—'} | fat ${c.new_billing_payment_date || '—'}${tag}\n`;
  }
  const warn = flags.length > 0 ? ` · ⚠️ **${flags.join(' e ')}**` : '';
  return `- Ciclo de ${c.billing_date || '—'} (parcela #${c.payment_plan_id ?? '—'}): vencimento ${c.current_due_date || '—'} → ${c.new_due_date || '—'}` +
    ` · faturamento ${c.new_billing_payment_date || '—'}${warn}\n`;
}

function formatPreview(data, contractId, ctx) {
  const d = isObjectPayload(data) ? data : {};
  const cycles = Array.isArray(d.affected_cycles) ? d.affected_cycles : [];
  const { verbosity, notice } = listVerbosity(ctx, cycles.length);
  const dueInPast = d.cycles_with_due_date_in_past ?? cycles.filter(c => c.will_due_date_be_in_past).length;
  const billingInPast = d.cycles_with_billing_payment_date_in_past ?? cycles.filter(c => c.will_billing_payment_date_be_in_past).length;
  const header = [
    `## Prévia de faturamento — contrato #${contractId} (nada foi gravado)`,
    '',
    `**Ciclos com vencimento no passado:** ${dueInPast}`,
    `**Ciclos com faturamento no passado:** ${billingInPast}`,
    ''
  ].join('\n');
  const warning = dueInPast > 0 || billingInPast > 0
    ? '⚠️ *Há ciclos que ficariam com data no passado — confirme com o usuário antes de aplicar com `update_contract`.*'
    : '*Nenhum ciclo ficaria com data no passado.*';
  const list = renderUnpagedList({
    title: 'Ciclos afetados',
    items: cycles,
    renderItem: (c) => formatCycle(c, verbosity),
    emptyMessage: '*Nenhum ciclo afetado.*\n',
    noun: 'ciclos',
    tail: listTail(notice, verbosity, warning)
  });
  return `${header}\n${list}`;
}

async function execute(args, ctx) {
  const contractId = requirePositiveIdField(args, 'contract_id');
  const body = bodyOrThrow(pickFields(args, PREVIEW_RULES));
  return runContractRequest(() => ctx.api.previewContractBilling(contractId, body), {
    title: `Erro na prévia de faturamento do contrato #${contractId}`,
    contractId,
    write: false, // simulacao: timeout pode ser repetido sem risco
    permissionHint: PREVIEW_PERMISSION_HINT,
    onSuccess: (response) => textResponse(formatPreview(response.data, contractId, ctx))
  });
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro na prévia de faturamento', execute) };
