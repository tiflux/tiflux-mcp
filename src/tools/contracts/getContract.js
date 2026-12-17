/**
 * Slice: get_contract — detalhe de um contrato individual (nao-Compartilhado).
 *
 * Endpoint: GET /contracts/{id} (via api.getContract).
 *
 * 404 especial: um contrato que e MEMBRO de um grupo de contrato (modalidade
 * Compartilhado) responde 404 nesta rota mesmo com o ID existindo — o
 * controller Rails checa `@contract.is_shared?` explicitamente antes de
 * renderizar ("Contrato membro de grupo e consultado pelo grupo, como na
 * listagem"). A API nao expoe essa distincao no corpo do erro (mesmo shape de
 * "nao encontrado" para ID inexistente ou ID de membro), entao a mensagem de
 * 404 cobre as duas possibilidades e sugere `get_contract_group` quando
 * aplicavel — mesma armadilha ja documentada em get_contract_group (IDs de
 * contrato e de grupo sao independentes e podem colidir; `kind` de
 * list_contracts indica qual rota usar).
 *
 * Mascaramento de valores: mesma regra de get_contract_group/list_contracts —
 * campos monetarios do aditivo vem "--" sem a permissao "Visualizar valores
 * dos tickets"; a tool renderiza o que a API devolve, sem mascara propria.
 *
 * Inicio do contrato (linha "Início do contrato"): o detalhe so traz o
 * ULTIMO aditivo, cujo `start_date` nao e o inicio do contrato quando ele foi
 * renovado. Regra (apresentacao, mesma do roteiro de contratos): aditivo 1
 * versao 0 → `last_rider.start_date` sem chamada extra (o aditivo 1 nunca e
 * excluido — a API so exclui o ultimo e exige um anterior); senao →
 * GET /contracts/{id}/histories (limit 200, a API devolve do mais novo para o
 * mais antigo e `offset` e pagina) ate HISTORY_MAX_PAGES paginas, resumo por
 * aditivo/versao (`summarizeRiders` do get_contract_history: foto mais recente,
 * excluidos fora) e o menor `start_date` — o mesmo `minimum(:start_date)` que a
 * API usa sobre os aditivos atuais. Historico maior que o teto → busca tambem a
 * ultima pagina (eventos mais antigos) e marca "(aprox.)"; falha do historico →
 * "— (consulte get_contract_history)" sem derrubar a tool.
 *
 * Situacao "Início agendado": `start_scheduled === true` (primeiro aditivo
 * comeca no futuro). Ausente (payload antigo) → segue "Ativo".
 *
 * Formatadores do cadastro (desconto, faturamento, lembrete de consumo,
 * cabecalho do ultimo aditivo) e respostas de erro comuns as tools de
 * contrato vivem em `_shared/contractShared.js` (extraidos no pos-review do
 * PR #109, duplicacao apontada pelo SonarCloud).
 */

const { textResponse } = require('../_shared/response');
const { toolErrorResponse, withValidationResponse, apiFailureResponse, extractApiErrorCode } = require('../_shared/errors');
const { footer, currencyBRL, truncate, dateTime } = require('../_shared/format');
const { modalityLabel, periodLabel, billingLabel } = require('../_shared/contractModality');
const {
  contractsLicenseErrorResponse, contractApiErrorResponse, contractsAccessDeniedResponse,
  requirePositiveIdField, isObjectPayload, unexpectedPayloadResponse,
  discountCell, formatBilling, formatConsumptionReminder, lastRiderHeaderLines, contractNotFoundHint,
  contractExtrasLines, formatContractExtrasCompact
} = require('../_shared/contractShared');
const { formatRiderItemsBlock } = require('./riderItems');
const { summarizeRiders } = require('./getContractHistory');

const schema = {
  name: 'get_contract',
  description: 'Buscar o detalhe de um contrato individual (nao-Compartilhado) pelo ID: nome, cliente, tipo de contrato (nome + modalidade), situação (ativo/início agendado/inativo/expirado/cancelado/cancelamento agendado, faturado, com apontamentos; "Início agendado" = o contrato ainda não começou e não tem ciclo de consumo até o início, com a data em "começa em"; com cancelamento já marcado, "Início agendado (começa em <data>) (cancelamento agendado)"), início do contrato (linha "Início do contrato": o início real do contrato, mesmo renovado, sem precisar do get_contract_history; considera a versão mais recente de cada aditivo e ignora os excluídos; "(aprox.)" quando o histórico passa de 1000 eventos), expiração, duração, renovação automática, permite apontar (se o contrato aceita apontamento: com "Não", os aditivos dele somem de get_ticket_service_types e create_appointment é recusado), permite apontamento pendente de reajuste, faturamento (automático com N dias, ou em lote), lembretes de consumo (um alerta por linha: escopo contrato e/ou deslocamentos, percentuais e e-mails), observações técnicas, datas de criação/atualização e o último aditivo (número, versão, vencimento, valor, desconto, descrição, período de fechamento, periodicidade, cobrança, e campos específicos por modalidade quando presentes no payload — franquia de horas e valor da hora excedente em Horas/Horas cumulativas, franquia de atendimentos em Por atendimento, crédito mensal, valor adicional mensal e valor da hora interna/externa/remota em Crédito, limite de equipamentos em Livre — e itens em SaaS/Produto: nome, "#id", quantidade, valor unitário, total e o que mudou no aditivo seguinte). Contratos Livre, de Crédito, Horas, Horas cumulativas, SaaS/Produto e Por atendimento são graváveis pelo MCP (create_contract, update_contract, create_contract_rider etc.); grupo Compartilhado também, com contract_group_id nessas tools (detalhe em get_contract_group). Também traz avisos de vencimento e reajuste (e-mail, dias antes), deslocamentos ativos (valor e quantidade inclusa no período; valor "--" sem a permissão de valores), anexos (nome, tipo, tamanho e link temporário) e a modalidade de faturamento quando difere do tipo atual. O detalhe só traz o ÚLTIMO aditivo (o "Início" dentro do bloco do aditivo é o início desse aditivo, não do contrato) — para aditivos anteriores (valor e início de cada um, inclusive os excluídos), use get_contract_history. Para saber quanto do contrato já foi consumido e o saldo por ciclo de faturamento, use get_contract_usage. Atenção: um contrato que é MEMBRO de um grupo de contrato (modalidade Compartilhado) responde 404 aqui mesmo que o ID exista — use get_contract_group nesse caso (e contract_group_id nas tools de escrita) (o campo `kind` de list_contracts indica qual rota usar: "contract" → get_contract, "contract_group" → get_contract_group). Campos monetários do aditivo vêm "--" sem a permissão "Visualizar valores dos tickets". Requer permissão "Visualizar contratos" + Licença Tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      contract_id: {
        type: 'number',
        description: 'ID do contrato (obtido de uma linha de list_contracts sem sufixo "· grupo"). Inteiro positivo, obrigatório.'
      }
    },
    required: ['contract_id']
  }
};

const SCHEDULED = 'Início agendado';
const CANCELLATION_SUFFIX = ' (cancelamento agendado)';

/**
 * Situação do contrato: precedência cancelado > cancelamento agendado >
 * expirado > inativo > início agendado > ativo. Contrato que ainda não começou
 * e já tem cancelamento marcado sai "Início agendado (cancelamento agendado)",
 * o mesmo rótulo da linha em list_contracts.
 */
function situacaoLabel(contract) {
  if (contract.cancelled) return 'Cancelado';
  if (contract.cancellation_scheduled) {
    return contract.start_scheduled === true ? `${SCHEDULED}${CANCELLATION_SUFFIX}` : 'Cancelamento agendado';
  }
  if (contract.expired) return 'Expirado';
  if (contract.inactive) return 'Inativo';
  if (contract.start_scheduled === true) return SCHEDULED;
  if (contract.active) return 'Ativo';
  return '—';
}

const HISTORY_LIMIT = 200;
/**
 * O histórico é opcional no get_contract (falha vira "— (consulte get_contract_history)"):
 * uma tentativa de até 8s por página. Pior caso: GET /contracts/{id} (orçamento comum de 28s)
 * + 1ª página (8s) + demais páginas em paralelo (8s) = ~44s, abaixo dos ~60s do cliente MCP
 * e dos 65s da Lambda. Sem isso, cada etapa podia retentar até 28s (~84s).
 */
const HISTORY_REQUEST = Object.freeze({ timeout: 8000, hardTimeout: true, maxRetries: 0 });
const HISTORY_MAX_PAGES = 5;
const START_UNAVAILABLE = '— (consulte get_contract_history)';

/**
 * Início do contrato sem chamada extra: aditivo 1 versão 0 → `last_rider.start_date`.
 * Versão > 0 do aditivo 1 tem início próprio (posterior). Retorna `null` quando
 * precisa do histórico ou não há aditivo.
 */
function startFromLastRider(contract) {
  const rider = contract.last_rider;
  if (!rider || rider.start_date == null) return null;
  if (rider.rider_number === 1 && (rider.release ?? 0) === 0) return { date: rider.start_date };
  return null;
}

/**
 * Menor `start_date` entre os aditivos atuais do histórico: foto mais recente
 * de cada aditivo/versão, sem os excluídos (datas ISO `YYYY-MM-DD` comparam como texto).
 * `incomplete`: o histórico não tem a foto do aditivo 1 versão 0 — contrato anterior ao
 * início do registro de histórico, então a data é só o primeiro registro (vira "(aprox.)").
 */
function earliestStartDate(events) {
  let min = null;
  let hasFirstRider = false;
  for (const entry of summarizeRiders(events)) {
    if (entry.rider_number === 1 && entry.release === 0 && entry.snapshot) hasFirstRider = true;
    if (entry.excluded) continue;
    const d = entry.snapshot?.start_date;
    if (typeof d === 'string' && d && (min === null || d < min)) min = d;
  }
  return { date: min, incomplete: !hasFirstRider };
}

/** Uma página do histórico, ou `null` em falha/payload inesperado. */
async function historyPage(api, contractId, page) {
  const response = await api.getContractHistories(contractId, { offset: page, limit: HISTORY_LIMIT }, HISTORY_REQUEST);
  if (!response || response.error || !Array.isArray(response.data)) return null;
  return response;
}

/**
 * Eventos do histórico: 1ª página; com `total` maior, as páginas seguintes até
 * o teto em paralelo e, além do teto, a última (eventos mais antigos) + `approx`.
 * Sem `total` e com a 1ª página cheia, não dá para saber se há mais → `approx`.
 */
async function fetchHistoryEvents(api, contractId) {
  const first = await historyPage(api, contractId, 1);
  if (!first) return null;
  const total = Number.isInteger(first.total) ? first.total : undefined;
  if (total === undefined) return { events: first.data, approx: first.data.length >= HISTORY_LIMIT };
  const lastPage = Math.ceil(total / HISTORY_LIMIT);
  if (lastPage <= 1) return { events: first.data, approx: false };
  const pages = [];
  for (let p = 2; p <= Math.min(lastPage, HISTORY_MAX_PAGES); p++) pages.push(p);
  const approx = lastPage > HISTORY_MAX_PAGES;
  if (approx) pages.push(lastPage);
  const rest = await Promise.all(pages.map((p) => historyPage(api, contractId, p)));
  if (rest.includes(null)) return null;
  return { events: [first.data, ...rest.map((r) => r.data)].flat(), approx };
}

/**
 * Resolve o início do contrato (ver cabeçalho). Nunca lança: falha do
 * histórico vira `{ failed: true }` e o detalhe sai normal.
 * @returns {Promise<{date?: string, approx?: boolean, failed?: boolean}|null>}
 */
async function resolveContractStart(api, contract) {
  const direct = startFromLastRider(contract);
  if (direct) return direct;
  if (!contract.last_rider) return null;
  try {
    const history = await fetchHistoryEvents(api, contract.id);
    if (!history) return { failed: true };
    const { date, incomplete } = earliestStartDate(history.events);
    if (!date) return { failed: true };
    return { date, approx: history.approx || incomplete };
  } catch {
    return { failed: true };
  }
}

/** Texto da data de início: "2026-12-01", "2026-12-01 (aprox.)" ou o aviso de indisponível. */
function startText(start) {
  if (!start) return null;
  if (start.failed || !start.date) return START_UNAVAILABLE;
  return start.approx ? `${start.date} (aprox.)` : start.date;
}

/** `allow_appointment` ("Permitir apontar"): ausente/null → "—" (payload antigo). */
function allowAppointmentLabel(value) {
  if (value === true) return 'Sim';
  if (value === false) return 'Não';
  return '—';
}

/** Itens do ultimo aditivo (SaaS/Produto): linha com ID e `changed_fields`, teto `ITEMS_BUDGET`. */
function formatRiderItems(items) {
  return formatRiderItemsBlock(items, { title: '- Itens:', indent: '  ' });
}

/** `qtd_hours_decimal` com 1 casa e vírgula (ex: 30 → "30,0 h") — franquia da API costuma vir redonda. */
function decimalHour(n) {
  return `${Number(n).toFixed(1).replace('.', ',')} h`;
}

// Campos do aditivo por modalidade (A2/H3): a API tem uma view por modalidade
// no aditivo (`contract_rider_blueprint.rb`), mas so expoe os campos que de
// fato existem naquele aditivo — a decisao de renderizar e SEMPRE por
// presenca do campo no payload (`!= null`), nunca checando
// `contract.contract_type.modality` (o slice nao tem esse dado aqui e nao
// deveria depender dele: ver guardrail BE-003, isso e so apresentacao). Um
// helper por grupo de campos mantem a complexidade ciclomatica baixa.

function commonRiderLines(lastRider) {
  const lines = [];
  if (lastRider.start_date != null) lines.push(`- Início: ${lastRider.start_date}`);
  // `cancel_date` e o FIM DA VIGENCIA do aditivo (portal: "Data de expiracao";
  // start_date + duration - 1 dia), preenchido em todo aditivo. So vira data de
  // cancelamento quando `cancelled: true` (aditivo de cancelamento).
  if (lastRider.cancelled) {
    lines.push(`- Cancelado em ${lastRider.cancel_date ?? '—'}`);
  } else if (lastRider.cancel_date != null) {
    lines.push(`- Fim da vigência: ${lastRider.cancel_date}`);
  }
  if (lastRider.period_name != null) lines.push(`- Periodicidade: ${periodLabel(lastRider.period_name)}`);
  if (lastRider.billing_name != null) lines.push(`- Cobrança: ${billingLabel(lastRider.billing_name)}`);
  if (lastRider.closing_period_name) lines.push(`- Período de fechamento: ${periodLabel(lastRider.closing_period_name)}`);
  return lines;
}

/** Horas / Horas cumulativas. */
function hoursRiderLines(lastRider) {
  const lines = [];
  if (lastRider.qtd_hours != null) {
    const decimal = lastRider.qtd_hours_decimal != null ? ` (${decimalHour(lastRider.qtd_hours_decimal)})` : '';
    lines.push(`- Franquia de horas: ${lastRider.qtd_hours}${decimal}`);
  }
  if (lastRider.surplus_hour_value != null) lines.push(`- Valor da hora excedente: ${currencyBRL(lastRider.surplus_hour_value)}`);
  if (lastRider.accumulation_cycle != null) lines.push(`- Ciclo de acumulação: ${lastRider.accumulation_cycle} fechamento(s)`);
  return lines;
}

/** Por atendimento. */
function ticketRiderLines(lastRider) {
  const lines = [];
  if (lastRider.qtd_tickets != null) lines.push(`- Franquia de atendimentos: ${lastRider.qtd_tickets}`);
  if (lastRider.surplus_ticket_value != null) lines.push(`- Valor do atendimento excedente: ${currencyBRL(lastRider.surplus_ticket_value)}`);
  return lines;
}

/** Crédito (rótulos do portal: "Valor da hora interna/externa/remota"). */
function creditRiderLines(lastRider) {
  const lines = [];
  if (lastRider.internal_value != null) lines.push(`- Valor da hora interna: ${currencyBRL(lastRider.internal_value)}`);
  if (lastRider.external_value != null) lines.push(`- Valor da hora externa: ${currencyBRL(lastRider.external_value)}`);
  if (lastRider.remote_value != null) lines.push(`- Valor da hora remota: ${currencyBRL(lastRider.remote_value)}`);
  return lines;
}

/** Modalidade Crédito (`contract_type.modality` "Credit"; sem diferenciar maiúsculas, por garantia). */
function isCreditModality(modality) {
  return typeof modality === 'string' && modality.trim().toLowerCase() === 'credit';
}

/** Livre. */
function freeRiderLines(lastRider) {
  const lines = [];
  if (lastRider.max_equipments != null) lines.push(`- Máx. de equipamentos: ${lastRider.max_equipments}`);
  if (lastRider.additional_equipment_value != null) lines.push(`- Valor por equipamento adicional: ${currencyBRL(lastRider.additional_equipment_value)}`);
  return lines;
}

function formatLastRiderRich(lastRider, modality) {
  if (!lastRider) return '*Nenhum aditivo encontrado.*\n';
  const descricao = lastRider.description ? truncate(lastRider.description, 800) : '—';
  // `tax` nao aparece no exemplo da Swagger de GET /contracts/{id} (aparece no
  // de contract-groups); mantido defensivo — so renderiza se a API mandar.
  const taxLine = lastRider.tax !== undefined ? [`- Valor adicional mensal: ${currencyBRL(lastRider.tax)}`] : [];
  const createdByLine = lastRider.created_by?.name ? [`- Criado por: ${lastRider.created_by.name}`] : [];

  const lines = [
    ...lastRiderHeaderLines(lastRider, isCreditModality(modality) ? 'Crédito mensal' : 'Valor mensal'),
    ...taxLine,
    `- Desconto: ${discountCell(lastRider.discount_type, lastRider.discount_value)}`,
    ...commonRiderLines(lastRider),
    ...hoursRiderLines(lastRider),
    ...ticketRiderLines(lastRider),
    ...creditRiderLines(lastRider),
    ...freeRiderLines(lastRider),
    `- Descrição: ${descricao}`,
    ...createdByLine
  ];

  const itemsBlock = formatRiderItems(lastRider.items);
  return lines.join('\n') + '\n' + itemsBlock;
}

/**
 * `billing_modality` (gravada na criacao a partir do tipo): so aparece quando
 * diverge de `contract_type.modality` ou quando e `null` (contrato legado).
 * `undefined` (campo ausente — API/mocks antigos) nao mostra nada.
 */
function billingModalityLine(contract) {
  if (contract.billing_modality === undefined) return [];
  if (contract.billing_modality === null) return ['**Modalidade de faturamento:** não registrada (contrato legado)'];
  const typeModality = contract.contract_type?.modality;
  if (contract.billing_modality === typeModality) return [];
  const current = typeModality ? modalityLabel(typeModality) : '—';
  return [`**Modalidade de faturamento:** ${modalityLabel(contract.billing_modality)} (difere do tipo atual: ${current})`];
}

/**
 * Rich: situação com "(começa em <data>)" logo depois de "Início agendado" (antes do
 * "(cancelamento agendado)", quando houver) e a linha "Início do contrato".
 */
function startRichParts(situacao, start) {
  const inicio = startText(start);
  const situacaoText = situacao.startsWith(SCHEDULED) && start?.date
    ? `${SCHEDULED} (começa em ${inicio})${situacao.slice(SCHEDULED.length)}`
    : situacao;
  const inicioLine = inicio ? [`**Início do contrato:** ${inicio}`] : [];
  return { situacaoText, inicioLine };
}

function formatContractCompact(contract, situacao, start) {
  const clientLabel = contract.client ? `${contract.client.name} (#${contract.client.id})` : '—';
  const valorMensal = currencyBRL(contract.last_rider?.value);
  let text = `**${contract.name || 'N/A'}** (#${contract.id})\n`;
  const inicio = startText(start);
  const inicioSuffix = inicio ? ` · início ${inicio}` : '';
  text += `Cliente: ${clientLabel} · Situação: ${situacao}${inicioSuffix} · Valor mensal: ${valorMensal}`;
  if (contract.allow_appointment === false) text += ' · não permite apontar';
  const counts = formatContractExtrasCompact(contract);
  if (counts) text += `\n${counts}`;
  return text;
}

/**
 * @param {object} contract - payload de GET /contracts/{id}
 * @param {string} [verbosity]
 * @param {object|null} [start] - início resolvido por resolveContractStart; ausente → só o
 *   caso sem chamada extra (aditivo 1)
 */
function formatContract(contract, verbosity, start) {
  const v = verbosity || 'rich';
  const situacao = situacaoLabel(contract);
  const contractStart = start === undefined ? startFromLastRider(contract) : start;

  if (v === 'compact') return formatContractCompact(contract, situacao, contractStart);

  const { situacaoText, inicioLine } = startRichParts(situacao, contractStart);

  const clientLine = contract.client ? `${contract.client.name} (#${contract.client.id})` : '—';
  const typeLine = contract.contract_type
    ? `${contract.contract_type.name} (#${contract.contract_type.id}) · ${modalityLabel(contract.contract_type.modality)}`
    : '—';
  const duracaoLine = contract.duration != null ? `${contract.duration} meses` : '—';
  const observacoes = contract.technical_observations ? truncate(contract.technical_observations, 800) : null;

  const flags = [];
  if (contract.billed) flags.push('faturado');
  if (contract.has_appointments) flags.push('com apontamentos');
  if (contract.readjust) flags.push('pendente de reajuste');
  const flagsSuffix = flags.length > 0 ? ` (${flags.join(', ')})` : '';

  const lines = [
    `## ${contract.name || 'N/A'} (#${contract.id})`,
    '',
    `**Cliente:** ${clientLine}`,
    `**Tipo:** ${typeLine}`,
    `**Situação:** ${situacaoText}${flagsSuffix}`,
    ...inicioLine,
    `**Expiração:** ${contract.expiration_date || '—'}`,
    `**Duração:** ${duracaoLine}`,
    `**Renovação automática:** ${contract.automatic_renewal ? 'Sim' : 'Não'}`,
    `**Permite apontar:** ${allowAppointmentLabel(contract.allow_appointment)}`,
    `**Permite apontamento pendente de reajuste:** ${contract.permit_appointments_readjustment ? 'Sim' : 'Não'}`,
    `**Faturamento:** ${formatBilling(contract)}`,
    `**Lembrete de consumo:** ${formatConsumptionReminder(contract.consumption_reminder, contract.consumption_reminders)}`,
    `**Criado em:** ${dateTime(contract.created_at, v)}`,
    `**Atualizado em:** ${dateTime(contract.updated_at, v)}`,
    ...billingModalityLine(contract),
    ...contractExtrasLines(contract),
    '',
    formatLastRiderRich(contract.last_rider, contract.contract_type?.modality)
  ];

  if (observacoes) lines.push(`**Observações técnicas:** ${observacoes}`);

  lines.push('', footer(v));

  return lines.join('\n');
}

async function execute(args, { api, verbosity }) {
  const contract_id = requirePositiveIdField(args, 'contract_id');

  try {
    const response = await api.getContract(contract_id);

    if (response.error) {
      const errorCode = extractApiErrorCode(response);

      if (errorCode === 40401 || response.status === 404) {
        return contractApiErrorResponse(
          `Contrato #${contract_id} não encontrado`,
          response,
          contractNotFoundHint(contract_id)
        );
      }

      if (errorCode === 40304) return contractsLicenseErrorResponse();

      if (errorCode === 40301 || response.status === 403) {
        return contractsAccessDeniedResponse(`Acesso negado ao contrato #${contract_id}`, response, errorCode);
      }

      return apiFailureResponse(
        `**❌ Erro ao buscar contrato #${contract_id}**`,
        response,
        '*Verifique se o ID está correto e se você tem permissão para acessá-lo.*'
      );
    }

    if (!isObjectPayload(response.data)) {
      return unexpectedPayloadResponse(`contrato #${contract_id}`, 'do contrato', `o contrato #${contract_id}`);
    }

    const start = await resolveContractStart(api, response.data);
    return textResponse(formatContract(response.data, verbosity, start));
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar contrato #${contract_id}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar contrato', execute), format: formatContract };
