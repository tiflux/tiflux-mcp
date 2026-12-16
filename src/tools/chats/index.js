/**
 * ChatTools — agregador do módulo chats.
 *
 * Expõe as 12 tools de consulta e operação de chats via HandlerRegistry.
 * Seguindo o padrão de src/tools/appointments/index.js.
 */

const TiFluxAPI = require('../../api/tiflux-api');

const slices = [
  require('./getChat'),
  require('./listInboxChats'),
  require('./listMyChats'),
  require('./listInAttendanceChats'),
  require('./listArchivedChats'),
  require('./listChatMessages'),
  require('./updateChat'),
  require('./sendMessage'),
  require('./archiveChat'),
  require('./cancelChat'),
  require('./getChatsFeedbackReport'),
  require('./getChatsAttendedByAttendant')
];

class ChatTools {
  constructor() {
    this.api = new TiFluxAPI();
    this.logger = console;
    this.verbosity = 'rich';
    this.verbosityExplicit = false;
  }
}

slices.forEach(slice => {
  const methodName = `_exec_${slice.name}`;
  ChatTools.prototype[methodName] = function (args) {
    return slice.execute(args, { api: this.api, logger: this.logger, verbosity: this.verbosity, verbosityExplicit: this.verbosityExplicit });
  };
});

ChatTools.TOOLS = Object.fromEntries(
  slices.map(slice => [
    slice.name,
    { schema: slice.schema, method: `_exec_${slice.name}` }
  ])
);

module.exports = ChatTools;
