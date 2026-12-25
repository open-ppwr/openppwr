// SPDX-License-Identifier: Apache-2.0
//
// The registers of migrations 120 to 123. They record what a person states; the rules read them through
// `declared-records-inputs.mjs`. Nothing here decides compliance.

import { defineRegister, fail, packagingScope } from './append-only-register.mjs';
import { registerAppendOnlyRoutes } from './reuse-route-kit.mjs';
import { INNOVATIVE_DECISIONS, LANGUAGE_RECORD_KINDS, MARK_KINDS, MARK_SUBJECTS, SUBSTANCE_RESULT_KINDS } from '../../../packages/packaging-master/src/declared-records.mjs';

const statedOn = { name: 'statedOn', column: 'stated_on', type: 'date', required: true };

const RESULT_TABLES = Object.freeze({ heavy_metal: 'packaging_heavy_metal_results', pfas: 'packaging_pfas_results' });

// Migration 120, Article 5(6). The report is named by its reference in the latest version of the technical documentation, so a new
// version that lists the same report keeps the link and one that drops it breaks it.
export const substanceResultReportLinks = defineRegister({
  prefix: 'SUBSTANCE_REPORT_LINK',
  table: 'substance_result_report_links',
  entityType: 'substance_result_report_link',
  subject: 'packaging and result',
  audit: { recorded: 'packaging.substance_report_link_recorded', corrected: 'packaging.substance_report_link_corrected' },
  scope: packagingScope,
  extraCodes: ['REPORT_NOT_IN_DOCUMENTATION'],
  fields: [
    { name: 'resultKind', column: 'result_kind', type: 'enum', values: SUBSTANCE_RESULT_KINDS, required: true },
    { name: 'resultId', column: 'result_id', type: 'uuid', required: true },
    { name: 'reportReference', column: 'report_reference', type: 'text', max: 500, required: true },
    statedOn,
  ],
  identity: ['resultKind', 'resultId'],
  originalKey: ['resultKind', 'resultId'],
  auditFields: ['resultKind', 'resultId', 'statedOn'],
  filters: [{ param: 'resultKind', column: 'result_kind', type: 'enum', values: SUBSTANCE_RESULT_KINDS }],
  async check(client, { identity, scope, input }) {
    const found = await client.query(
      `SELECT 1 FROM ${RESULT_TABLES[input.resultKind]} WHERE tenant_id = $1 AND id = $2 AND packaging_id = $3`,
      [identity.tenantId, input.resultId, scope.columns.packaging_id],
    );
    if (!found.rowCount) throw fail('SUBSTANCE_REPORT_LINK_REFERENCE_NOT_FOUND', 'Field "resultId" names a record that does not exist.');
    const listed = await client.query(
      `SELECT 1 FROM technical_documentation d
         JOIN technical_documentation_test_reports r ON r.tenant_id = d.tenant_id AND r.documentation_id = d.id
        WHERE d.tenant_id = $1 AND d.packaging_id = $2 AND r.report_reference = $3
          AND d.version = (SELECT max(v.version) FROM technical_documentation v WHERE v.tenant_id = d.tenant_id AND v.packaging_id = d.packaging_id)`,
      [identity.tenantId, scope.columns.packaging_id, input.reportReference],
    );
    if (!listed.rowCount) {
      throw fail('SUBSTANCE_REPORT_LINK_REPORT_NOT_IN_DOCUMENTATION', 'Field "reportReference" names no test report of the latest version of the technical documentation of this packaging.');
    }
  },
});

// Migration 121, Articles 16(1) and 39(2). One row per language; a language that no longer applies is corrected with applies false.
export const packagingLanguageRecords = defineRegister({
  prefix: 'LANGUAGE_RECORD',
  table: 'packaging_language_records',
  entityType: 'packaging_language_record',
  subject: 'packaging, kind and language',
  audit: { recorded: 'packaging.language_record_recorded', corrected: 'packaging.language_record_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'recordKind', column: 'record_kind', type: 'enum', values: LANGUAGE_RECORD_KINDS, required: true },
    { name: 'languageCode', column: 'language_code', type: 'text', max: 2, pattern: /^[a-z]{2}$/u, patternDetail: 'must be two small letters (ISO 639-1)', required: true },
    { name: 'countryCode', column: 'country_code', type: 'country', appliesWhen: (values) => values.recordKind === 'required_by_member_state', requiredWhen: (values) => values.recordKind === 'required_by_member_state' },
    { name: 'supplierId', column: 'supplier_id', type: 'text', max: 128, ref: 'suppliers', appliesWhen: (values) => values.recordKind === 'supplier_information', requiredWhen: (values) => values.recordKind === 'supplier_information' },
    { name: 'applies', column: 'applies', type: 'boolean', required: true },
    statedOn,
  ],
  identity: ['recordKind', 'languageCode', 'countryCode', 'supplierId'],
  originalKey: ['recordKind', 'languageCode', 'countryCode', 'supplierId'],
  auditFields: ['recordKind', 'languageCode', 'countryCode', 'applies', 'statedOn'],
  filters: [{ param: 'recordKind', column: 'record_kind', type: 'enum', values: LANGUAGE_RECORD_KINDS }],
});

// Migration 122, Article 6(10). One standing record per Member State; a later decision corrects it.
export const innovativePackagingDecisions = defineRegister({
  prefix: 'INNOVATIVE_DECISION',
  table: 'innovative_packaging_authority_decisions',
  entityType: 'innovative_packaging_authority_decision',
  subject: 'packaging and Member State',
  audit: { recorded: 'packaging.innovative_decision_recorded', corrected: 'packaging.innovative_decision_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'decision', column: 'decision', type: 'enum', values: INNOVATIVE_DECISIONS, required: true },
    { name: 'decidedOn', column: 'decided_on', type: 'date', appliesWhen: (values) => values.decision !== 'no_decision_received', requiredWhen: (values) => values.decision !== 'no_decision_received' },
    statedOn,
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'decision', 'decidedOn', 'statedOn'],
  filters: [],
});

// Migration 123, Article 12(8). One entry per reference; a changed or removed mark corrects it. The description is free text and is
// not copied into the audit chain.
export const packagingMarks = defineRegister({
  prefix: 'PACKAGING_MARK',
  table: 'packaging_marks',
  entityType: 'packaging_mark',
  subject: 'packaging and mark reference',
  audit: { recorded: 'packaging.mark_recorded', corrected: 'packaging.mark_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'markReference', column: 'mark_reference', type: 'text', max: 128, required: true },
    { name: 'markKind', column: 'mark_kind', type: 'enum', values: MARK_KINDS, required: true },
    { name: 'description', column: 'description', type: 'text', max: 1000, required: true },
    { name: 'concerns', column: 'concerns', type: 'enum', values: MARK_SUBJECTS, required: true },
    { name: 'present', column: 'present', type: 'boolean', required: true },
    { name: 'likelyToMislead', column: 'likely_to_mislead', type: 'boolean' },
    statedOn,
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  identity: ['markReference'],
  originalKey: ['markReference'],
  auditFields: ['markKind', 'concerns', 'present', 'likelyToMislead', 'statedOn'],
  filters: [],
});

export function registerDeclaredRecordRoutes(app, deps) {
  const scopeOf = (request) => deps.requirePkgId(request.params.id);
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/substance-report-links', register: substanceResultReportLinks, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/language-records', register: packagingLanguageRecords, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/innovative-decisions', register: innovativePackagingDecisions, scopeOf });
  registerAppendOnlyRoutes(app, deps, { path: '/v2/packaging/:id/marks', register: packagingMarks, scopeOf });
}
