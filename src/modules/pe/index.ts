/**
 * pe module — public interface.
 * Other modules MUST import from here — never from internal files.
 */

// Types
export type { PEInvestment, ValuationEntry } from './types.js';

// Store (data access)
export {
  getAllInvestments, getInvestment, createInvestment, updateInvestment, deleteInvestment,
  addValuation, getValuationHistory, calculateIRR,
  formatInvestmentList, formatInvestmentDetail,
  leseBeteiligungsstruktur, PE_NUR_LESEN,
} from './store.js';
export type { Beteiligungsstruktur } from './store.js';

// Commands (Telegram registration)
export { registerPECommands } from './commands.js';
