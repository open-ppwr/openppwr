// Write and read paths for the registers of migrations 082 to 084.
//
// Regulation (EU) 2025/40, read from the official text:
//
//   Article 15(12)  the supplier of packaging to a micro-enterprise that has packaging designed or manufactured under its own name or
//                   trademark is "considered to be the manufacturer" when it is located in the Union (migration 082).
//   Article 18(7)   an importer keeps a copy of the EU declaration of conformity and ensures access to the Annex VII documentation for
//                   5 years (single-use) or 10 years (reusable) from the day the packaging was placed on the market (migration 083).
//   Article 22(1)   point (b): the operators to which packaging was supplied; the completeness of the recorded recipients is a statement
//                   of the operator (migration 083).
//   Article 47      (1) individual fulfilment: application for the authorisation; (4) notification of changes (migration 084).
//
// Nothing here concludes anything. The register stores what an operator states; the consequence is drawn by a rule of the package.
// The mechanics (strict input, correction by a new row, one original, audit, 405) live in `append-only-register.mjs`.

import { defineRegister, operatorScope, packagingScope } from './append-only-register.mjs';
import { registerAppendOnlyRoutes } from './reuse-route-kit.mjs';
import { retentionEnd } from '../../../packages/packaging-master/src/obligation-records.mjs';

export const FULFILMENT_REUSABILITY = Object.freeze(['single_use', 'reusable']);
export const AUTHORISATION_STATUSES = Object.freeze(['not_applied', 'applied', 'granted']);
export const AUTHORISATION_CHANGE_KINDS = Object.freeze(['application_information', 'authorisation_terms', 'permanent_cessation']);
export const AUTHORISATION_NOTIFICATION_STATES = Object.freeze(['notified', 'pending', 'not_made']);

const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };
const evidenceId = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };

export const packagingOwnNameArrangements = defineRegister({
  prefix: 'OWN_NAME_ARRANGEMENT',
  table: 'packaging_own_name_arrangements',
  entityType: 'packaging_own_name_arrangement',
  subject: 'packaging and brand owner',
  audit: { recorded: 'packaging.own_name_arrangement_recorded', corrected: 'packaging.own_name_arrangement_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'brandOwnerOperatorId', column: 'brand_owner_operator_id', type: 'uuid', required: true, ref: 'economic_operators' },
    { name: 'supplierOperatorId', column: 'supplier_operator_id', type: 'uuid', required: true, ref: 'economic_operators' },
    statedOn, evidenceId,
  ],
  identity: ['brandOwnerOperatorId'],
  originalKey: ['brandOwnerOperatorId'],
  auditFields: ['brandOwnerOperatorId', 'supplierOperatorId', 'statedOn'],
  filters: [{ param: 'brandOwnerOperatorId', column: 'brand_owner_operator_id', type: 'uuid' }],
  extraCodes: ['PARTIES_NOT_DISTINCT'],
  validate(values, { fail: failWith }) {
    if (values.brandOwnerOperatorId !== null && values.brandOwnerOperatorId === values.supplierOperatorId) {
      throw failWith('PARTIES_NOT_DISTINCT', 'Field "supplierOperatorId" names the same operator as "brandOwnerOperatorId"; the supplier and the brand owner are two persons.');
    }
  },
});

export const importerRetentionRecords = defineRegister({
  prefix: 'IMPORTER_RETENTION',
  table: 'importer_retention_records',
  entityType: 'importer_retention_record',
  subject: 'packaging and importer',
  audit: { recorded: 'packaging.importer_retention_recorded', corrected: 'packaging.importer_retention_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'importerOperatorId', column: 'importer_operator_id', type: 'uuid', required: true, ref: 'economic_operators' },
    { name: 'reusability', column: 'reusability', type: 'enum', values: FULFILMENT_REUSABILITY, required: true },
    { name: 'placedOnMarketOn', column: 'placed_on_market_on', type: 'date', required: true },
    { name: 'declarationCopyHeld', column: 'declaration_copy_held', type: 'boolean', required: true },
    { name: 'documentationAccessEnsured', column: 'documentation_access_ensured', type: 'boolean', required: true },
    { name: 'keptUntil', column: 'kept_until', type: 'date', required: true, allowFuture: true },
    statedOn, evidenceId,
  ],
  identity: ['importerOperatorId'],
  originalKey: ['importerOperatorId'],
  auditFields: ['importerOperatorId', 'reusability', 'placedOnMarketOn', 'declarationCopyHeld', 'documentationAccessEnsured', 'keptUntil'],
  filters: [{ param: 'importerOperatorId', column: 'importer_operator_id', type: 'uuid' }],
  extraCodes: ['ROLE_NOT_HELD', 'KEPT_UNTIL_BEFORE_PERIOD_END'],
  validate(values, { fail: failWith }) {
    // The database refuses the same thing (CHECK importer_retention_records_period_kept); the code names the field.
    const end = retentionEnd(values.reusability, values.placedOnMarketOn);
    if (end !== null && values.keptUntil !== null && values.keptUntil < end) {
      throw failWith('KEPT_UNTIL_BEFORE_PERIOD_END', `Field "keptUntil" is earlier than ${end}, the end of the period of Article 18(7) (5 years for single-use, 10 years for reusable packaging from the day it was placed on the market).`);
    }
  },
  async check(client, { identity, input, fail: failWith }) {
    const held = await client.query(
      "SELECT 1 FROM economic_operator_roles WHERE tenant_id = $1 AND operator_id = $2 AND role = 'importer'",
      [identity.tenantId, input.importerOperatorId],
    );
    if (!held.rowCount) throw failWith('ROLE_NOT_HELD', 'Field "importerOperatorId" names an operator that does not hold the importer role. The operator is first given that role.');
  },
});

export const chainRecipientCompletenessStatements = defineRegister({
  prefix: 'RECIPIENT_COMPLETENESS',
  table: 'chain_recipient_completeness_statements',
  entityType: 'chain_recipient_completeness_statement',
  subject: 'packaging and operator',
  audit: { recorded: 'packaging.recipient_completeness_recorded', corrected: 'packaging.recipient_completeness_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'operatorId', column: 'operator_id', type: 'uuid', required: true, ref: 'economic_operators' },
    // true or false as stated. There is no "unknown": an unstated completeness has no row.
    { name: 'recipientsComplete', column: 'recipients_complete', type: 'boolean', required: true },
    { name: 'basisDescription', column: 'basis_description', type: 'text', max: 2000 },
    statedOn, evidenceId,
  ],
  identity: ['operatorId'],
  originalKey: ['operatorId'],
  auditFields: ['operatorId', 'recipientsComplete', 'statedOn'],
  filters: [{ param: 'operatorId', column: 'operator_id', type: 'uuid' }],
});

const dateField = (name, column) => ({ name, column, type: 'date' });

export const eprAuthorisations = defineRegister({
  prefix: 'EPR_AUTHORISATION',
  table: 'epr_authorisations',
  entityType: 'epr_authorisation',
  subject: 'operator and country',
  audit: { recorded: 'packaging.epr_authorisation_recorded', corrected: 'packaging.epr_authorisation_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'authorisationStatus', column: 'authorisation_status', type: 'enum', values: AUTHORISATION_STATUSES, required: true },
    { name: 'authorityName', column: 'authority_name', type: 'text', max: 300 },
    { name: 'authorisationReference', column: 'authorisation_reference', type: 'text', max: 128 },
    { ...dateField('appliedOn', 'applied_on') },
    { ...dateField('grantedOn', 'granted_on') },
    { ...dateField('validUntil', 'valid_until'), allowFuture: true },
    evidenceId,
  ],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'authorisationStatus', 'appliedOn', 'grantedOn', 'validUntil'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  extraCodes: ['DATES_DO_NOT_MATCH_STATUS'],
  validate(values, { fail: failWith }) {
    const status = values.authorisationStatus;
    const mismatch = (status === 'not_applied' && (values.appliedOn !== null || values.grantedOn !== null || values.validUntil !== null || values.authorisationReference !== null))
      || (status === 'applied' && (values.appliedOn === null || values.grantedOn !== null || values.validUntil !== null || values.authorisationReference !== null))
      || (status === 'granted' && (values.grantedOn === null || (values.appliedOn !== null && values.appliedOn > values.grantedOn) || (values.validUntil !== null && values.validUntil < values.grantedOn)));
    if (mismatch) throw failWith('DATES_DO_NOT_MATCH_STATUS', 'The dates and the reference do not match "authorisationStatus": not_applied has none, applied has "appliedOn" only, granted has "grantedOn" (not before "appliedOn") and may have a reference and "validUntil".');
  },
});

export const eprAuthorisationChangeNotifications = defineRegister({
  prefix: 'EPR_AUTHORISATION_CHANGE',
  table: 'epr_authorisation_change_notifications',
  entityType: 'epr_authorisation_change_notification',
  subject: 'operator, country, kind and date',
  audit: { recorded: 'packaging.epr_authorisation_change_recorded', corrected: 'packaging.epr_authorisation_change_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'changeKind', column: 'change_kind', type: 'enum', values: AUTHORISATION_CHANGE_KINDS, required: true },
    { name: 'changedOn', column: 'changed_on', type: 'date', required: true },
    { name: 'notificationState', column: 'notification_state', type: 'enum', values: AUTHORISATION_NOTIFICATION_STATES, required: true },
    dateField('notifiedOn', 'notified_on'),
    evidenceId,
  ],
  identity: ['countryCode', 'changeKind', 'changedOn'],
  originalKey: ['countryCode', 'changeKind', 'changedOn'],
  auditFields: ['countryCode', 'changeKind', 'changedOn', 'notificationState', 'notifiedOn'],
  filters: [],
  extraCodes: ['NOTIFICATION_DATE_DOES_NOT_MATCH_STATE'],
  validate(values, { fail: failWith }) {
    const notified = values.notificationState === 'notified';
    if ((notified && (values.notifiedOn === null || (values.changedOn !== null && values.notifiedOn < values.changedOn))) || (!notified && values.notifiedOn !== null)) {
      throw failWith('NOTIFICATION_DATE_DOES_NOT_MATCH_STATE', 'Field "notifiedOn" does not match "notificationState": notified has the day of the notification (not before "changedOn"); pending and not_made have none.');
    }
  },
});

// Operator-scoped registers, mounted by `epr-routes.mjs` (OPERATOR_REGISTERS) next to the other EPR registers.
export const OBLIGATION_OPERATOR_REGISTERS = Object.freeze([
  { path: 'epr-authorisations', register: eprAuthorisations },
  { path: 'epr-authorisation-changes', register: eprAuthorisationChangeNotifications },
]);

export function registerObligationRecordsRoutes(app, deps) {
  const scopeOf = (request) => deps.requirePkgId(request.params.id);
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/own-name-arrangements', register: packagingOwnNameArrangements, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/importer-retention-records', register: importerRetentionRecords, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/recipient-completeness-statements', register: chainRecipientCompletenessStatements, scopeOf });
}
