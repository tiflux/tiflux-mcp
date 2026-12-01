/**
 * Formatter de aditivo (rider) de contrato — compartilhado por
 * list_contract_riders, get_contract_rider, create_contract_rider e
 * update_contract_rider (spec 2026-11-25-contratos-horas-...).
 *
 * Valores monetarios vem "--" sem a permissao de ver valores: `currencyBRL`
 * passa o texto cru. `description` (ate 5000 chars na API) e truncada na
 * listagem e exibida ate DETAIL_DESCRIPTION_MAX no detalhe, com indicador.
 */

const { currencyBRL, money, truncate, dateTime, footer } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { periodLabel, billingLabel } = require('../_shared/contractModality');
const { discountCell } = require('../_shared/contractShared');

const LIST_DESCRIPTION_MAX = 120;
const DETAIL_DESCRIPTION_MAX = 1000;

const RIDER_ID_HINT = 'Informe rider_id com o ID do aditivo (inteiro positivo). Para achar o ID, use list_contract_riders com o contract_id.';

/** "1.0", "2.1"... (numero.versao). */
function riderLabel(r) {
  return `${r?.rider_number ?? '—'}.${r?.release ?? '—'}`;
}

/** Vigencia "inicio → fim"; aditivo de cancelamento mostra "cancelado em". */
function riderPeriod(r) {
  const start = r.start_date || '—';
  if (r.cancelled) return `${start} → cancelado em ${r.cancel_date || '—'}`;
  return `${start} → ${r.cancel_date || '—'}`;
}

/** Horas por ciclo ("160:00", com o decimal quando vier). */
function riderHours(r) {
  if (r.qtd_hours === null || r.qtd_hours === undefined) return '—';
  const decimal = r.qtd_hours_decimal !== null && r.qtd_hours_decimal !== undefined ? ` (${r.qtd_hours_decimal} h)` : '';
  return `${r.qtd_hours}${decimal}`;
}

function shortDescription(text, max) {
  if (!text) return '';
  const plain = truncate(String(text), max);
  return plain.replace(/\s+/g, ' ').trim();
}

/** Uma linha (rich) ou linha curta (compact) de listagem; termina com '\n'. */
function formatRiderListItem(r, verbosity) {
  if (verbosity === 'compact') {
    const cancelTag = r.cancelled ? ' | cancelamento' : '';
    return `#${r.id ?? '—'} ${riderLabel(r)} | ${riderPeriod(r)} | ${money(r.value, 'compact')} | ${riderHours(r)}h${cancelTag}\n`;
  }
  const desc = shortDescription(r.description, LIST_DESCRIPTION_MAX);
  const flags = r.cancelled ? ' · **aditivo de cancelamento**' : '';
  const lines = [
    `- **Aditivo ${riderLabel(r)}** (#${r.id ?? '—'}) · ${riderPeriod(r)}${flags}`,
    `  Valor ${currencyBRL(r.value)} · desconto ${discountCell(r.discount_type, r.discount_value)} · horas/ciclo ${riderHours(r)} · ` +
      `hora excedente ${currencyBRL(r.surplus_hour_value)} · vencimento dia ${r.due_day ?? '—'}${accumulationTag(r)}`
  ];
  if (desc) lines.push(`  ${escapeCell(desc)}`);
  return `${lines.join('\n')}\n`;
}

/** Horas cumulativas: ciclos de fechamento em que a hora nao usada vale como credito. Vazio fora da modalidade. */
function hasAccumulation(r) {
  return r.accumulation_cycle !== null && r.accumulation_cycle !== undefined;
}

function accumulationTag(r) {
  return hasAccumulation(r) ? ` · acúmulo ${r.accumulation_cycle} ciclo(s)` : '';
}

function yesNo(value) {
  if (value === true) return 'Sim';
  if (value === false) return 'Não';
  return '—';
}

function monthsLabel(value, fallback = '—') {
  return value === null || value === undefined ? fallback : `${value} meses`;
}

/** Linhas de situacao (vigencia do contrato, editavel, faturamento, apontamentos) — so as presentes. */
function riderStatusLines(r) {
  const lines = [];
  if (r.contract_duration_view !== undefined) lines.push(`**Vigência do contrato:** ${monthsLabel(r.contract_duration_view, 'indeterminada')}`);
  if (r.expiration_date_view !== undefined) lines.push(`**Vencimento do contrato:** ${r.expiration_date_view || '—'}`);
  if (r.editable !== undefined) {
    const editable = r.editable === true
      ? '**Sim — é o último aditivo** (aceita `update_contract_rider` se não tiver faturamento)'
      : 'Não (só o último aditivo é editável)';
    lines.push(`**Editável:** ${editable}`);
  }
  if (r.has_billing !== undefined) lines.push(`**Tem faturamento:** ${yesNo(r.has_billing)}`);
  if (r.has_appointments !== undefined) lines.push(`**Tem apontamentos:** ${yesNo(r.has_appointments)}`);
  return lines;
}

/** Linhas de autoria e descricao (descricao ate DETAIL_DESCRIPTION_MAX, com indicador de corte). */
function riderMetaLines(r) {
  const lines = [];
  if (Array.isArray(r.changed_fields) && r.changed_fields.length > 0) {
    lines.push(`**Campos alterados neste aditivo:** ${r.changed_fields.map(f => escapeCell(String(f))).join(', ')}`);
  }
  if (r.created_by?.name) lines.push(`**Criado por:** ${escapeCell(r.created_by.name)}`);
  if (r.created_at) lines.push(`**Criado em:** ${dateTime(r.created_at)}`);
  const raw = r.description ? String(r.description) : '';
  const description = raw ? truncate(raw, DETAIL_DESCRIPTION_MAX) : '—';
  const cut = raw.length > DETAIL_DESCRIPTION_MAX
    ? ` _(cortada em ${DETAIL_DESCRIPTION_MAX} de ${raw.length} caracteres)_`
    : '';
  lines.push(`**Descrição:** ${description}${cut}`);
  return lines;
}

function riderTitle(r, contractId) {
  const suffix = contractId ? ` — contrato #${contractId}` : '';
  return `Aditivo ${riderLabel(r)} (#${r.id ?? '—'})${suffix}`;
}

/** Detalhe completo de um aditivo (Markdown). `heading` substitui o titulo padrao. */
function formatRiderDetail(r, { verbosity, heading, contractId } = {}) {
  const title = heading || riderTitle(r, contractId);
  if (verbosity === 'compact') {
    const editable = r.editable === true ? ' · editável' : '';
    return `${title}\n${riderPeriod(r)} · ${money(r.value, 'compact')} · ${riderHours(r)}h · venc. dia ${r.due_day ?? '—'}${editable}`;
  }
  return [
    `## ${title}`,
    '',
    `**Vigência:** ${riderPeriod(r)}`,
    `**Valor mensal:** ${currencyBRL(r.value)}`,
    `**Desconto:** ${discountCell(r.discount_type, r.discount_value)}`,
    `**Horas por ciclo de fechamento:** ${riderHours(r)}`,
    `**Valor da hora excedente:** ${currencyBRL(r.surplus_hour_value)}`,
    ...(hasAccumulation(r) ? [`**Ciclo de acúmulo de horas:** ${r.accumulation_cycle} fechamento(s) (por quantos fechamentos as horas não usadas podem ser acumuladas)`] : []),
    `**Dia de vencimento:** ${r.due_day ?? '—'}`,
    `**Ciclo de faturamento:** ${periodLabel(r.period_name)}`,
    `**Ciclo de fechamento:** ${periodLabel(r.closing_period_name)}`,
    `**Cobrança:** ${billingLabel(r.billing_name)}`,
    `**Ciclo de reajuste:** ${monthsLabel(r.duration)}`,
    ...riderStatusLines(r),
    ...riderMetaLines(r)
  ].join('\n');
}

/** Cauda de listagem: aviso de compact automatico + rodape (rich), separados por linha em branco. */
function listTail(notice, verbosity, extra = '') {
  const foot = footer(verbosity);
  const parts = [extra, notice.trim(), foot].filter(Boolean);
  return parts.length > 0 ? `\n${parts.join('\n\n')}` : '';
}

module.exports = {
  listTail,
  LIST_DESCRIPTION_MAX,
  DETAIL_DESCRIPTION_MAX,
  RIDER_ID_HINT,
  riderLabel,
  riderPeriod,
  formatRiderListItem,
  formatRiderDetail
};
