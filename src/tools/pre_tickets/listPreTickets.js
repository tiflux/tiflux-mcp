/**
 * Slice: list_pre_tickets — lista pré-tickets da organização.
 *
 * Endpoint: GET /pre-tickets
 * Suporta filtros opcionais: offset, limit, archived, client_id,
 * created_after, created_before, include_description, pre_tickets_box_id,
 * requestor_email e title.
 *
 * Colunas `Cliente` e `Caixa` saem como `Nome (#id)`: o client_id alimenta a
 * conversao em ticket (create_ticket com pre_ticket_id) e o ID da caixa o filtro
 * pre_tickets_box_id (a API nao lista caixas). Tabela limitada por
 * RESPONSE_ITEM_BUDGET, com linha de continuacao; descricao entra cortada.
 *
 * Permissão requerida: licença Tickets + "Gerenciar pré-tickets".
 * Paginação via header X-Total-Items → response.total.
 */

const { textResponse } = require('../_shared/response');
const { apiFailureResponse, withValidationResponse, toolErrorResponse } = require('../_shared/errors');
const { pagination, dateOnly, truncate, renderWithinBudget, cutCountLabel } = require('../_shared/format');
const { escapeCell, stripHtml, decodeHtmlEntities } = require('../_shared/markdown');
const { paginationSchemaProperties } = require('../_shared/schemaProps');
const { parseIntStrict } = require('../_shared/validators');

const schema = {
  name: 'list_pre_tickets',
  description: 'Listar pré-tickets da organização. Pré-tickets são solicitações de atendimento em estágio pré-triagem (ainda não convertidas em tickets). Filtros: cliente, caixa (pre_tickets_box_id), e-mail do solicitante, trecho do título, arquivamento, datas de criação e descrição (cortada). As colunas Cliente e Caixa mostram "Nome (#id)". Não há lista de caixas: o ID da caixa vem da coluna Caixa (liste sem filtro e reuse o ID). Para converter um pré-ticket em ticket: ache a linha dele aqui, pegue o client_id da coluna Cliente e chame create_ticket com pre_ticket_id + esse client_id + a mesa (client_id é obrigatório). Requer licença Tickets e permissão "Gerenciar pré-tickets".',
  inputSchema: {
    type: 'object',
    properties: {
      archived: {
        type: 'boolean',
        description: 'Se true, retorna apenas pré-tickets arquivados. Se false (padrão), retorna apenas os não arquivados.'
      },
      client_id: {
        type: 'number',
        description: 'Filtrar por ID do cliente. Exemplo: 724.'
      },
      created_after: {
        type: 'string',
        description: 'Retorna apenas pré-tickets criados a partir desta data (YYYY-MM-DD). Exemplo: "2026-07-01".'
      },
      created_before: {
        type: 'string',
        description: 'Retorna apenas pré-tickets criados até esta data (YYYY-MM-DD). Exemplo: "2026-07-31".'
      },
      include_description: {
        type: 'boolean',
        description: 'Se true, inclui a coluna Descrição (texto cortado em 300 caracteres). Por padrão é omitida para reduzir a resposta.'
      },
      pre_tickets_box_id: {
        type: 'number',
        description: 'Filtrar pela caixa de pré-tickets (ID da coluna Caixa; não há lista de caixas). Exemplo: 3.'
      },
      requestor_email: {
        type: 'string',
        description: 'Filtrar pelo e-mail do solicitante (igualdade exata, sem diferenciar maiúsculas). Exemplo: "joao@acme.com".'
      },
      title: {
        type: 'string',
        description: 'Filtrar por trecho do título (contém, sem diferenciar maiúsculas). Só o título: a API não filtra pela descrição (para buscar no texto, liste com include_description e leia a coluna Descrição). Exemplo: "impressora".'
      },
      ...paginationSchemaProperties()
    },
    required: []
  }
};

const DESCRIPTION_MAX = 300;

/**
 * Texto da descricao para a coluna: pre-ticket de e-mail traz o HTML inteiro, e o
 * stripHtml compartilhado preserva o conteudo de <style>/<script>/<head> — o corte
 * de 300 caracteres virava CSS. Remove esses blocos, entidades e espacos repetidos.
 */
const DESCRIPTION_SCAN_MAX = 50000;
const SKIPPED_BLOCKS = ['style', 'script', 'head'];
// Tags que quebram linha/bloco: viram espaco, senao o stripHtml cola as frases ("Tudo bem?Incluimos").
const BREAKING_TAGS = new Set(['br', 'p', 'div', 'li', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'table', 'ul', 'ol', 'hr']);

/** Nome da tag que comeca em `lt` (sem a barra de fechamento), em minusculas. */
function tagNameAt(lower, lt) {
  let i = lt + 1;
  if (lower[i] === '/') i += 1;
  const start = i;
  while (i < lower.length && /[a-z0-9]/.test(lower[i])) i += 1;
  return lower.slice(start, i);
}

/**
 * Remove blocos <style>/<script>/<head> e poe um espaco antes das tags de quebra,
 * numa passada linear (indexOf, sem regex com backtracking).
 */
function removeBlocks(text) {
  const lower = text.toLowerCase();
  let out = '';
  let pos = 0;
  while (pos < text.length) {
    const lt = lower.indexOf('<', pos);
    if (lt === -1) break;
    const tag = SKIPPED_BLOCKS.find(name => lower.startsWith(name, lt + 1) && !/[a-z0-9-]/.test(lower[lt + 1 + name.length] || ''));
    if (!tag) {
      out += text.slice(pos, lt) + (BREAKING_TAGS.has(tagNameAt(lower, lt)) ? ' <' : '<');
      pos = lt + 1;
      continue;
    }
    out += text.slice(pos, lt) + ' ';
    const close = lower.indexOf(`</${tag}`, lt);
    if (close === -1) return out; // bloco sem fechamento: descarta o resto
    const end = lower.indexOf('>', close);
    if (end === -1) return out;
    pos = end + 1;
  }
  return out + text.slice(pos);
}

function descriptionText(html) {
  if (!html) return '';
  const withoutBlocks = removeBlocks(String(html).slice(0, DESCRIPTION_SCAN_MAX));
  const plain = decodeHtmlEntities(stripHtml(withoutBlocks)).replace(/\s+/g, ' ').trim();
  return truncate(plain, DESCRIPTION_MAX);
}

/** `Nome (#id)` para relacoes {id, name}; `—` sem relacao. */
function nameWithId(rel) {
  if (!rel) return '—';
  const name = rel.name || '—';
  return rel.id == null ? name : `${name} (#${rel.id})`;
}

function formatPreTicketsList(preTickets, opts = {}) {
  if (!preTickets || preTickets.length === 0) {
    return 'Nenhum pré-ticket encontrado. Verifique os filtros aplicados ou confirme que possui a permissão "Gerenciar pré-tickets".';
  }

  const { total, offset, limit, verbosity } = opts;
  const withDescription = preTickets.some(pt => pt.description);
  const hasTotal = total !== undefined && total !== null && total !== preTickets.length;
  const countLabel = hasTotal ? `${preTickets.length} de ${total}` : `${preTickets.length}`;

  const tableHead = withDescription
    ? '| ID | Título | Cliente | Solicitante | Criado em | Caixa | Descrição |\n|---|---|---|---|---|---|---|\n'
    : '| ID | Título | Cliente | Solicitante | Criado em | Caixa |\n|---|---|---|---|---|---|\n';

  const parts = preTickets.map(pt => {
    const title = escapeCell(pt.title || '—');
    const client = escapeCell(nameWithId(pt.client));
    // `Nome (#id)` quando o pré-ticket está ligado a um solicitante cadastrado (encadeia get_requestor).
    const requestorName = pt.requestor_name || '—';
    const solicitante = escapeCell(pt.requestor_id ? `${requestorName} (#${pt.requestor_id})` : requestorName);
    const criadoEm = dateOnly(pt.created_at);
    const caixa = escapeCell(nameWithId(pt.pre_tickets_box));
    const descCell = withDescription ? ` ${escapeCell(descriptionText(pt.description) || '—')} |` : '';
    return `| ${pt.id} | ${title} | ${client} | ${solicitante} | ${criadoEm} | ${caixa} |${descCell}\n`;
  });

  return renderWithinBudget({
    head: `**Pré-Tickets (${countLabel})**\n\n${tableHead}`,
    truncatedHead: (shown) => `**Pré-Tickets (${cutCountLabel(shown, total, preTickets.length)})**\n\n${tableHead}`,
    parts,
    pagination: '\n' + pagination({ offset, limit, count: preTickets.length, total, unit: 'pré-tickets' }, verbosity),
    offset, limit, unit: 'pré-tickets', verbosity, total
  });
}

async function execute(args, { api, verbosity }) {
  const {
    archived,
    client_id,
    created_after,
    created_before,
    include_description,
    pre_tickets_box_id,
    requestor_email,
    title,
    limit,
    offset
  } = args;

  try {
    const filters = {};

    if (archived !== undefined) filters.archived = archived;
    if (client_id != null) filters.client_id = client_id;
    if (created_after != null) filters.created_after = created_after;
    if (created_before != null) filters.created_before = created_before;
    if (include_description !== undefined) filters.include_description = include_description;
    if (pre_tickets_box_id != null && pre_tickets_box_id !== '') {
      filters.pre_tickets_box_id = parseIntStrict(pre_tickets_box_id, 'pre_tickets_box_id', {
        hint: 'Use o ID da coluna Caixa de list_pre_tickets (ex: 3).'
      });
    }
    if (typeof requestor_email === 'string' && requestor_email.trim()) filters.requestor_email = requestor_email.trim();
    if (typeof title === 'string' && title.trim()) filters.title = title.trim();
    if (limit !== undefined) filters.limit = parseInt(limit) || 20;
    if (offset !== undefined) filters.offset = parseInt(offset) || 1;

    const response = await api.listPreTickets(filters);

    if (response.error) {
      return apiFailureResponse(
        `**Erro ao listar pré-tickets**`,
        response,
        '*Verifique suas permissoes. E necessario ter a permissao "Gerenciar pre-tickets" e licenca Tickets.*'
      );
    }

    const preTickets = response.data || [];
    return textResponse(formatPreTicketsList(preTickets, {
      total: response.total,
      offset: filters.offset,
      limit: filters.limit,
      verbosity
    }));
  } catch (error) {
    return toolErrorResponse(`Erro ao listar pré-tickets`, error);
  }
}

module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao listar pré-tickets', execute), format: formatPreTicketsList };
