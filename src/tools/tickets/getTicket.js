/**
 * Slice: get_ticket — busca detalhes completos de um ticket pelo número.
 *
 * Endpoint: GET /tickets/{ticket_number} (via api.fetchTicket).
 * Retorna: hierarquia (ticket pai / tickets filhos), solicitante, resumo de
 * checklists (com aviso de bloqueio de fechamento), status, prioridade, mesa,
 * estágio, catálogo, responsável, cliente, criado por, SLA, URLs, campos
 * personalizados e demais campos descartados anteriormente pelo formatter.
 */

const { textResponse } = require('../_shared/response');
const { errorResponse, toolErrorResponse, apiFailureResponse, withValidationResponse, isTicketsLicenseError, ticketsLicenseErrorResponse } = require('../_shared/errors');
const { TICKET_NOT_FOUND_HINT } = require('../_shared/ticketSubresourceErrors');
const { requireTicketNumber } = require('../_shared/validators');
const { footer, truncate, dateTime } = require('../_shared/format');
const { formatEntityField } = require('../_shared/entityFields');
const { htmlToMarkdown } = require('../_shared/htmlToMarkdown');
const { LAST_ANSWER_TYPE_LABELS } = require('../_shared/ticketLabels');
const { signedUrlExpiry } = require('../_shared/signedUrl');
const { originLabel } = require('../_shared/chatFields');
const { oneLine } = require('../_shared/markdown');
const { appointmentTypeWithCloseRule } = require('../_shared/deskLabels');

// Teto da descricao no rich (H17): descricoes longas estouravam a resposta sem aviso.
const RICH_DESCRIPTION_MAX = 8000;

// Rotulos de enums crus da API (H17). Valor fora do mapa sai como veio.
// LAST_ANSWER_TYPE_LABELS vive em _shared/ticketLabels (tambem usado pelo list_tickets);
// o tipo de apontamento da mesa (com a regra de fechamento) em _shared/deskLabels.
function labelOf(map, value) {
  return Object.prototype.hasOwnProperty.call(map, value) ? map[value] : value;
}

/** Valor legivel de um campo legado de catalogo (checkbox/radio pela opcao marcada). */
function legacyCustomFieldValue(field) {
  const options = Array.isArray(field.options) ? field.options : [];
  if (field.type === 'checkbox') {
    return options.filter(o => o?.value).map(o => o.description ?? o.name ?? o.id).join(', ');
  }
  if (field.type === 'radio') {
    const chosen = options.find(o => o?.id === field.value);
    if (chosen) return chosen.description ?? chosen.name ?? String(chosen.id);
  }
  if (field.value === null || field.value === undefined) return '';
  return typeof field.value === 'object' ? JSON.stringify(field.value) : String(field.value);
}

/**
 * Bloco "Campos do catalogo (formato antigo)" (H16): `custom_fields` e a coluna legada
 * com os campos do catalogo antes do formato de entities. So leitura; `[]`/`null` → sem bloco.
 */
function legacyCatalogFieldsBlock(customFields) {
  if (!Array.isArray(customFields) || customFields.length === 0) return '';
  const lines = customFields
    .filter(f => f && typeof f === 'object')
    .map(f => `  • ${f.title || 'Sem título'}: ${legacyCustomFieldValue(f) || '—'}`);
  if (lines.length === 0) return '';
  return `\n**Campos do catálogo (formato antigo):**\n${lines.join('\n')}\n`;
}

// URL http(s) no Markdown (imagem, link ou solta no texto). Sem espaco, parenteses,
// colchetes nem <>; o `)` opcional fecha o ![](url)/[](url) para o sufixo sair depois dele.
const URL_IN_MARKDOWN = /https?:\/\/[^\s()<>[\]]+\)?/g;

const EXPIRED_LINKS_NOTICE = '*⚠️ Imagens e anexos do chat de origem não podem mais ser baixados por este link. Abra o ticket no TiFlux para ver os arquivos.*';

const BR_WALL = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Sao_Paulo', hourCycle: 'h23',
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
});

/** `DD/MM/AAAA HH:MM` em horario de Brasilia. */
function brDateTime(d) {
  const p = Object.fromEntries(BR_WALL.formatToParts(d).map(x => [x.type, x.value]));
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/**
 * Marca links com assinatura ja vencida (X-Amz-Date + X-Amz-Expires) com
 * ` *(link vencido em DD/MM/AAAA HH:MM)*`. O MCP nao consegue reassinar (ex.: anexo
 * de chat gravado ja assinado na descricao); link valido ou nao assinado nao muda.
 * URL seguida de `]` (sem o `)` de fechamento) e o texto de um [url](url): so a do href
 * recebe o sufixo. Ja `IMG)]` e uma imagem dentro de link ([![](IMG)](HREF)) e e avaliada.
 */
function markExpiredLinks(md, now = Date.now()) {
  let expired = 0;
  const text = md.replace(URL_IN_MARKDOWN, (match, offset, whole) => {
    if (whole[offset + match.length] === ']' && !match.endsWith(')')) return match;
    const url = match.endsWith(')') ? match.slice(0, -1) : match;
    const expiry = signedUrlExpiry(url);
    if (!expiry || expiry.getTime() > now) return match;
    expired++;
    return `${match} *(link vencido em ${brDateTime(expiry)})*`;
  });
  return { text, expired };
}

/**
 * Descricao do rich em Markdown (H17), cortada em RICH_DESCRIPTION_MAX com aviso + URL interna.
 * Links vencidos sao marcados antes do corte; o aviso de link vencido vai depois dele.
 */
function richDescription(ticket, now = Date.now()) {
  if (!ticket.description) return 'Sem descrição';
  const raw = htmlToMarkdown(String(ticket.description)).trim();
  if (!raw) return 'Sem descrição';
  const { text: md, expired } = markExpiredLinks(raw, now);
  const notice = expired > 0 ? `\n\n${EXPIRED_LINKS_NOTICE}` : '';
  if (md.length <= RICH_DESCRIPTION_MAX) return `${md}${notice}`;
  const where = ticket.url_internal_path ? `abra a URL interna (${ticket.url_internal_path})` : 'abra o ticket no TiFlux';
  return `${md.slice(0, RICH_DESCRIPTION_MAX)}…\n\n*⚠️ Descrição cortada em ${RICH_DESCRIPTION_MAX.toLocaleString('pt-BR')} de ${md.length.toLocaleString('pt-BR')} caracteres; para o texto completo, ${where}.*${notice}`;
}

const schema = {
  name: 'get_ticket',
  description: 'Buscar um ticket específico no TiFlux pelo número. Retorna informações completas incluindo: hierarquia (ticket pai e tickets filhos/desdobramentos), solicitante e criador (Solicitante é para quem o ticket foi aberto. "Criado por" é o usuário que o registrou, com o nome (usuário removido ou sem nome sai "ID n": não procure o nome em outra tool), e o canal vem em "via", ex.: "Criado por: Ana (via Whatsapp)"; para "quem abriu o ticket?" responda com Criado por; "sem usuário" = ticket criado automaticamente pelo canal (e-mail, Agente de IA, atividade recorrente): responda com o canal, ex.: "Criado por: sem usuário (via AI Agent)"), "Chats vinculados" (ID de cada chat ligado ao ticket, com canal, data/hora e "arquivado"; siga com get_chat para ler a conversa; sem essa linha, o usuário da chave não tem permissão de chats: não conclua que o ticket não tem chat; "nenhum" = sem chat vinculado), resumo de checklists (com aviso se bloqueiam o fechamento), status (ID e nome), prioridade (ID e nome), mesa (ID e nome), estágio (ID, nome e emoji indicator), catálogo de serviços (item ID/nome, área e catálogo), responsável (ID, nome e email), cliente (ID, nome e status), seguidores, horas trabalhadas, SLA (status detalhado, incluindo "Fechado em" com data/hora de fechamento em horário de Brasília e "SLA de solução: cumprido/não cumprido" quando o ticket está fechado (cumprido = dentro do prazo); em ticket aberto, "SLA de atendimento"/"SLA de resolução" mostram o estado atual — no prazo ou estourado), equipamento vinculado, feedback/avaliação, URLs (interna e externa) campos personalizados opcionais e, em tickets antigos, os \"Campos do catálogo (formato antigo)\". A descrição sai em Markdown (sem HTML), cortada em 8.000 caracteres com aviso e a URL interna; link de imagem ou anexo com validade vencida (ex.: arquivos do chat de origem) sai marcado "(link vencido em DD/MM/AAAA HH:MM)", com aviso no fim da descrição: não tente outro link, oriente abrir o ticket no TiFlux; \"Última resposta\" sai como atendente/cliente. Datas e horas (criação, atualização, expirações de SLA e fechamento) em horário de Brasília (no compact, ISO com offset -03:00). No compact, os prazos saem rotulados: "Resolução vence" e "Atendimento vence" (com no prazo/estourado), "Prazo do estágio" e "SLA pausado". "Protocolo" não existe na API: o número que o cliente chama de protocolo costuma ser o número do ticket (use aqui) ou o ID de um chat (tente get_chat); se não achar, busque com list_tickets search.',
  inputSchema: {
    type: 'object',
    properties: {
      ticket_number: { type: 'string', description: 'Número do ticket a ser buscado (ex: "123", "456")' },
      show_entities: { type: 'boolean', description: 'Incluir TODOS os campos personalizados vinculados ao ticket na resposta (padrão: false)' },
      include_filled_entity: { type: 'boolean', description: 'Incluir apenas campos personalizados que possuem valores preenchidos (padrão: false)' }
    },
    required: ['ticket_number']
  }
};

// Fechado (compact): só aparece quando o ticket tem data de fechamento (solved_in_time,
// gravada tambem ao cancelar; some ao reabrir). Sub-campo ausente (SLA de solução /
// resolução) e simplesmente omitido — nao quebra a linha. Extraido de formatTicket
// para nao inflar a complexidade cognitiva da funcao (Sonar S3776, PR #96).
// Veredito FINAL de ticket fechado nos termos do produto (relatorio "Cumprimento SLA"):
// cumprido/não cumprido. Os rotulos de ticket ABERTO (no prazo/estourado) nao mudam aqui:
// o Assistente IA os le por texto (troca combinada com ele, pedido P5 da spec
// 2026-12-14-cumprimento-sla-por-responsavel-e-solicitantes).
const closedVerdict = (ok) => (ok ? 'cumprido' : 'não cumprido');

function closedCompactLine(ticket) {
  const solvedInTime = ticket.sla_info?.solved_in_time;
  if (solvedInTime === null || solvedInTime === undefined) return '';
  let line = `Fechado: ${dateTime(solvedInTime, 'compact')}`;
  const attendSlaSolution = ticket.sla_info?.attend_sla_solution;
  if (attendSlaSolution !== null && attendSlaSolution !== undefined) {
    line += ` · SLA de solução: ${closedVerdict(attendSlaSolution)}`;
  }
  if (ticket.closed_ticket_total_spent_solving) {
    line += ` · resolução: ${ticket.closed_ticket_total_spent_solving}`;
  }
  return `\n${line}`;
}

const isSet = (v) => v !== null && v !== undefined;
const slaVerdict = (ok) => (ok ? 'no prazo' : 'estourado');

// attend_sla e attend_sla_solution sao "vivos" na API: sem primeiro atendimento /
// sem fechamento, comparam NOW() com a expiracao — true = ainda no prazo, vira false
// quando estoura, mesmo sem movimento no ticket. So viram resultado final depois do
// evento. Por isso o veredito "SLA de solução: cumprido/não cumprido" so vale com solved_in_time; em aberto
// o valor e o estado atual do SLA. null (mesa sem SLA ou cancelado) = linha omitida.
function attendSlaLine(sla) {
  return isSet(sla.attend_sla) ? `  • SLA de atendimento: ${slaVerdict(sla.attend_sla)}\n` : '';
}

// solved_in_time e a data/hora de FECHAMENTO (gravada tambem ao cancelar; some ao
// reabrir) — nao um booleano. Bug anterior: a string ISO (sempre truthy) era lida
// como o booleano de SLA.
function solutionSlaLines(sla) {
  if (isSet(sla.solved_in_time)) {
    let out = `  • Fechado em: ${dateTime(sla.solved_in_time, 'rich')}\n`;
    if (isSet(sla.attend_sla_solution)) {
      out += `  • SLA de solução: ${closedVerdict(sla.attend_sla_solution)}\n`;
    }
    return out;
  }
  return isSet(sla.attend_sla_solution) ? `  • SLA de resolução: ${slaVerdict(sla.attend_sla_solution)}\n` : '';
}

// compact: os 3 prazos rotulados (rotulos estaveis para consumidores que parseiam o texto — contrato em
// .docs/contrato-saida-consumidores.md). Cada linha so com o dado presente; o veredito
// (no prazo/estourado) reaproveita attend_sla/attend_sla_solution, que sao "vivos" em
// ticket aberto. Substitui o antigo "SLA expira: <stage_expiration cru>", que fazia o
// prazo do ESTAGIO parecer o da resolucao.
function slaCompactLines(sla) {
  if (!sla) return '';
  const withVerdict = (ok) => (isSet(ok) ? ` (${slaVerdict(ok)})` : '');
  let out = '';
  if (sla.solve_expiration) {
    out += `\nResolução vence: ${dateTime(sla.solve_expiration, 'compact')}${withVerdict(sla.attend_sla_solution)}`;
  }
  if (sla.attend_expiration) {
    out += `\nAtendimento vence: ${dateTime(sla.attend_expiration, 'compact')}${withVerdict(sla.attend_sla)}`;
  }
  if (sla.stage_expiration) out += `\nPrazo do estágio: ${dateTime(sla.stage_expiration, 'compact')}`;
  // So com stopped true: desactivate_sla_reason pode sobrar de uma pausa ja encerrada.
  if (sla.stopped === true) {
    const reason = sla.desactivate_sla_reason ? ` — ${sla.desactivate_sla_reason}` : '';
    out += `\nSLA pausado: sim${reason}`;
  }
  return out;
}

// "Criado por": o nome vem de `created_by.name` (API com #104824). Sem a chave `created_by`
// (API antiga), o execute resolve via GET /users/{id} e passa em createdByName (D1).
// `name: null` (usuario apagado/sem nome) → "ID n". `created_by_id: null` (ticket criado
// sem usuario: e-mail, Agente de IA, atividade recorrente) → "sem usuário (via <canal>)".
// Fica local (2 slices usam texto parecido: get_ticket e list_tickets; regra dos 3 para _shared/).
// oneLine em nome/canal: um "\n" vindo da API forjaria outro campo "**Rotulo:**" na linha seguinte.
function createdByText(ticket, createdByName, { withId }) {
  const via = ticket.created_by_way_of ? oneLine(ticket.created_by_way_of) : '';
  if (ticket.created_by_id === null) {
    return via ? `sem usuário (via ${via})` : 'sem usuário';
  }
  const apiName = typeof ticket.created_by?.name === 'string' ? oneLine(ticket.created_by.name) : '';
  const name = apiName || (createdByName ? oneLine(createdByName) : createdByName);
  let text;
  if (name) text = withId ? `${name} (ID ${ticket.created_by_id})` : name;
  else text = `ID ${ticket.created_by_id}`;
  // created_by_way_of vem do RESPONSE como string ja legivel ("Tiflux Web", "Whatsapp")
  return via ? `${text} (via ${via})` : text;
}

// Linha "Criado por" aparece com criador (id) ou com criador explicitamente nulo (sem usuario);
// campo ausente (resposta antiga/parcial) → linha omitida.
function hasCreatorInfo(ticket) {
  return Boolean(ticket.created_by_id) || ticket.created_by_id === null;
}

// Teto de chats na linha "Chats vinculados" (o resto vira " · +N chats").
const MAX_LINKED_CHATS = 20;

function chatEntry(chat, compact) {
  const when = compact ? dateTime(chat.created_at, 'compact') : brDateTimeOrNA(chat.created_at);
  const parts = [originLabel(chat.origin), when];
  if (chat.archived) parts.push('arquivado');
  return `${compact ? '' : '#'}${chat.id} (${parts.join(', ')})`;
}

function brDateTimeOrNA(value) {
  if (!value) return 'N/A';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : brDateTime(d);
}

/**
 * Chats ligados ao ticket (#104824). A API so manda a chave `chats` quando o usuario da
 * chave tem permissao de chats: chave ausente → sem linha (nao e "sem chat"); `[]` → "nenhum".
 * Ordem da API (criacao), ate MAX_LINKED_CHATS. Linha nao comeca com "•" (fora da ficha de SLA).
 */
function linkedChatsText(chats, compact) {
  if (!Array.isArray(chats)) return null;
  const valid = chats.filter(c => c?.id !== undefined && c?.id !== null);
  if (valid.length === 0) return 'nenhum';
  const shown = valid.slice(0, MAX_LINKED_CHATS).map(c => chatEntry(c, compact));
  if (valid.length > MAX_LINKED_CHATS) shown.push(`+${valid.length - MAX_LINKED_CHATS} chats`);
  return shown.join(' · ');
}

function formatTicket(ticketNumber, ticket, v, { createdByName } = {}) {
  const verbosity = v || 'rich';

  // compact: saida tersa sem flags de baixo valor, sem emojis, descricao truncada
  if (verbosity === 'compact') {
    const status = ticket.status?.name || 'N/A';
    const priority = ticket.priority?.name || 'N/D';
    const desk = ticket.desk?.display_name || ticket.desk?.name || 'N/A';
    const stage = ticket.stage?.name || 'N/A';
    const responsible = ticket.responsible?.name || 'N/A';
    const client = ticket.client?.name || 'N/A';
    const desc = truncate(ticket.description || '', 800);

    // Hierarquia (compact: linha única com números, sem títulos)
    let hierarchyCompact = '';
    const hasParent = ticket.ticket_reference?.ticket_number;
    const children = (ticket.ticket_children || []).filter(c => c?.ticket_number);
    if (hasParent || children.length > 0) {
      const parts = [];
      if (hasParent) {
        parts.push(`${ticket.is_grouped ? 'Agrupado em' : 'Pai'}: #${ticket.ticket_reference.ticket_number}`);
      }
      if (children.length > 0) {
        const childNumbers = children.map(c => '#' + c.ticket_number).join(', ');
        parts.push(`Filhos: ${childNumbers}`);
      }
      hierarchyCompact = `\n${parts.join(' | ')}`;
    }

    // Solicitante (compact: nome e email)
    let requestorCompact = '';
    if (ticket.requestor?.name) {
      const reqParts = [ticket.requestor.name];
      if (ticket.requestor.email) reqParts.push(ticket.requestor.email);
      requestorCompact = `\nSolicitante: ${reqParts.join(' ')}`;
    }
    const createdByCompact = hasCreatorInfo(ticket)
      ? `\nCriado por: ${createdByText(ticket, createdByName, { withId: false })}`
      : '';
    const chatsText = linkedChatsText(ticket.chats, true);
    const chatsCompact = chatsText === null ? '' : `\nChats: ${chatsText}`;

    // Checklists (compact: só quando bloqueia fechamento ou há obrigatórios pendentes)
    let checklistCompact = '';
    const cs = ticket.checklists_summary;
    if (cs && (cs.blocks_close || cs.required_pending > 0)) {
      checklistCompact = `\n⚠️ Checklist: ${cs.required_pending} obrigatório(s) pendente(s)`;
      if (cs.missing_required_checklists && cs.missing_required_checklists.length > 0) {
        checklistCompact += ` — ${cs.missing_required_checklists.join(', ')}`;
      }
      if (cs.blocks_close) {
        checklistCompact += ' (BLOQUEIA FECHAMENTO)';
      }
    }

    // Campos personalizados (compact: apenas nome e valor)
    let entitiesText = '';
    if (ticket.entities && ticket.entities.length > 0) {
      entitiesText = '\n\nCampos personalizados:\n';
      ticket.entities.forEach(entity => {
        if (entity.entity_fields && entity.entity_fields.length > 0) {
          entity.entity_fields.forEach(field => {
            const val = field.value !== null && field.value !== undefined ? field.value : '(vazio)';
            entitiesText += `  ${field.name}: ${val} (id:${field.entity_field_id})\n`;
          });
        }
      });
    }

    const slaCompact = slaCompactLines(ticket.sla_info);

    const closedCompact = closedCompactLine(ticket);

    return `Ticket #${ticketNumber}: ${ticket.title || 'N/A'}\n` +
           `Status: ${status} | Prioridade: ${priority} | Mesa: ${desk} (id:${ticket.desk?.id || 'N/A'})\n` +
           `Estagio: ${stage} (id:${ticket.stage?.id || 'N/A'}) | Responsavel: ${responsible}\n` +
           `Cliente: ${client} | Criado: ${dateTime(ticket.created_at, 'compact')}` +
           `${closedCompact}` +
           `${hierarchyCompact}` +
           `${requestorCompact}` +
           `${createdByCompact}` +
           `${chatsCompact}` +
           `${checklistCompact}` +
           `${slaCompact}` +
           (desc ? `\nDescricao: ${desc}` : '') +
           `${entitiesText}`;
  }

  // rich: saida completa
  // Campos personalizados
  let entitiesText = '';
  if (ticket.entities || ticket.entity_fields) {
    const entities = ticket.entities || [];
    const entityFields = ticket.entity_fields || [];

    if (entities.length > 0) {
      // Decisao de design (2026-07-07): quando entities[] esta presente e nao-vazio, ele
      // ja agrupa os campos em menus (entity.entity_fields[]). Nesse caso, entity_fields[]
      // root e ignorado para evitar duplicacao — a API os trata como mutuamente exclusivos
      // (entities populado = entity_fields root vazio, e vice-versa). Validado empiricamente
      // contra GET /tickets/{n}: a API nunca retorna ambos preenchidos simultaneamente.
      entitiesText = '\n\n**Campos Personalizados (entities):**\n';
      entities.forEach(entity => {
        entitiesText += `\n**${entity.name || 'Menu'}** (ID: ${entity.id})\n`;
        if (entity.entity_fields && entity.entity_fields.length > 0) {
          entity.entity_fields.forEach(field => {
            entitiesText += formatEntityField(field);
          });
        }
      });
      // Falha ruidosa > silenciosa: o descarte de entity_fields[] root acima assume um
      // invariante empirico da API (mutuamente exclusivos). Se esse invariante quebrar
      // (nova versao da API, ticket de borda), avisamos em vez de sumir com os dados.
      if (entityFields.length > 0) {
        entitiesText += `\n⚠️ _A API retornou ${entityFields.length} campo(s) em \`entity_fields\` root simultaneamente a \`entities\` — exibidos abaixo por precaucao:_\n`;
        entityFields.forEach(field => {
          entitiesText += formatEntityField(field);
        });
      }
    } else if (entityFields.length > 0) {
      // entity_fields[] root: formato alternativo retornado pela API quando entities[] esta vazio.
      // Campos incluem options[] tipadas e flag required (exibida como sufixo no nome do campo).
      entitiesText = '\n\n**Campos Personalizados (entity_fields):**\n';
      entityFields.forEach(field => {
        entitiesText += formatEntityField(field);
      });
    }
  }

  // --- Bloco A: Hierarquia (pai/filho) ---
  let hierarchyInfo = '';
  const hasParent = ticket.ticket_reference?.ticket_number;
  const children = (ticket.ticket_children || []).filter(c => c?.ticket_number);
  if (hasParent || children.length > 0) {
    hierarchyInfo = `\n**Hierarquia:**\n`;
    if (hasParent) {
      const ref = ticket.ticket_reference;
      const refLabel = ticket.is_grouped ? 'Agrupado no ticket' : 'Ticket pai:';
      hierarchyInfo += `  • ${refLabel} #${ref.ticket_number} — ${ref.title || '(sem título)'}\n`;
    }
    if (children.length > 0) {
      hierarchyInfo += `  • Tickets filhos (${children.length}) (pode incluir tickets agrupados neste — a API não diferencia; veja get_ticket de cada um):\n`;
      children.forEach(child => {
        hierarchyInfo += `    - #${child.ticket_number} — ${child.title || '(sem título)'}\n`;
      });
    }
  }

  // Informacoes expandidas por bloco
  let statusInfo = '';
  if (ticket.status) {
    statusInfo = `**Status:** ${ticket.status.name || 'N/A'} (ID: ${ticket.status.id || 'N/A'})\n`;
    statusInfo += `  • Aberto: ${ticket.status.default_open ? 'Sim' : 'Não'}\n`;
    statusInfo += `  • Fechado: ${ticket.is_closed ? 'Sim' : 'Não'}\n`;
    if (ticket.status.default_close) {
      statusInfo += `  • Status padrão de fechamento: Sim\n`;
    }
    if (ticket.status.default_canceled) {
      statusInfo += `  • Status padrão de cancelamento: Sim\n`;
    }
  }

  let priorityInfo = '';
  if (ticket.priority) {
    priorityInfo = `**Prioridade:** ${ticket.priority.name || 'N/A'} (ID: ${ticket.priority.id || 'N/A'})\n`;
    if (ticket.priority.start_time || ticket.priority.end_time) {
      priorityInfo += `  • Janela SLA: ${ticket.priority.start_time || '?'} → ${ticket.priority.end_time || '?'}\n`;
    }
    if (ticket.priority.order !== undefined && ticket.priority.order !== null) {
      priorityInfo += `  • Ordem: ${ticket.priority.order}\n`;
    }
  } else {
    priorityInfo = `**Prioridade:** Não definida\n`;
  }

  let deskInfo = '';
  if (ticket.desk) {
    deskInfo = `**Mesa:** ${ticket.desk.display_name || ticket.desk.name || 'N/A'} (ID: ${ticket.desk.id || 'N/A'})\n`;
    deskInfo += `  • Nome interno: ${ticket.desk.name || 'N/A'}\n`;
    deskInfo += `  • Ativa: ${ticket.desk.active ? 'Sim' : 'Não'}\n`;
    if (ticket.desk.appointment_type) {
      deskInfo += `  • Tipo de apontamento: ${appointmentTypeWithCloseRule(ticket.desk.appointment_type)}\n`;
    }
  }

  let stageInfo = '';
  if (ticket.stage) {
    let stageEmoji = '📊';
    if (ticket.stage.first_stage) stageEmoji = '🟢';
    else if (ticket.stage.last_stage) stageEmoji = '🏁';
    else if (ticket.stage.name && ticket.stage.name.toLowerCase().includes('review')) stageEmoji = '🟡';

    stageInfo = `**Estágio:** ${ticket.stage.name || 'N/A'} ${stageEmoji} (ID: ${ticket.stage.id || 'N/A'})\n`;
    stageInfo += `  • Primeiro estágio: ${ticket.stage.first_stage ? 'Sim' : 'Não'}\n`;
    stageInfo += `  • Último estágio: ${ticket.stage.last_stage ? 'Sim' : 'Não'}\n`;
    if (ticket.stage.max_time) {
      stageInfo += `  • Tempo máximo: ${ticket.stage.max_time}\n`;
    }
  }

  let catalogInfo = '';
  if (ticket.services_catalog) {
    catalogInfo = `\n**Catálogo de Serviços:**\n`;
    catalogInfo += `  • Item: ${ticket.services_catalog.item_name || 'N/A'} (ID: ${ticket.services_catalog.id || 'N/A'})\n`;
    catalogInfo += `  • Área: ${ticket.services_catalog.area_name || 'N/A'}`;
    if (ticket.services_catalog.area_id) {
      catalogInfo += ` (ID: ${ticket.services_catalog.area_id})`;
    }
    catalogInfo += `\n`;
    catalogInfo += `  • Catálogo: ${ticket.services_catalog.catalog_name || 'N/A'}`;
    if (ticket.services_catalog.catalog_id) {
      catalogInfo += ` (ID: ${ticket.services_catalog.catalog_id})`;
    }
    catalogInfo += `\n`;
  }

  let responsibleInfo = '';
  if (ticket.responsible) {
    responsibleInfo = `**Responsável:** ${ticket.responsible.name || 'N/A'} (ID: ${ticket.responsible.id || 'N/A'})\n`;
    responsibleInfo += `  • Email: ${ticket.responsible.email || 'N/A'}\n`;
    responsibleInfo += `  • Tipo: ${ticket.responsible._type || 'N/A'}\n`;
    responsibleInfo += `  • Ativo: ${ticket.responsible.active ? 'Sim' : 'Não'}\n`;
    if (ticket.responsible.technical_group_id) {
      responsibleInfo += `  • Grupo técnico ID: ${ticket.responsible.technical_group_id}\n`;
    }
    // responsible.gauth_enabled e responsible.last_login_at: NAO expor (decisao consciente —
    // detalhe de autenticacao e dado de sessao sem relacao com o conteudo do ticket)
  } else {
    responsibleInfo = `**Responsável:** Não atribuído\n`;
  }

  // --- Bloco B: Solicitante ---
  let requestorInfo = '';
  if (ticket.requestor?.name) {
    requestorInfo = `**Solicitante:** ${ticket.requestor.name}\n`;
    if (ticket.requestor.email) {
      requestorInfo += `  • Email: ${ticket.requestor.email}\n`;
    }
    if (ticket.requestor.telephone) {
      requestorInfo += `  • Telefone: ${ticket.requestor.telephone}\n`;
    }
    if (ticket.requestor.ramal) {
      requestorInfo += `  • Ramal: ${ticket.requestor.ramal}\n`;
    }
  }

  let clientInfo = '';
  if (ticket.client) {
    clientInfo = `**Cliente:** ${ticket.client.name || 'N/A'} (ID: ${ticket.client.id || 'N/A'})\n`;
    if (ticket.client.social) {
      clientInfo += `  • Razão social: ${ticket.client.social}\n`;
    }
    if (ticket.client.social_revenue) {
      // A API documenta social_revenue do cliente como filtro "CPF ou CNPJ"
      // (ver list_clients/search_client no README). Rótulo "CPF/CNPJ" — não "CNPJ"
      // isolado, que assumiria pessoa jurídica sem base (pode ser CPF de PF).
      clientInfo += `  • CPF/CNPJ: ${ticket.client.social_revenue}\n`;
    }
    clientInfo += `  • Ativo: ${ticket.client.status ? 'Sim' : 'Não'}\n`;
  }

  // Nome de created_by.name (API com #104824); sem a chave, de GET /users/{id} (execute, D1).
  // created_by_way_of vem do RESPONSE como string ja legivel — nao como o numero
  // 0..12 que o filtro de INPUT do list_tickets usa. Confirmado em payload real de
  // producao (2026-08-28, GET /tickets/{n}): "Tiflux Web" (#99693), "Tiflux API"
  // (#99689), "Whatsapp" (#99685), "Email" (#99662) — batendo com o swagger.
  const createdByInfo = hasCreatorInfo(ticket)
    ? `**Criado por:** ${createdByText(ticket, createdByName, { withId: true })}\n`
    : '';

  let updatedByInfo = '';
  if (ticket.updated_by_id) {
    updatedByInfo = `**Atualizado por:** `;
    // updated_by{} retorna null na amostra Fase 0 — usar updated_by_id. Fallback barato
    // para o nome caso algum tenant/tipo de ticket fora da amostra o devolva.
    updatedByInfo += ticket.updated_by?.name ? `${ticket.updated_by.name} (ID ${ticket.updated_by_id})` : `ID ${ticket.updated_by_id}`;
    updatedByInfo += `\n`;
  }

  let slaInfo = '';
  if (ticket.sla_info) {
    slaInfo = `\n**SLA:**\n`;
    slaInfo += `  • Parado: ${ticket.sla_info.stopped ? 'Sim' : 'Não'}\n`;
    if (ticket.sla_info.stage_expiration) {
      slaInfo += `  • Expiração do estágio: ${dateTime(ticket.sla_info.stage_expiration, 'rich')}\n`;
    }
    slaInfo += attendSlaLine(ticket.sla_info);
    if (ticket.sla_info.attend_expiration) {
      slaInfo += `  • Expiração atendimento: ${dateTime(ticket.sla_info.attend_expiration, 'rich')}\n`;
    }
    if (ticket.sla_info.solve_expiration) {
      slaInfo += `  • Expiração resolução: ${dateTime(ticket.sla_info.solve_expiration, 'rich')}\n`;
    }
    slaInfo += solutionSlaLines(ticket.sla_info);
    if (ticket.sla_info.desactivate_sla_reason) {
      slaInfo += `  • Motivo desativação SLA: ${ticket.sla_info.desactivate_sla_reason}\n`;
    }
  }

  // --- Bloco B: Checklists summary ---
  let checklistInfo = '';
  const cs = ticket.checklists_summary;
  if (cs && cs.total > 0) {
    checklistInfo = `\n**Checklists:** ${cs.total} total`;
    if (cs.pending > 0) checklistInfo += `, ${cs.pending} pendente(s)`;
    if (cs.required_pending > 0) checklistInfo += `, ${cs.required_pending} obrigatório(s) pendente(s)`;
    checklistInfo += `\n`;
    if (cs.blocks_close || cs.required_pending > 0) {
      checklistInfo += `  ⚠️ **Bloqueio de fechamento:** checklists obrigatórios pendentes`;
      if (cs.missing_required_checklists && cs.missing_required_checklists.length > 0) {
        checklistInfo += ` — ${cs.missing_required_checklists.join(', ')}`;
      }
      checklistInfo += `\n`;
    }
  }

  // --- Bloco B: Equipamento ---
  let equipmentInfo = '';
  if (ticket.equipment?.id !== null && ticket.equipment?.id !== undefined) {
    equipmentInfo = `\n**Equipamento:** ${ticket.equipment.name || 'N/A'} (ID: ${ticket.equipment.id})\n`;
    if (ticket.equipment.group_id) {
      equipmentInfo += `  • Grupo ID: ${ticket.equipment.group_id}\n`;
    }
    if (ticket.equipment.user_id) {
      equipmentInfo += `  • Usuário ID: ${ticket.equipment.user_id}\n`;
    }
  }

  // --- Bloco B: Feedback ---
  let feedbackInfo = '';
  if (ticket.feedback) {
    // Shape confirmado contra a API real: { id, comments, rating } — ver api-shapes.md
    // da spec. A escala do rating nao e documentada na Swagger ("Nota da avaliacao do
    // ticket", integer), por isso exibimos o numero cru sem afirmar "/5".
    const fb = ticket.feedback;
    const comments = typeof fb.comments === 'string' ? fb.comments.trim() : '';
    if (fb.rating !== null && fb.rating !== undefined) {
      feedbackInfo = `\n**Feedback/Avaliação:**\n  • Nota: ${fb.rating}\n`;
      if (comments) {
        feedbackInfo += `  • Comentário: ${truncate(comments)}\n`;
      }
    } else if (comments) {
      feedbackInfo = `\n**Feedback/Avaliação:**\n  • Comentário: ${truncate(comments)}\n`;
    } else {
      // Shape inesperado (fora do contrato confirmado) — dump com cap de tamanho para
      // nao perder o dado nem estourar tokens caso venha grande/aninhado.
      feedbackInfo = `\n**Feedback/Avaliação:** ${truncate(JSON.stringify(fb))}\n`;
    }
  }

  let additionalInfo = '';
  if (ticket.followers) {
    additionalInfo += `**Seguidores:** ${ticket.followers}\n`;
  }
  // tags: campo fantasma (null na API real) — removido
  if (ticket.worked_hours) {
    additionalInfo += `**Horas trabalhadas:** ${ticket.worked_hours}\n`;
  }
  // closed_at: campo fantasma (null na API real) — substituído por closed_ticket_total_spent_solving
  if (ticket.closed_ticket_total_spent_solving) {
    additionalInfo += `**Tempo total de resolução:** ${ticket.closed_ticket_total_spent_solving}\n`;
  }
  if (ticket.reopen_count > 0) {
    additionalInfo += `**Reaberturas:** ${ticket.reopen_count}\n`;
  }
  if (ticket.last_reopen_date) {
    additionalInfo += `**Última reabertura:** ${dateTime(ticket.last_reopen_date, 'rich')}\n`;
  }
  if (ticket.is_grouped) {
    additionalInfo += `**Agrupado:** Sim\n`;
  }
  if (ticket.is_revised) {
    additionalInfo += `**Revisado:** Sim\n`;
  }
  if (ticket.last_answer_type) {
    additionalInfo += `**Última resposta:** ${labelOf(LAST_ANSWER_TYPE_LABELS, ticket.last_answer_type)}\n`;
  }
  if (ticket.created_with_ai) {
    additionalInfo += `**Criado com IA:** Sim\n`;
  }
  if (ticket.is_duplicating) {
    additionalInfo += `**Duplicação em andamento:** Sim\n`;
  }
  if (ticket.priority_change_reason) {
    additionalInfo += `**Motivo de mudança de prioridade:** ${ticket.priority_change_reason}\n`;
  }

  let urlInfo = '';
  if (ticket.url_internal_path || ticket.url_external_path) {
    urlInfo = `\n**URLs:**\n`;
    if (ticket.url_internal_path) {
      urlInfo += `  • Interna: ${ticket.url_internal_path}\n`;
    }
    if (ticket.url_external_path) {
      urlInfo += `  • Externa: ${ticket.url_external_path}\n`;
    }
  }

  return `**Ticket #${ticketNumber}**\n\n` +
         `**Título:** ${ticket.title || 'N/A'}\n\n` +
         `${statusInfo}` +
         `${priorityInfo}\n` +
         `${deskInfo}\n` +
         `${stageInfo}\n` +
         `${catalogInfo}\n` +
         `${responsibleInfo}\n` +
         `${requestorInfo ? requestorInfo + '\n' : ''}` +
         `${clientInfo}\n` +
         `${createdByInfo}` +
         `**Criado em:** ${dateTime(ticket.created_at, 'rich')}\n` +
         `${linkedChatsRich(ticket.chats)}` +
         `${updatedByInfo}` +
         `**Atualizado em:** ${dateTime(ticket.updated_at, 'rich')}\n` +
         `${additionalInfo}` +
         `${hierarchyInfo}` +
         `${checklistInfo}` +
         `${equipmentInfo}` +
         `${feedbackInfo}` +
         `${slaInfo}` +
         `${legacyCatalogFieldsBlock(ticket.custom_fields)}` +
         `${urlInfo}\n` +
         `**Descrição:**\n${richDescription(ticket)}${entitiesText}\n\n` +
         `${footer(verbosity)}`;
}

function linkedChatsRich(chats) {
  const text = linkedChatsText(chats, false);
  return text === null ? '' : `**Chats vinculados:** ${text}\n`;
}

// Nome de quem registrou o ticket (1 chamada extra) — plano B so quando a API nao
// manda a chave `created_by` (API antiga; D1). Falha (403 de nao-admin, 404,
// rede) cai para o ID no formatter — nunca derruba o get_ticket.
async function resolveCreatorName(api, createdById) {
  if (!createdById || typeof api.getUser !== 'function') return undefined;
  try {
    const user = await api.getUser(createdById);
    if (user?.error) return undefined;
    const name = typeof user?.data?.name === 'string' ? user.data.name.trim() : '';
    return name || undefined;
  } catch {
    return undefined;
  }
}

async function execute(args, { api, verbosity }) {
  const { show_entities, include_filled_entity } = args;
  const v = verbosity || 'rich';

  const ticket_number = requireTicketNumber(args);

  try {
    const options = {};
    if (show_entities) options.show_entities = true;
    if (include_filled_entity) options.include_filled_entity = true;

    const response = await api.fetchTicket(ticket_number, options);

    if (response.error) {
      if (isTicketsLicenseError(response)) return ticketsLicenseErrorResponse();
      if (response.status === 404) {
        return errorResponse(
          `**🔍 Ticket #${ticket_number} não encontrado**\n\n` +
          `*O número não existe nesta organização (ou o ticket foi removido).*\n\n` +
          `**Como resolver:** ${TICKET_NOT_FOUND_HINT}`
        );
      }
      return apiFailureResponse(
        `**❌ Erro ao buscar ticket #${ticket_number}**`,
        response,
        '*Verifique se o ticket existe e se você tem permissão para acessá-lo.*'
      );
    }

    // D1: com a chave `created_by` na resposta (mesmo null), o nome ja vem da API — sem GET /users/{id}.
    const hasCreatedByKey = Boolean(response.data) && Object.hasOwn(response.data, 'created_by');
    const createdByName = hasCreatedByKey ? undefined : await resolveCreatorName(api, response.data?.created_by_id);
    return textResponse(formatTicket(ticket_number, response.data, v, { createdByName }));
  } catch (error) {
    return toolErrorResponse(`Erro ao buscar ticket #${ticket_number}`, error);
  }
}

// Validação lançada antes do try volta como "Problema / Como resolver" (não como erro de protocolo).
module.exports = { name: schema.name, schema, execute: withValidationResponse('Erro ao buscar ticket', execute), format: formatTicket };
