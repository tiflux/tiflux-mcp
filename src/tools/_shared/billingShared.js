/**
 * Helpers compartilhados pelos slices de faturamento (`src/tools/billings/`):
 * get_billings_history, list_billing_cycles e list_pending_billings.
 *
 * Os 3 endpoints /reports/billings/* exigem a mesma permissao ("Faturar servicos
 * avulsos e contratos" + licenca Tickets), aceitam o par contract_id /
 * contract_group_id e mostram o contrato do mesmo jeito. Extraido do inline do
 * getBillingsHistory quando o 2o e 3o slice apareceram.
 */

const { apiFailureResponse, extractApiErrorCode, formatApiErrorDetail } = require('./errors');
const { contractsLicenseErrorResponse } = require('./contractShared');
const { ValidationError } = require('./validators');
const { escapeCell } = require('./markdown');
const { pagination, footer, appendWithinBudget, cutCountLabel, RESPONSE_ITEM_BUDGET } = require('./format');

const BILLING_PERMISSION_TAIL =
  '*Esta rota exige a permissão "Faturar serviços avulsos e contratos" e licença de Tickets. Verifique suas permissões com o administrador.*';

/**
 * Orcamento da busca de `client_name` quando ela vem ANTES de um relatorio de faturamento
 * (1 tentativa de ate 50s): uma tentativa de ate 10s (prazo total), sem retry. Com o padrao
 * (15s + 3 retries) a busca sozinha podia consumir o prazo da Lambda antes do relatorio.
 */
const CLIENT_LOOKUP_BEFORE_REPORT = Object.freeze({ timeout: 10000, hardTimeout: true, maxRetries: 0 });

const DEFAULT_TIMEOUT_TITLE = '**❌ O relatório de faturamentos demorou demais para este recorte**';
const DEFAULT_TIMEOUT_HINT =
  'Repetir o mesmo pedido não ajuda: diminua o recorte (período, cliente, contrato ou `limit`) e peça de novo.';

/**
 * Erro da API nos relatorios de faturamento (`response.error` presente).
 * 401 chave invalida; 403 `40304` licenca Tickets (texto compartilhado com contratos);
 * 403 (`40301` ou sem codigo) permissao de faturamento; 422 com `detail.<param>`;
 * `TIMEOUT` (uma tentativa de ate 50s, sem retry — custo do calculo para o recorte) → titulo
 * "demorou demais" + dica de recorte menor do slice (nunca "tente novamente em instantes");
 * demais status → generico. As linhas `**Código:**`/`**Mensagem:**` sao mantidas.
 *
 * @param {string} title - sufixo do titulo generico (ex: "buscar histórico de faturamentos")
 * @param {{status: number|string, error: string}} response
 * @param {{title?: string, hint?: string}} [timeout] - titulo e dica do TIMEOUT (cada slice passa os seus)
 */
function billingApiErrorResponse(title, response, timeout = {}) {
  if (response.status === 'TIMEOUT') {
    return apiFailureResponse(
      timeout.title || DEFAULT_TIMEOUT_TITLE,
      response,
      `*${timeout.hint || DEFAULT_TIMEOUT_HINT}*`
    );
  }
  const status = Number(response.status);
  if (status === 403) {
    if (extractApiErrorCode(response) === 40304) return contractsLicenseErrorResponse();
    return apiFailureResponse('**❌ Sem permissão para acessar faturamentos**', response, BILLING_PERMISSION_TAIL);
  }
  if (status === 422) {
    const detail = formatApiErrorDetail(response);
    const detailBlock = detail ? `${detail}\n` : '';
    return apiFailureResponse(
      '**❌ Parâmetros inválidos para o relatório de faturamentos**',
      response,
      `${detailBlock}*Verifique os filtros de data e parâmetros informados.*`
    );
  }
  if (status === 401) {
    return apiFailureResponse(
      '**❌ Chave de API inválida ou expirada**',
      response,
      '*Verifique se a chave TIFLUX_API_KEY está correta e ativa.*'
    );
  }
  return apiFailureResponse(`**❌ Erro ao ${title}**`, response, '*Verifique suas permissões e os filtros aplicados.*');
}

/** Par de datas obrigatorio em conjunto (`start` exige `end` e vice-versa). Lanca ValidationError. */
function requireDatePair(args, startKey, endKey, label) {
  const hasStart = Boolean(args[startKey]);
  const hasEnd = Boolean(args[endKey]);
  if (hasStart === hasEnd) return;
  const missing = hasStart ? endKey : startKey;
  const given = hasStart ? startKey : endKey;
  throw new ValidationError(
    `${missing} ausente: ${startKey} e ${endKey} devem ser informados juntos`,
    { hint: `Informe ${missing} (YYYY-MM-DD) junto com ${given} para definir o intervalo de ${label}.` }
  );
}

/** `contract_id` e `contract_group_id` juntos: a API devolve lista vazia em silencio. */
function rejectContractAndGroup(args) {
  if (args.contract_id != null && args.contract_group_id != null) {
    throw new ValidationError(
      'contract_id e contract_group_id não podem ser informados juntos',
      { hint: 'Informe só um: contract_id para um contrato ou contract_group_id para um grupo de contrato (a API devolveria lista vazia sem avisar).' }
    );
  }
}

/** `#id nome` (contrato) ou `#id nome · grupo`; ausente → `—`. Nome passa por escapeCell. */
function contractRefCell(contract) {
  if (!contract || contract.id == null) return '—';
  const name = contract.name ? ` ${escapeCell(contract.name)}` : '';
  const group = contract.kind === 'contract_group' ? ' · grupo' : '';
  return `#${contract.id}${name}${group}`;
}

/** Dica de estado vazio com `contract_id`: contrato membro de grupo nao tem parcela propria. */
const MEMBER_OF_GROUP_HINT =
  'Contrato membro de grupo não tem parcelas próprias (elas pertencem ao grupo): tente `contract_group_id` com o ID do grupo. ' +
  'Contrato de outra organização também devolve lista vazia (não 404).';

/**
 * limit/offset efetivos: mesmo clamp aplicado em `api.get*` (limit 1..200, offset >= 1),
 * senao a deteccao de "proxima pagina" mente acima de 200.
 */
function effectivePage(limit, offset) {
  return {
    limit: Math.min(200, Math.max(1, Number.parseInt(limit) || 20)),
    offset: Math.max(1, Number.parseInt(offset) || 1)
  };
}

/** Numero de itens ja vistos antes desta pagina: `(offset - 1) * limit` (offset e pagina 1-based). */
function pageStartIndex(offset, limit) {
  return (offset - 1) * limit;
}

// Folga reservada no orcamento para o bloco de soma/cabecalho, recalculados sobre os
// itens mostrados depois do corte (os numeros podem mudar alguns digitos de tamanho).
const SUM_BLOCK_SLACK = 60;

/**
 * Esqueleto de listagem de faturamento (ciclos e pendentes) com teto de ~40k
 * caracteres: `lead + cabecalho + linhas (+ linha de corte) + resumo + paginacao + rodape`.
 * Quando corta, o cabecalho conta so as linhas mostradas e o resumo (soma, notas) e
 * recalculado sobre elas — continuacoes (offset/limit sugeridos) se somam sem repetir linha.
 *
 * @param {object} p
 * @param {Array} p.items - itens da pagina
 * @param {string} p.verbosity - 'rich' | 'compact'
 * @param {number} p.offset - pagina efetiva (1-based)
 * @param {number} p.limit - limit efetivo
 * @param {number} [p.total] - X-Total-Items
 * @param {string} p.unit - unidade na paginacao/corte
 * @param {string} [p.notice] - aviso de compact automatico
 * @param {string} [p.lead] - texto fixo ANTES da tabela (nunca e cortado)
 * @param {{head: Function, row: Function, summary: Function}} p.rich
 * @param {{head: Function, row: Function, summary: Function}} p.compact
 *   `head(countLabel, items)`, `row(item)` (termina com \n), `summary(shownItems, {truncated})`
 */
function renderBillingList({ items, verbosity, offset, limit, total, unit, notice = '', lead = '', rich, compact }) {
  const v = verbosity || 'rich';
  const f = v === 'compact' ? compact : rich;
  const paginationInfo = pagination({ offset, limit, count: items.length, total, unit }, v);
  const footerStr = footer(v);
  let tail = notice;
  if (v !== 'compact') tail = footerStr ? `\n${footerStr}` : '';
  const cutLabel = (n) => cutCountLabel(n, total, items.length);
  const headLen = Math.max(f.head(items.length, items).length, f.head(cutLabel(items.length), items).length);
  const fixed = lead.length + headLen + f.summary(items, { truncated: true }).length + paginationInfo.length + tail.length + SUM_BLOCK_SLACK;
  const fit = appendWithinBudget(items.map(f.row), { offset, limit, unit, verbosity: v, total, maxChars: RESPONSE_ITEM_BUDGET - fixed });
  const shown = items.slice(0, fit.shown);
  const head = fit.truncated ? f.head(cutLabel(fit.shown), shown) : f.head(items.length, items);
  return `${lead}${head}${fit.text}${f.summary(shown, { truncated: fit.truncated })}${fit.truncated ? '' : paginationInfo}${tail}`;
}

module.exports = {
  effectivePage,
  pageStartIndex,
  renderBillingList,
  billingApiErrorResponse,
  requireDatePair,
  rejectContractAndGroup,
  contractRefCell,
  MEMBER_OF_GROUP_HINT,
  CLIENT_LOOKUP_BEFORE_REPORT
};
