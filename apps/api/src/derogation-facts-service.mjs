// Registers of the statements behind the heavy-metal derogations that Article 70(3) keeps in force (Decisions 2001/171/EC and
// 2009/292/EC) and behind the closed lists of exemption grounds (Articles 6(11), 7(4), 7(5)(a), 12(11), 15(9), 15(11), 15(12),
// 29(4)); migration 066. The calculation is `packages/packaging-master/src/derogations.mjs`; the K1 rule reads the result
// through the assessment service. Nothing is concluded from the material: the operator states, the register stores.
//
// Wiring: `registerDerogationFactsRoutes` is a route module (see `route-modules.mjs`); until it is listed there the registers
// are unreachable over HTTP, while the assessment already reads the tables.

import { defineRegister, operatorScope, packagingScope } from './append-only-register.mjs';
import { registerAppendOnlyRoutes } from './reuse-route-kit.mjs';
import { DEROGATION_FACT_KINDS, EXEMPTION_GROUND_KINDS } from '../../../packages/packaging-master/src/derogations.mjs';
import { ANNEX_VII_ELEMENTS } from '../../../packages/packaging-master/src/index.mjs';
import { DIRECTIVE_2019_904_PART_B_ITEMS, PACKAGING_STATEMENT_KINDS } from '../../../packages/packaging-master/src/statements.mjs';

const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const evidenceId = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };

export const heavyMetalDerogationFacts = defineRegister({
  prefix: 'HEAVY_METAL_DEROGATION_FACT',
  table: 'heavy_metal_derogation_facts',
  entityType: 'heavy_metal_derogation_fact',
  subject: 'packaging and statement',
  audit: { recorded: 'packaging.heavy_metal_derogation_fact_recorded', corrected: 'packaging.heavy_metal_derogation_fact_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'factKind', column: 'fact_kind', type: 'enum', values: DEROGATION_FACT_KINDS, required: true },
    // true or false as stated. There is no "unknown": an unstated condition has no row.
    { name: 'factValue', column: 'fact_value', type: 'boolean', required: true },
    statedOn, evidenceId,
  ],
  identity: ['factKind'],
  originalKey: ['factKind'],
  auditFields: ['factKind', 'factValue', 'statedOn'],
  filters: [{ param: 'factKind', column: 'fact_kind', type: 'enum', values: DEROGATION_FACT_KINDS }],
});

export const exemptionFacts = defineRegister({
  prefix: 'EXEMPTION_FACT',
  table: 'exemption_facts',
  entityType: 'exemption_fact',
  subject: 'packaging and exemption ground',
  audit: { recorded: 'packaging.exemption_fact_recorded', corrected: 'packaging.exemption_fact_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'groundKind', column: 'ground_kind', type: 'enum', values: EXEMPTION_GROUND_KINDS, required: true },
    { name: 'applies', column: 'applies', type: 'boolean', required: true },
    statedOn, evidenceId,
  ],
  identity: ['groundKind'],
  originalKey: ['groundKind'],
  auditFields: ['groundKind', 'applies', 'statedOn'],
  filters: [{ param: 'groundKind', column: 'ground_kind', type: 'enum', values: EXEMPTION_GROUND_KINDS }],
});

// Migration 078. One yes-or-no statement per packaging and provision; a missing statement is unknown, never false.
export const packagingStatements = defineRegister({
  prefix: 'PACKAGING_STATEMENT',
  table: 'packaging_statements',
  entityType: 'packaging_statement',
  subject: 'packaging and statement',
  audit: { recorded: 'packaging.statement_recorded', corrected: 'packaging.statement_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'statementKind', column: 'statement_kind', type: 'enum', values: PACKAGING_STATEMENT_KINDS, required: true },
    { name: 'statementValue', column: 'statement_value', type: 'boolean', required: true },
    statedOn, evidenceId,
  ],
  identity: ['statementKind'],
  originalKey: ['statementKind'],
  auditFields: ['statementKind', 'statementValue', 'statedOn'],
  filters: [{ param: 'statementKind', column: 'statement_kind', type: 'enum', values: PACKAGING_STATEMENT_KINDS }],
});

// Migration 078. Annex VII: "wherever applicable, at least". The justification is required and is free text, so it is not copied into the audit chain.
export const annexViiElementExclusions = defineRegister({
  prefix: 'ANNEX_VII_EXCLUSION',
  table: 'annex_vii_element_exclusions',
  entityType: 'annex_vii_element_exclusion',
  subject: 'packaging and Annex VII element',
  audit: { recorded: 'packaging.annex_vii_exclusion_recorded', corrected: 'packaging.annex_vii_exclusion_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'element', column: 'element', type: 'enum', values: ANNEX_VII_ELEMENTS, required: true },
    { name: 'justification', column: 'justification', type: 'text', max: 4000, required: true },
    statedOn, evidenceId,
  ],
  identity: ['element'],
  originalKey: ['element'],
  auditFields: ['element', 'statedOn'],
  filters: [{ param: 'element', column: 'element', type: 'enum', values: ANNEX_VII_ELEMENTS }],
});

// Migration 079. Article 6(10). The dates are what happened, so a future date is refused; the end of the period is computed, never stored.
export const innovativePackagingNotifications = defineRegister({
  prefix: 'INNOVATIVE_NOTIFICATION',
  table: 'innovative_packaging_notifications',
  entityType: 'innovative_packaging_notification',
  subject: 'packaging',
  audit: { recorded: 'packaging.innovative_notification_recorded', corrected: 'packaging.innovative_notification_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'placedOnMarketOn', column: 'placed_on_market_on', type: 'date' },
    { name: 'notifiedOn', column: 'notified_on', type: 'date' },
    { name: 'timelineIncluded', column: 'timeline_included', type: 'boolean' },
    statedOn, evidenceId,
  ],
  identity: [],
  originalKey: [],
  auditFields: ['placedOnMarketOn', 'notifiedOn', 'timelineIncluded', 'statedOn'],
  filters: [],
});

// Migration 079. Article 67(5): a classification of its own; no K1 rule reads it (the Regulation gives an operator no duty in that paragraph).
export const directive2019904PartBClassifications = defineRegister({
  prefix: 'DIRECTIVE_2019_904_CLASSIFICATION',
  table: 'directive_2019_904_part_b_classifications',
  entityType: 'directive_2019_904_classification',
  subject: 'packaging and Part B item',
  audit: { recorded: 'packaging.directive_2019_904_classification_recorded', corrected: 'packaging.directive_2019_904_classification_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'partBItem', column: 'part_b_item', type: 'enum', values: DIRECTIVE_2019_904_PART_B_ITEMS, required: true },
    { name: 'applies', column: 'applies', type: 'boolean', required: true },
    statedOn, evidenceId,
  ],
  identity: ['partBItem'],
  originalKey: ['partBItem'],
  auditFields: ['partBItem', 'applies', 'statedOn'],
  filters: [{ param: 'partBItem', column: 'part_b_item', type: 'enum', values: DIRECTIVE_2019_904_PART_B_ITEMS }],
});

// Migration 079. Article 44(12): the notification of a changed EPR registration. Operator-scoped: the route is wired where the other
// operator registers are (`epr-routes.mjs`, OPERATOR_REGISTERS), not by `registerDerogationFactsRoutes`.
export const eprRegistrationChangeNotifications = defineRegister({
  prefix: 'EPR_CHANGE_NOTIFICATION',
  table: 'epr_registration_change_notifications',
  entityType: 'epr_registration_change_notification',
  subject: 'operator, country and date',
  audit: { recorded: 'packaging.epr_registration_change_notification_recorded', corrected: 'packaging.epr_registration_change_notification_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'changedOn', column: 'changed_on', type: 'date', required: true },
    { name: 'notifiedOn', column: 'notified_on', type: 'date' },
    // Migration 129: the two things Article 44(12) asks to be notified.
    { name: 'notificationKind', column: 'notification_kind', type: 'enum', values: ['changed_information', 'permanent_cessation'] },
    evidenceId,
  ],
  identity: ['countryCode'],
  originalKey: ['countryCode', 'changedOn'],
  auditFields: ['countryCode', 'changedOn', 'notifiedOn', 'notificationKind'],
  filters: [],
});

export function registerDerogationFactsRoutes(app, deps) {
  const scopeOf = (request) => deps.requirePkgId(request.params.id);
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/heavy-metal-derogation-facts', register: heavyMetalDerogationFacts, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/exemption-facts', register: exemptionFacts, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/statements', register: packagingStatements, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/annex-vii-exclusions', register: annexViiElementExclusions, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/innovative-notification', register: innovativePackagingNotifications, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/directive-2019-904-classifications', register: directive2019904PartBClassifications, scopeOf });
}
