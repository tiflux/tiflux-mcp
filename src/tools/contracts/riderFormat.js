/**
 * Formatter de aditivo (rider) de contrato — compartilhado por
 * list_contract_riders, get_contract_rider, create_contract_rider e
 * update_contract_rider (spec 2026-11-25-contratos-horas-...): Livre, Credito, Horas,
 * Horas cumulativas, SaaS/Produto e Por atendimento.
 *
 * Valores monetarios vem "--" sem a permissao de ver valores: `currencyBRL`
 * passa o texto cru. `description` (ate 5000 chars na API) e truncada na
 * listagem e exibida ate DETAIL_DESCRIPTION_MAX no detalhe, com indicador.
 *
 * Credito (spec 2026-12-01-contratos-credito-...): a API serializa o aditivo por
 * modalidade (view `credit` traz `tax`, `internal_value`, `external_value`,
 * `remote_value`; Horas traz `qtd_hours`/`surplus_hour_value`). O aditivo nao traz
 * a modalidade, entao a PRESENCA das chaves de valor-hora identifica Credito
 * (mesmo com "--" sem permissao). Rotulos do portal: "Crédito mensal",
 * "Valor adicional mensal", "Valor da hora interna/externa/remota".
 *
 * SaaS/Produto (spec 2026-12-09-contratos-saas-produto-itens-do-aditivo): a PRESENCA
 * de `items` identifica o aditivo; o detalhe troca as linhas de horas pelo bloco de
 * itens (com teto, `riderItems.js`) seguido do valor mensal "(soma dos itens)", e o
 * compact/listagem mostram "N itens". `changed_fields` e gravado pela API no aditivo
 * ANTERIOR (o que mudou no seguinte): rotulo "Mudou no aditivo seguinte".
 *
 * Livre e Por atendimento (spec 2026-12-14-contratos-livre-por-atendimento-escrita): a view da
 * modalidade (`:free` / `:per_ticket`) sempre traz `max_equipments` / `qtd_tickets`; a PRESENCA
 * da chave identifica o aditivo, avaliada antes do ramo Horas. Rotulos iguais aos do get_contract.
 *
 * Grupo de contrato (spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos): a view `:group`
 * traz `contract_group_id` (listagem) e o detalhe traz `contracts[]` (subcontratos com os valores-hora). O
 * ramo de grupo vem ANTES dos demais: credito mensal, adicional mensal e desconto do grupo (espelhados nos
 * subcontratos) e a tabela de subcontratos com teto proprio ("+N subcontratos nao exibidos").
 */

const { currencyBRL, money, truncate, dateTime, footer, appendWithinBudget } = require('../_shared/format');
const { escapeCell } = require('../_shared/markdown');
const { periodLabel, billingLabel } = require('../_shared/contractModality');
const { discountCell } = require('../_shared/contractShared');
const { formatRiderItemsBlock, changedFieldsLabel } = require('./riderItems');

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

const CREDIT_HOUR_FIELDS = [
  ['internal_value', 'Valor da hora interna'],
  ['external_value', 'Valor da hora externa'],
  ['remote_value', 'Valor da hora remota']
];

/**
 * Aditivo de Credito (view `credit` da API). Validacao viva 2026-12-02: o aditivo de Credito
 * traz os 3 valores-hora preenchidos (a API recusa vazio) e NAO traz `qtd_hours`. Credito =
 * algum valor-hora preenchido (numero ou "--" sem permissao) ou, se vierem todos nulos,
 * chaves de valor-hora presentes sem a chave `qtd_hours` (Horas nunca e lido como Credito
 * so porque a API passou a serializar `internal_value: null`).
 */
function isCreditRider(r) {
  if (!r || typeof r !== 'object') return false;
  if (CREDIT_HOUR_FIELDS.some(([field]) => r[field] !== null && r[field] !== undefined)) return true;
  return CREDIT_HOUR_FIELDS.some(([field]) => field in r) && !('qtd_hours' in r);
}

/** Trecho compacto de Credito: valores-hora interna/externa/remota (so os presentes). */
function creditCompactPart(r) {
  const parts = CREDIT_HOUR_FIELDS
    .filter(([field]) => r[field] !== undefined)
    .map(([field, label]) => `${label.replace('Valor da hora ', 'h ')} ${money(r[field], 'compact')}`);
  return parts.join(' / ') || '—';
}

/** Aditivo SaaS/Produto: traz a lista `items` (decisao por presenca do campo, como Credito). */
function isItemsRider(r) {
  return Array.isArray(r?.items);
}

/** Aditivo Livre (view `:free`): sempre traz `max_equipments`. */
function isFreeRider(r) {
  return !!r && typeof r === 'object' && 'max_equipments' in r;
}

/** Aditivo Por atendimento (view `:per_ticket`): sempre traz `qtd_tickets`. */
function isPerTicketRider(r) {
  return !!r && typeof r === 'object' && 'qtd_tickets' in r;
}

/** Aditivo de grupo de contrato: view `:group` (traz `contract_group_id`) ou detalhe com `contracts[]`. */
function isGroupRider(r) {
  if (!r || typeof r !== 'object') return false;
  return Array.isArray(r.contracts) || (r.contract_group_id !== null && r.contract_group_id !== undefined);
}

// Teto da tabela de subcontratos: cabe em RESPONSE_ITEM_BUDGET (40k) com o cabecalho do aditivo (~1,2k).
const SUBCONTRACTS_BUDGET = 35000;

function subcontractRow(c) {
  const allow = c.allow_appointment === false ? 'Não' : 'Sim';
  return `| #${c.id ?? '—'} | ${escapeCell(c.name || '—')} | ${allow} | ${currencyBRL(c.internal_value)} | ` +
    `${currencyBRL(c.external_value)} | ${currencyBRL(c.remote_value)} |\n`;
}

/** Tabela de subcontratos do aditivo de grupo (nome, Permitir apontar, 3 valores-hora), com teto. */
function formatSubcontractsTable(list) {
  const items = Array.isArray(list) ? list : [];
  if (items.length === 0) return '**Subcontratos:** nenhum';
  const rows = items.map(subcontractRow);
  const fit = appendWithinBudget(rows, { maxChars: SUBCONTRACTS_BUDGET });
  const notice = fit.truncated ? `\n_+${items.length - fit.shown} subcontratos não exibidos._` : '';
  return (`**Subcontratos (${items.length})**\n\n| ID | Nome | Permitir apontar | Hora interna | Hora externa | Hora remota |\n` +
    `|---|---|---|---|---|---|\n${rows.slice(0, fit.shown).join('')}${notice}`).trimEnd();
}

/** Valor cru de quantidade (inteiro) ou "—". */
function qty(value) {
  return value === null || value === undefined ? '—' : String(value);
}

function itemsCount(r) {
  const n = r.items.length;
  return `${n} ${n === 1 ? 'item' : 'itens'}`;
}

/** Trecho compacto da modalidade: N itens (SaaS/Produto), valores-hora (Credito) ou horas por ciclo (Horas). */
function compactModalityPart(r) {
  if (isGroupRider(r)) {
    const subs = Array.isArray(r.contracts) ? ` · ${r.contracts.length} subcontrato(s)` : '';
    return `adic. ${money(r.tax, 'compact')}${subs}`;
  }
  if (isItemsRider(r)) return itemsCount(r);
  if (isFreeRider(r)) return `${qty(r.max_equipments)} equip.`;
  if (isPerTicketRider(r)) return `${qty(r.qtd_tickets)} atend.`;
  return isCreditRider(r) ? creditCompactPart(r) : `${riderHours(r)}h`;
}

/** Linhas de Credito do detalhe (so as chaves presentes). */
function creditDetailLines(r) {
  const lines = [];
  if (r.tax !== undefined) lines.push(`**Valor adicional mensal:** ${currencyBRL(r.tax)}`);
  for (const [field, label] of CREDIT_HOUR_FIELDS) {
    if (r[field] !== undefined) lines.push(`**${label}:** ${currencyBRL(r[field])}`);
  }
  return lines;
}

/** Trecho de Credito da linha de listagem (rich). */
function creditListPart(r) {
  const parts = [];
  if (r.tax !== undefined) parts.push(`valor adicional mensal ${currencyBRL(r.tax)}`);
  for (const [field, label] of CREDIT_HOUR_FIELDS) {
    if (r[field] !== undefined) parts.push(`${label.toLowerCase()} ${currencyBRL(r[field])}`);
  }
  return parts.join(' · ');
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
    return `#${r.id ?? '—'} ${riderLabel(r)} | ${riderPeriod(r)} | ${money(r.value, 'compact')} | ${compactModalityPart(r)}${cancelTag}\n`;
  }
  const desc = shortDescription(r.description, LIST_DESCRIPTION_MAX);
  const flags = r.cancelled ? ' · **aditivo de cancelamento**' : '';
  const valuesLine = listValuesLine(r);
  const lines = [
    `- **Aditivo ${riderLabel(r)}** (#${r.id ?? '—'}) · ${riderPeriod(r)}${flags}`,
    valuesLine
  ];
  if (desc) lines.push(`  ${escapeCell(desc)}`);
  return `${lines.join('\n')}\n`;
}

/** Linha de valores da listagem (rich), por modalidade. */
function listValuesLine(r) {
  const discount = `desconto ${discountCell(r.discount_type, r.discount_value)}`;
  if (isGroupRider(r)) {
    return `  Crédito mensal ${currencyBRL(r.value)} · ${discount} · valor adicional mensal ${currencyBRL(r.tax)} · vencimento dia ${r.due_day ?? '—'}`;
  }
  if (isItemsRider(r)) {
    return `  Valor ${currencyBRL(r.value)} (soma dos itens) · ${discount} · ${itemsCount(r)} · vencimento dia ${r.due_day ?? '—'}`;
  }
  if (isFreeRider(r)) {
    return `  Valor ${currencyBRL(r.value)} · ${discount} · até ${qty(r.max_equipments)} equipamentos · ` +
      `equipamento adicional ${currencyBRL(r.additional_equipment_value)} · vencimento dia ${r.due_day ?? '—'}`;
  }
  if (isPerTicketRider(r)) {
    return `  Valor ${currencyBRL(r.value)} · ${discount} · franquia ${qty(r.qtd_tickets)} atendimentos · ` +
      `atendimento excedente ${currencyBRL(r.surplus_ticket_value)} · vencimento dia ${r.due_day ?? '—'}`;
  }
  return isCreditRider(r)
    ? `  Crédito mensal ${currencyBRL(r.value)} · desconto ${discountCell(r.discount_type, r.discount_value)} · ${creditListPart(r)} · ` +
      `vencimento dia ${r.due_day ?? '—'}`
    : `  Valor ${currencyBRL(r.value)} · desconto ${discountCell(r.discount_type, r.discount_value)} · horas/ciclo ${riderHours(r)} · ` +
      `hora excedente ${currencyBRL(r.surplus_hour_value)} · vencimento dia ${r.due_day ?? '—'}${accumulationTag(r)}`;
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
  // A API grava `changed_fields` no aditivo ANTERIOR: o que mudou no aditivo seguinte.
  const changed = changedFieldsLabel(r.changed_fields);
  if (changed) lines.push(`**Mudou no aditivo seguinte:** ${changed}`);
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

function riderTitle(r, contractId, groupId) {
  let suffix = contractId ? ` — contrato #${contractId}` : '';
  if (groupId) suffix = ` — grupo de contrato #${groupId}`;
  return `Aditivo ${riderLabel(r)} (#${r.id ?? '—'})${suffix}`;
}

/** Detalhe completo de um aditivo (Markdown). `heading` substitui o titulo padrao. */
function formatRiderDetail(r, { verbosity, heading, contractId, groupId } = {}) {
  const title = heading || riderTitle(r, contractId, groupId);
  if (verbosity === 'compact') {
    const editable = r.editable === true ? ' · editável' : '';
    // Subcontratos (valores-hora) tambem no compact: e dado analitico, o assistente le sempre o compact.
    const subs = Array.isArray(r.contracts) ? `\n${formatSubcontractsTable(r.contracts)}` : '';
    return `${title}\n${riderPeriod(r)} · ${money(r.value, 'compact')} · ${compactModalityPart(r)} · venc. dia ${r.due_day ?? '—'}${editable}${subs}`;
  }
  return [
    `## ${title}`,
    '',
    `**Vigência:** ${riderPeriod(r)}`,
    ...valueAndModalityLines(r),
    ...(hasAccumulation(r) ? [`**Ciclo de acúmulo de horas:** ${r.accumulation_cycle} fechamento(s) (por quantos fechamentos as horas não usadas podem ser acumuladas)`] : []),
    `**Dia de vencimento:** ${r.due_day ?? '—'}`,
    `**Ciclo de faturamento:** ${periodLabel(r.period_name)}`,
    `**Ciclo de fechamento:** ${periodLabel(r.closing_period_name)}`,
    `**Cobrança:** ${billingLabel(r.billing_name)}`,
    `**Ciclo de reajuste:** ${monthsLabel(r.duration)}`,
    ...riderStatusLines(r),
    ...riderMetaLines(r),
    ...(Array.isArray(r.contracts) ? ['', formatSubcontractsTable(r.contracts)] : [])
  ].join('\n');
}

/**
 * Valor, desconto e linhas da modalidade do detalhe (rich). SaaS/Produto: bloco de
 * itens no lugar das horas e o valor mensal "(soma dos itens)" logo depois.
 */
function valueAndModalityLines(r) {
  const discount = `**Desconto:** ${discountCell(r.discount_type, r.discount_value)}`;
  if (isGroupRider(r)) {
    return [
      `**Crédito mensal:** ${currencyBRL(r.value)}`, discount, `**Valor adicional mensal:** ${currencyBRL(r.tax)}`,
      '_Crédito mensal, valor adicional e desconto são do grupo e valem para todos os subcontratos; o valor da hora é por subcontrato._'
    ];
  }
  if (isItemsRider(r)) {
    const block = formatRiderItemsBlock(r.items).trimEnd() || '**Itens:** nenhum';
    return [block, `**Valor mensal:** ${currencyBRL(r.value)} (soma dos itens)`, discount];
  }
  if (isCreditRider(r)) return [`**Crédito mensal:** ${currencyBRL(r.value)}`, discount, ...creditDetailLines(r)];
  if (isFreeRider(r)) {
    return [
      `**Valor mensal:** ${currencyBRL(r.value)}`, discount,
      `**Máx. de equipamentos:** ${qty(r.max_equipments)}`, `**Valor por equipamento adicional:** ${currencyBRL(r.additional_equipment_value)}`
    ];
  }
  if (isPerTicketRider(r)) {
    return [
      `**Valor mensal:** ${currencyBRL(r.value)}`, discount,
      `**Franquia de atendimentos:** ${qty(r.qtd_tickets)}`, `**Valor do atendimento excedente:** ${currencyBRL(r.surplus_ticket_value)}`
    ];
  }
  return [
    `**Valor mensal:** ${currencyBRL(r.value)}`, discount,
    `**Horas por ciclo de fechamento:** ${riderHours(r)}`, `**Valor da hora excedente:** ${currencyBRL(r.surplus_hour_value)}`
  ];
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
  isCreditRider,
  isItemsRider,
  isFreeRider,
  isPerTicketRider,
  isGroupRider,
  formatSubcontractsTable,
  SUBCONTRACTS_BUDGET,
  formatRiderListItem,
  formatRiderDetail
};
