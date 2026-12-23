// Registers of migrations 090 and 092: the facts about national producer registers and the annual reports of Article 44 of
// Regulation (EU) 2025/40. (The registration state and the application columns of migration 091 belong to the producer status
// register in `epr-registers.mjs`.)
//
//   Article 44(1)    "Each Member State shall [...] establish a national register": whether the register of a Member State works, and from
//                    which day, is the statement of a person with its source. No register is queried and none is assumed.
//   Article 44(7)    the annual report "by 1 June for each full preceding calendar year"; whether it was submitted is the statement of a person.
//   Article 44(8)    a Member State "may, for a specific calendar year, set a lower maximum threshold" than 10 tonnes: a fact of a person.
//
// The implementing act of Article 44(14) (format of registration and reporting) is NOT adopted: nothing here is a national format, and a
// recorded submission is not an acceptance by a register. The mechanics (strict input, correction by a new row, one original, audit, 405)
// live in `append-only-register.mjs`.

import { defineRegister, operatorScope, tenantScope } from './append-only-register.mjs';
import { EU_MEMBER_STATES, REPORT_KINDS, SUBMISSION_STATES, SUBMITTED_BY } from '../../../packages/packaging-master/src/epr-registration.mjs';

const EVIDENCE = { name: 'evidenceId', column: 'evidence_id', type: 'uuid', ref: 'evidence_files' };
const notMemberState = (failWith, name) => failWith('FIELD_INVALID', `Field "${name}" must be a Member State of the Union (ISO 3166-1 alpha-2; Greece is GR).`);

export const nationalProducerRegisters = defineRegister({
  prefix: 'EPR_REGISTER_FACT',
  table: 'national_producer_register_facts',
  entityType: 'national_producer_register_fact',
  subject: 'Member State',
  audit: { recorded: 'tenant.national_producer_register_recorded', corrected: 'tenant.national_producer_register_corrected' },
  scope: tenantScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'registerEstablished', column: 'register_established', type: 'boolean', required: true },
    // The register may start in the future: the day is stated in advance by the authority.
    { name: 'operationalFrom', column: 'operational_from', type: 'date', allowFuture: true },
    { name: 'sourceDescription', column: 'source_description', type: 'text', max: 1000, required: true },
    { name: 'sourceDatedOn', column: 'source_dated_on', type: 'date', required: true },
  ],
  identity: ['countryCode'],
  originalKey: ['countryCode'],
  auditFields: ['countryCode', 'registerEstablished', 'operationalFrom'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  validate(values, { fail: failWith }) {
    if (!EU_MEMBER_STATES.includes(values.countryCode)) throw notMemberState(failWith, 'countryCode');
    if (values.registerEstablished === true && values.operationalFrom === null) {
      throw failWith('FIELD_REQUIRED', 'Field "operationalFrom" is required when "registerEstablished" is true; a register that works has a first day.');
    }
    if (values.registerEstablished === false && values.operationalFrom !== null) {
      throw failWith('FIELD_NOT_APPLICABLE', 'Field "operationalFrom" cannot be stated when "registerEstablished" is false.');
    }
  },
});

export const simplifiedThresholdFacts = defineRegister({
  prefix: 'EPR_THRESHOLD_FACT',
  table: 'epr_simplified_threshold_facts',
  entityType: 'epr_simplified_threshold_fact',
  subject: 'Member State and calendar year',
  audit: { recorded: 'tenant.epr_simplified_threshold_recorded', corrected: 'tenant.epr_simplified_threshold_corrected' },
  scope: tenantScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'calendarYear', column: 'calendar_year', type: 'integer', min: 2000, max: 2100, required: true },
    // Article 44(8): the figure of the text is 10 tonnes; a Member State can only set a lower one.
    { name: 'thresholdTonnes', column: 'threshold_tonnes', type: 'number', min: 0, exclusiveMin: true, max: 9.999, scale: 3, required: true },
    { name: 'sourceDescription', column: 'source_description', type: 'text', max: 1000, required: true },
    { name: 'sourceDatedOn', column: 'source_dated_on', type: 'date', required: true },
  ],
  identity: ['countryCode', 'calendarYear'],
  originalKey: ['countryCode', 'calendarYear'],
  auditFields: ['countryCode', 'calendarYear', 'thresholdTonnes'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  validate(values, { fail: failWith }) {
    if (!EU_MEMBER_STATES.includes(values.countryCode)) throw notMemberState(failWith, 'countryCode');
  },
});

export const eprReportSubmissions = defineRegister({
  prefix: 'EPR_REPORT',
  table: 'epr_report_submissions',
  entityType: 'epr_report_submission',
  subject: 'producer, country, year and report kind',
  audit: { recorded: 'economic_operator.epr_report_submission_recorded', corrected: 'economic_operator.epr_report_submission_corrected' },
  scope: operatorScope,
  fields: [
    { name: 'countryCode', column: 'country_code', type: 'country', required: true },
    { name: 'reportingYear', column: 'reporting_year', type: 'integer', min: 2000, max: 2100, required: true },
    { name: 'reportKind', column: 'report_kind', type: 'enum', values: REPORT_KINDS, required: true },
    { name: 'submissionState', column: 'submission_state', type: 'enum', values: SUBMISSION_STATES, required: true },
    { name: 'submittedOn', column: 'submitted_on', type: 'date' },
    { name: 'submittedBy', column: 'submitted_by', type: 'enum', values: SUBMITTED_BY },
    EVIDENCE,
  ],
  identity: ['countryCode', 'reportingYear', 'reportKind'],
  originalKey: ['countryCode', 'reportingYear', 'reportKind'],
  auditFields: ['countryCode', 'reportingYear', 'reportKind', 'submissionState', 'submittedOn'],
  filters: [{ param: 'countryCode', column: 'country_code', type: 'country' }],
  validate(values, { fail: failWith }) {
    if (!EU_MEMBER_STATES.includes(values.countryCode)) throw notMemberState(failWith, 'countryCode');
    if (values.submissionState === 'submitted') {
      if (values.submittedOn === null) throw failWith('FIELD_REQUIRED', 'Field "submittedOn" is required when "submissionState" is submitted.');
      if (values.submittedBy === null) throw failWith('FIELD_REQUIRED', 'Field "submittedBy" is required when "submissionState" is submitted.');
      // A report is for a FULL preceding calendar year: it cannot be submitted before that year has ended.
      if (values.submittedOn < `${values.reportingYear + 1}-01-01`) {
        throw failWith('PERIOD_INVALID', 'Field "submittedOn" is before the end of the reporting year; Article 44(7) asks for the report of a full preceding calendar year.');
      }
    } else if (values.submittedOn !== null || values.submittedBy !== null) {
      throw failWith('FIELD_NOT_APPLICABLE', 'Fields "submittedOn" and "submittedBy" describe a submission; with the state not_submitted none was made.');
    }
  },
});

export const EPR_REGISTRATION_TENANT_REGISTERS = Object.freeze([
  { path: 'national-producer-registers', register: nationalProducerRegisters },
  { path: 'epr-simplified-thresholds', register: simplifiedThresholdFacts },
]);
export const EPR_REGISTRATION_OPERATOR_REGISTERS = Object.freeze([
  { path: 'epr-report-submissions', register: eprReportSubmissions },
]);
