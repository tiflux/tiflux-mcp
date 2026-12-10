/**
 * Helpers internos do modulo users (create_user / update_user): licencas.
 * Nao vai para `_shared/` porque so 2 slices usam.
 */

const LICENSE_LABELS = {
  tickets_license: 'Tickets',
  whatsapp_license: 'WhatsApp',
  remote_access_license: 'Acesso remoto',
  splashtop_license: 'Splashtop',
  api_license: 'API'
};

/**
 * Linha unica de licencas na ordem da tela. Chave ausente fica de fora;
 * chave desconhecida sai com o nome cru; objeto ausente/null -> ''.
 */
function formatUserLicenses(userLicenses) {
  if (!userLicenses || typeof userLicenses !== 'object' || Array.isArray(userLicenses)) return '';
  const known = Object.keys(LICENSE_LABELS).filter((key) => key in userLicenses);
  const unknown = Object.keys(userLicenses).filter((key) => !(key in LICENSE_LABELS));
  const parts = [...known, ...unknown].map((key) => {
    const label = LICENSE_LABELS[key] || key;
    return `${label}: ${userLicenses[key] ? 'sim' : 'não'}`;
  });
  return parts.length ? `**Licenças:** ${parts.join(' · ')}` : '';
}

/** Fragmento da mensagem da API (ingles) -> dica em portugues. */
const LICENSE_HINTS = [
  {
    fragment: 'can only be enabled if the Tickets license is active',
    message: 'Acesso remoto e Splashtop exigem `tickets_license: true` no mesmo pedido ou já gravada.'
  },
  {
    fragment: 'while the Remote Access or Splashtop licenses are active',
    message: 'Para desligar Tickets, desligue antes (ou no mesmo pedido) Acesso remoto e Splashtop.'
  },
  {
    fragment: 'while the API license is active',
    message: 'Com a licença API ligada, Tickets e WhatsApp não podem ficar as duas desligadas.'
  },
  {
    fragment: 'At least one Tickets or Whatsapp license must be enabled',
    message: 'Ligue `tickets_license` ou `whatsapp_license`.'
  },
  {
    fragment: /There are no .+ licenses available/i,
    message: 'A organização não tem vaga para essa licença. Libere uma vaga em outro agente ou contrate mais licenças.'
  },
  {
    fragment: 'assign a license to an inactive user',
    message: 'Ative o usuário (`active: true`) antes de dar licença.'
  },
  {
    fragment: 'Licenses cannot be added to client-type users',
    message: 'Usuário do tipo cliente não recebe licença.'
  },
  {
    fragment: 'Only users with the users_manage permission',
    message: 'Mudar licença ou grupo técnico exige a permissão "Gerenciar usuários".'
  }
];

/**
 * Mensagens da API dentro do erro do transporte (`Erro de validação: {json}` /
 * `Erro HTTP 403: {json}`): `message` + cada string de `detail[campo][]`.
 * Corpo que nao e JSON vira uma mensagem so (o texto inteiro).
 */
function apiMessages(text) {
  const start = text.indexOf('{');
  if (start < 0) return [text];
  let body;
  try {
    body = JSON.parse(text.slice(start));
  } catch {
    return [text];
  }
  if (!body || typeof body !== 'object') return [text];
  const messages = typeof body.message === 'string' ? [body.message] : [];
  const detail = body.detail && typeof body.detail === 'object' ? Object.values(body.detail) : [];
  for (const value of detail) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === 'string') messages.push(item);
    }
  }
  return messages;
}

function fragmentMatches(fragment, message) {
  return fragment instanceof RegExp ? fragment.test(message) : message.includes(fragment);
}

/**
 * Dicas em portugues para o erro da API (uma linha por fragmento casado, sem
 * repetir), ou '' se nenhum fragmento casar. Casa mensagem a mensagem (nunca o
 * corpo cru inteiro). Um mesmo 422 pode trazer varias mensagens de licenca
 * (ex.: sem vaga de Splashtop e sem Tickets).
 */
function licenseHint(response) {
  const text = typeof response?.error === 'string' ? response.error : '';
  if (!text) return '';
  const messages = apiMessages(text);
  const hints = LICENSE_HINTS
    .filter(({ fragment }) => messages.some((message) => fragmentMatches(fragment, message)))
    .map(({ message }) => message);
  return [...new Set(hints)].map((message) => `*${message}*`).join('\n');
}

/** Descriptions dos campos *_license, compartilhadas por create e update. */
const LICENSE_FIELD_SCHEMAS = {
  tickets_license: {
    type: 'boolean',
    description: 'Licença Tickets (atender tickets). Acesso remoto e Splashtop exigem esta ligada. Opcional.'
  },
  whatsapp_license: {
    type: 'boolean',
    description: 'Licença WhatsApp (chats da API do WhatsApp). Opcional.'
  },
  remote_access_license: {
    type: 'boolean',
    description: 'Licença Acesso remoto. Exige Tickets ligada. Opcional.'
  },
  api_license: {
    type: 'boolean',
    description: 'Licença API (acessar a API e o MCP). Com ela ligada, Tickets e WhatsApp não podem ficar as duas desligadas. Opcional.'
  },
  splashtop_license: {
    type: 'boolean',
    description: 'Licença Splashtop. Exige Tickets ligada. Opcional.'
  }
};

const LICENSE_RULES_TEXT =
  'Regras de licença: na criação, ligue ao menos Tickets ou WhatsApp. Acesso remoto e Splashtop exigem Tickets ligada. ' +
  'Com API ligada, não dá para desligar Tickets e WhatsApp juntas. ' +
  'Mudar licença ou grupo técnico de outro agente exige a permissão "Gerenciar usuários". ' +
  'Usuário do tipo cliente não recebe licença. Licença sem vaga disponível na organização é recusada.';

module.exports = { formatUserLicenses, licenseHint, LICENSE_HINTS, LICENSE_FIELD_SCHEMAS, LICENSE_RULES_TEXT };
