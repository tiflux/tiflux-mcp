/**
 * Slice: list_recurrent_activities — atividades agendadas (tickets abertos
 * automaticamente numa periodicidade). So leitura: a API nao cria, edita nem executa.
 *
 * Endpoint: GET /recurrent-activities (via api.listRecurrentActivities), com X-Total-Items.
 * Filtros: active, desk_id, client_id, search (nome da atividade ou do cliente), offset, limit.
 * Ordem da API: da proxima execucao para a mais distante.
 *
 * `scheduled_datetime` vem em UTC e sai no horario de Brasilia. Clientes por
 * atividade cortados em 10 + "+K" para a pagina cheia caber no orcamento.
 */

const { textResponse } = require('../_shared/response');
const {
  apiFailureResponse, withValidationResponse, toolErrorResponse,
  isTicketsLicenseError, ticketsLicenseErrorResponse
} = require('../_shared/errors');
const { renderList, listVerbosity, dateTime } = require('../_shared/format');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { parseOptionalBoolean, parsePageArgs, parseIntStrict, ValidationError } = require('../_shared/validators');

/**
 * Rotulos da tela de atividades agendadas do TiFlux (`rails_backend`, `pt-BR_one_sky.yml`,
 * `*_periodicity`). Valores validos em `ServiceDesk::RecurrentActivity` (inclusion).
 * Valor desconhecido sai cru.
 */
const PERIODICITY_LABELS = Object.freeze({
  justOneTime: 'Apenas uma vez',
  day: 'Todo dia',
  workDay: 'Todo dia (sem fim de semana)',
  week: 'Toda semana',
  twoweeks: 'A cada duas semanas',
  month: 'Todo mês',
  bimonthly: 'A cada dois meses',
  quarterly: 'A cada três meses',
  fourmonths: 'A cada quatro meses',
  semester: 'A cada seis meses',
  year: 'Uma vez por ano'
});

const MAX_CLIENTS_SHOWN = 10;

const schema = {
  name: 'list_recurrent_activities',
  description: 'Listar atividades agendadas (tickets abertos automaticamente numa periodicidade). Para saber quando um ticket recorrente vai ser aberto ou quais rotinas um cliente tem, use esta; para tickets já abertos, use list_tickets. Mostra nome, periodicidade (ex.: Toda semana), próxima execução (horário de Brasília), se está ativa, mesa, clientes, prioridade, responsável e item de catálogo, da próxima execução para a mais distante (atividade inativa pode ter a próxima execução no passado e não abre ticket). Filtros: active, desk_id, client_id (de search_client) e search (nome da atividade ou do cliente). Só leitura: criar, editar ou executar atividade agendada não é possível pelo MCP. Requer licença Tickets e permissão de gerenciar mesas ou agendar tickets.',
  inputSchema: {
    type: 'object',
    properties: {
      active: {
        type: 'boolean',
        description: 'true = só atividades ativas; false = só inativas. Omita para todas.'
      },
      desk_id: {
        type: 'number',
        description: 'Filtrar pela mesa (ID de list_desks).'
      },
      client_id: {
        type: 'number',
        description: 'Filtrar pelo cliente (ID de search_client).'
      },
      search: {
        type: 'string',
        description: 'Busca parcial pelo nome da atividade OU do cliente.'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

function periodicityLabel(value) {
  if (!value) return '—';
  return PERIODICITY_LABELS[value] || String(value);
}

/** Data/hora em Brasilia sem segundos: "16/12/2026 09:00" (rich) ou ISO -03:00 (compact). */
function scheduledAt(value, verbosity) {
  const text = dateTime(value, verbosity);
  if (verbosity === 'compact') return text;
  return text.replace(', ', ' ').replace(/^(\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}):\d{2}$/, '$1');
}

function named(ref) {
  return ref?.name ? `${ref.name}` : null;
}

function clientsText(clients) {
  const list = Array.isArray(clients) ? clients : [];
  if (list.length === 0) return null;
  const shown = list.slice(0, MAX_CLIENTS_SHOWN).map(c => `${c.name ?? '—'} (#${c.id ?? '—'})`);
  const rest = list.length - shown.length;
  return shown.join(', ') + (rest > 0 ? ` +${rest}` : '');
}

function renderActivity(item, verbosity) {
  const id = item.id ?? '—';
  const name = item.name || '—';
  const period = periodicityLabel(item.periodicity);
  const next = scheduledAt(item.scheduled_datetime, verbosity);
  const status = item.active ? 'ativa' : 'inativa';
  const desk = item.desk ? `${item.desk.name ?? '—'} (#${item.desk.id ?? '—'})` : null;

  if (verbosity === 'compact') {
    const clientCount = Array.isArray(item.clients) ? item.clients.length : 0;
    const parts = [`#${id} ${name}`, period, `próxima ${next}`, status];
    if (desk) parts.push(`mesa ${desk}`);
    parts.push(`${clientCount} cliente(s)`);
    return `${parts.join(' · ')}\n`;
  }

  const parts = [`**#${id} ${name}**`, period, `próxima ${next}`, status];
  if (desk) parts.push(`mesa ${desk}`);
  const clients = clientsText(item.clients);
  if (clients) parts.push(`clientes ${clients}`);
  const priority = named(item.priority);
  if (priority) parts.push(`prioridade ${priority}`);
  const responsible = named(item.responsible);
  if (responsible) parts.push(`responsável ${responsible}`);
  if (item.services_catalogs_item?.name) {
    parts.push(`item ${item.services_catalogs_item.name} (#${item.services_catalogs_item.id ?? '—'})`);
  }
  return `- ${parts.join(' · ')}\n`;
}

function format(items, { total, offset, limit, verbosity, notice = '' } = {}) {
  const text = renderList({
    items,
    title: 'Atividades agendadas',
    emptyMessage: '**Nenhuma atividade agendada encontrada.** Confira os filtros (active, desk_id, client_id, search). Execuções únicas com data passada não aparecem.',
    renderItem: (item) => renderActivity(item, verbosity),
    total, offset, limit, unit: 'atividades', verbosity
  });
  return items?.length ? text + notice : text;
}

function optionalId(value, field) {
  if (value === undefined || value === null || value === '') return undefined;
  const hint = `Informe ${field} como número inteiro positivo${field === 'client_id' ? ' (use search_client)' : ' (use list_desks)'}.`;
  const id = parseIntStrict(value, field, { hint });
  if (id <= 0) throw new ValidationError(`${field} deve ser um número inteiro positivo`, { hint });
  return id;
}

async function execute(args, ctx) {
  const active = parseOptionalBoolean(args.active, 'active');
  const deskId = optionalId(args.desk_id, 'desk_id');
  const clientId = optionalId(args.client_id, 'client_id');
  const page = parsePageArgs(args);
  const search = typeof args.search === 'string' && args.search.trim() ? args.search.trim() : undefined;

  try {
    const filters = { ...page };
    if (active !== undefined) filters.active = active;
    if (deskId !== undefined) filters.desk_id = deskId;
    if (clientId !== undefined) filters.client_id = clientId;
    if (search) filters.search = search;

    const response = await ctx.api.listRecurrentActivities(filters);
    if (response.error) {
      if (isTicketsLicenseError(response)) {
        return ticketsLicenseErrorResponse(undefined, 'a consulta de atividades agendadas');
      }
      const tail = Number(response.status) === 403
        ? '*Ver atividades agendadas exige a permissão de gerenciar mesas ou de agendar tickets. Peça ao administrador.*'
        : '*Confira os filtros enviados (active true/false, IDs numéricos, limit até 200).*';
      return apiFailureResponse('**❌ Erro ao listar atividades agendadas**', response, tail);
    }

    const items = Array.isArray(response.data) ? response.data : [];
    const { verbosity, notice } = listVerbosity(ctx, items.length);
    return textResponse(format(items, { total: response.total, offset: page.offset, limit: page.limit, verbosity, notice }));
  } catch (error) {
    return toolErrorResponse('Erro ao listar atividades agendadas', error);
  }
}

module.exports = {
  name: schema.name,
  schema,
  execute: withValidationResponse('Erro ao listar atividades agendadas', execute),
  format,
  PERIODICITY_LABELS
};
