// Static list of plug-in modules (alphabetical, same order the old directory scan used).
// Static imports let bundlers and Vercel's file tracing include every module; a runtime directory scan can be missed.
// Adding a module: create src/modules/<name>.ts and add it here. test/integration.test.ts fails if a file is missing.
import commercialByproduct from './modules/commercial-byproduct.ts';
import commercialCommon from './modules/commercial-common.ts';
import commercialDepot from './modules/commercial-depot.ts';
import commercialExport from './modules/commercial-export.ts';
import commercialFleet from './modules/commercial-fleet.ts';
import commercialLc from './modules/commercial-lc.ts';
import commercialTenders from './modules/commercial-tenders.ts';
import customerAi from './modules/customer-ai.ts';
import customerCrm from './modules/customer-crm.ts';
import customerCutbend from './modules/customer-cutbend.ts';
import customerFlat from './modules/customer-flat.ts';
import customerLib from './modules/customer-lib.ts';
import customerPortal from './modules/customer-portal.ts';
import customerShipbreak from './modules/customer-shipbreak.ts';
import customerToll from './modules/customer-toll.ts';
import financeAssets from './modules/finance-assets.ts';
import financeAudit from './modules/finance-audit.ts';
import financeCosting from './modules/finance-costing.ts';
import financeDocs from './modules/finance-docs.ts';
import financeGl from './modules/finance-gl.ts';
import financeLegal from './modules/finance-legal.ts';
import financeLib from './modules/finance-lib.ts';
import financeVat from './modules/finance-vat.ts';
import hse from './modules/hse.ts';
import plantCommon from './modules/plant-common.ts';
import plantEnergy from './modules/plant-energy.ts';
import plantEsg from './modules/plant-esg.ts';
import plantHr from './modules/plant-hr.ts';
import plantLp from './modules/plant-lp.ts';
import plantMaint from './modules/plant-maint.ts';
import plantPpc from './modules/plant-ppc.ts';

/** File name → default export (a ModuleDef, an array of them, or [] for helper files). */
export const MODULE_FILES: Record<string, unknown> = {
  'commercial-byproduct.ts': commercialByproduct, 'commercial-common.ts': commercialCommon, 'commercial-depot.ts': commercialDepot,
  'commercial-export.ts': commercialExport, 'commercial-fleet.ts': commercialFleet, 'commercial-lc.ts': commercialLc,
  'commercial-tenders.ts': commercialTenders, 'customer-ai.ts': customerAi, 'customer-crm.ts': customerCrm,
  'customer-cutbend.ts': customerCutbend, 'customer-flat.ts': customerFlat, 'customer-lib.ts': customerLib,
  'customer-portal.ts': customerPortal, 'customer-shipbreak.ts': customerShipbreak, 'customer-toll.ts': customerToll,
  'finance-assets.ts': financeAssets, 'finance-audit.ts': financeAudit, 'finance-costing.ts': financeCosting,
  'finance-docs.ts': financeDocs, 'finance-gl.ts': financeGl, 'finance-legal.ts': financeLegal, 'finance-lib.ts': financeLib,
  'finance-vat.ts': financeVat, 'hse.ts': hse, 'plant-common.ts': plantCommon, 'plant-energy.ts': plantEnergy,
  'plant-esg.ts': plantEsg, 'plant-hr.ts': plantHr, 'plant-lp.ts': plantLp, 'plant-maint.ts': plantMaint, 'plant-ppc.ts': plantPpc,
};
