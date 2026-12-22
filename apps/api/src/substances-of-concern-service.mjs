// Write and read paths for the substances of concern register (migration 060).
//
// Regulation (EU) 2025/40, as read from the official text and quoted in migration 060:
//
//   Article 5(1)    packaging "shall be so manufactured that the presence and concentration of substances of concern as
//                   constituents of the packaging material or of any of the packaging components is minimised".
//   Article 3       the definition of "substance of concern" is Article 2, point (27), of Regulation (EU) 2024/1781.
//   Annex VII       the technical documentation includes "an adequate analysis and assessment of" the requirements.
//
// What this file holds, and what it does not decide:
//
//   * An assessment states WHEN it was made, WHO made it and its OUTCOME, one of two words: `substances_identified` or
//     `none_identified`. It does not conclude that the presence is minimised; that is a rule's job.
//   * An entry names one substance, with the identifiers the operator knows (CAS, EC), the component it is in and a
//     concentration with its unit. The concentration and its unit are stated together or not at all. No limit is stored
//     or compared. A CAS or EC number is checked for its SHAPE only, as the table does; no check digit is computed.
//   * An entry can be recorded on a standing assessment whose outcome is `substances_identified` and on no other:
//     an assessment that states that nothing was identified cannot name a substance, and an assessment that a correction
//     replaced takes no further entries (the entries go on the replacement). The table holds both rules in a trigger;
//     the service states them with codes first. A correction of an assessment is a new assessment: the entries of the
//     replaced one stay with it and are not copied.
//   * The evidence of an assessment must be a stored file of the type `SUBSTANCES_OF_CONCERN_ASSESSMENT`.
//
// The mechanics (strict input, correction by a new row, audit, 405) live in `append-only-register.mjs`.

import { defineRegister, notFound, packagingScope } from './append-only-register.mjs';

export const ASSESSMENT_OUTCOMES = Object.freeze(['substances_identified', 'none_identified']);
export const CONCENTRATION_UNITS = Object.freeze(['mg/kg', 'ppm', 'ug/kg', 'ppb', 'g/kg', 'percent_mass']);
export const SUBSTANCES_EVIDENCE_TYPE = 'SUBSTANCES_OF_CONCERN_ASSESSMENT';

// The entries of one assessment: a scope of its own, `/packaging/:id/substances-assessments/:assessmentId/items`.
const assessmentScope = Object.freeze({
  kind: 'assessment',
  columns: ['assessment_id', 'packaging_id'],
  async load(client, tenantId, { packagingId, assessmentId }) {
    const found = await client.query(
      `SELECT a.outcome, EXISTS (SELECT 1 FROM substances_of_concern_assessments s WHERE s.tenant_id = a.tenant_id AND s.supersedes_id = a.id) AS replaced
         FROM substances_of_concern_assessments a WHERE a.tenant_id = $1 AND a.id = $2 AND a.packaging_id = $3`,
      [tenantId, assessmentId, packagingId],
    );
    if (!found.rowCount) throw notFound();
    return { columns: { assessment_id: assessmentId, packaging_id: packagingId }, outcome: found.rows[0].outcome, replaced: found.rows[0].replaced === true };
  },
});

export const substanceEntries = defineRegister({
  prefix: 'SUBSTANCE_OF_CONCERN',
  table: 'substances_of_concern_assessment_items',
  entityType: 'substance_of_concern',
  subject: 'assessment',
  audit: { recorded: 'packaging.substance_of_concern_recorded', corrected: 'packaging.substance_of_concern_corrected' },
  scope: assessmentScope,
  fields: [
    { name: 'substanceName', column: 'substance_name', type: 'text', max: 300, required: true },
    { name: 'casNumber', column: 'cas_number', type: 'text', max: 12, pattern: /^[0-9]{2,7}-[0-9]{2}-[0-9]$/u, patternDetail: 'must have the shape of a CAS number, for example 50-00-0' },
    { name: 'ecNumber', column: 'ec_number', type: 'text', max: 9, pattern: /^[0-9]{3}-[0-9]{3}-[0-9]$/u, patternDetail: 'must have the shape of an EC number, for example 200-001-8' },
    { name: 'componentId', column: 'component_id', type: 'text', max: 200 },
    { name: 'concentrationValue', column: 'concentration_value', type: 'number', min: 0, max: 999999999999, scale: 6 },
    { name: 'concentrationUnit', column: 'concentration_unit', type: 'enum', values: CONCENTRATION_UNITS },
  ],
  auditFields: ['casNumber', 'ecNumber', 'componentId', 'concentrationUnit'],
  extraCodes: ['ASSESSMENT_REPLACED', 'ASSESSMENT_STATES_NONE', 'AMOUNT_INCOMPLETE', 'COMPONENT_NOT_IN_PACKAGING'],
  validate(values, { fail: failWith }) {
    if ((values.concentrationValue === null) !== (values.concentrationUnit === null)) {
      throw failWith('AMOUNT_INCOMPLETE', 'Field "concentrationValue" and "concentrationUnit" are stated together or not at all.');
    }
  },
  async check(client, { identity, scope, input, fail: failWith }) {
    if (scope.replaced) {
      throw failWith('ASSESSMENT_REPLACED', 'That assessment has been replaced by a correction; record the entry on the assessment that replaced it.', 409);
    }
    if (scope.outcome !== 'substances_identified') {
      throw failWith('ASSESSMENT_STATES_NONE', 'That assessment states that no substance of concern was identified; it cannot name one. Correct the assessment first.');
    }
    if (input.componentId !== null) {
      // A substance in a component the packaging does not contain is read by no rule, so it would look like coverage.
      const found = await client.query(
        `SELECT 1 FROM boms b JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
          WHERE b.tenant_id = $1 AND b.packaging_id = $2 AND l.component_id = $3 LIMIT 1`,
        [identity.tenantId, scope.columns.packaging_id, input.componentId],
      );
      if (!found.rowCount) {
        throw failWith('COMPONENT_NOT_IN_PACKAGING', 'Field "componentId" names a component that is not in a bill of materials of this packaging.');
      }
    }
  },
});

export const substancesAssessments = defineRegister({
  prefix: 'SUBSTANCES_ASSESSMENT',
  table: 'substances_of_concern_assessments',
  entityType: 'substances_of_concern_assessment',
  subject: 'packaging',
  audit: { recorded: 'packaging.substances_assessment_recorded', corrected: 'packaging.substances_assessment_corrected' },
  scope: packagingScope,
  fields: [
    { name: 'assessedOn', column: 'assessed_on', type: 'date', required: true },
    { name: 'assessorOperatorId', column: 'assessor_operator_id', type: 'uuid', ref: 'economic_operators' },
    { name: 'outcome', column: 'outcome', type: 'enum', values: ASSESSMENT_OUTCOMES, required: true },
    { name: 'measuresDescription', column: 'measures_description', type: 'text', max: 4000 },
    { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' },
  ],
  auditFields: ['assessedOn', 'assessorOperatorId', 'outcome'],
  filters: [{ param: 'outcome', column: 'outcome', type: 'enum', values: ASSESSMENT_OUTCOMES }],
  extraCodes: ['EVIDENCE_TYPE_MISMATCH'],
  async check(client, { identity, input, fail: failWith }) {
    if (input.evidenceId === null) return;
    const file = await client.query('SELECT evidence_type FROM evidence_files WHERE tenant_id = $1 AND id = $2', [identity.tenantId, input.evidenceId]);
    if (file.rows[0]?.evidence_type !== SUBSTANCES_EVIDENCE_TYPE) {
      throw failWith('EVIDENCE_TYPE_MISMATCH', `Field "evidenceId" names a stored file that is not of the type ${SUBSTANCES_EVIDENCE_TYPE}.`);
    }
  },
  // Each assessment carries the standing entries recorded on it, under `substances`.
  async decorateList(client, identity, scope, items) {
    if (items.length === 0) return items;
    const entries = await substanceEntries.fetchWhere(client, identity.tenantId, 'assessment_id', items.map((item) => item.id));
    return items.map((item) => ({ ...item, substances: entries.filter((entry) => entry.assessmentId === item.id) }));
  },
});

export const SUBSTANCE_REGISTERS = Object.freeze({ substancesAssessments, substanceEntries });

