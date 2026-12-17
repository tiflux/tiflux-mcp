/**
 * ContractTools — agregador do modulo contracts.
 */

const TiFluxAPI = require('../../api/tiflux-api');

const slices = [
  require('./listContracts'),
  require('./getContractGroup'),
  require('./getContract'),
  require('./listContractTypes'),
  require('./getContractUsage'),
  require('./getContractHistory'),
  require('./listContractReadjustments'),
  require('./updateContract'),
  require('./listConsumptionReminders'),
  require('./createConsumptionReminder'),
  require('./updateConsumptionReminder'),
  // Contratos de Horas (spec 2026-11-25-contratos-horas-criar-aditivos-notificacoes-deslocamentos)
  require('./listContractRiders'),
  require('./getContractRider'),
  require('./getContractRiderPdf'),
  require('./createContractRider'),
  require('./updateContractRider'),
  require('./deleteContractRider'),
  require('./listContractFiles'),
  require('./getContractFile'),
  require('./deleteContractFile'),
  require('./createContractNotification'),
  require('./updateContractNotification'),
  require('./deleteContractNotification'),
  require('./createContractShift'),
  require('./updateContractShift'),
  require('./deleteContractShift'),
  require('./createContract'),
  require('./updateContractFull'),
  require('./cancelContract'),
  require('./deleteContract'),
  require('./previewContractBilling'),
  require('./readjustContracts'),
  // Subcontratos de grupo de contrato (spec 2026-12-17-contratos-compartilhado-escrita-grupo-e-subcontratos)
  require('./createContractSubcontract'),
  require('./updateContractSubcontract'),
  require('./deleteContractSubcontract')
];

class ContractTools {
  constructor() {
    this.api = new TiFluxAPI();
    this.logger = console;
    this.verbosity = 'rich';
    this.verbosityExplicit = false;
  }
}

slices.forEach(slice => {
  const methodName = `_exec_${slice.name}`;
  ContractTools.prototype[methodName] = function (args) {
    return slice.execute(args, { api: this.api, logger: this.logger, verbosity: this.verbosity, verbosityExplicit: this.verbosityExplicit });
  };
});

ContractTools.TOOLS = Object.fromEntries(
  slices.map(slice => [
    slice.name,
    { schema: slice.schema, method: `_exec_${slice.name}` }
  ])
);

module.exports = ContractTools;
