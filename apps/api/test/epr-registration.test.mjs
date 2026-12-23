// Unit tests of the registers, texts and routes of Article 44 and Annex IX that need no database: what a caller may send, the
// texts of every code in EN, PL and DE, and the routes a module mounts. The database half is `epr-registration.integration.test.mjs`.

import assert from 'node:assert/strict';
import test from 'node:test';
import { EPR_REGISTRATION_MESSAGES, EPR_REGISTRATION_REGISTER_PREFIXES, eprRegistrationMessageTemplate } from '../src/epr-registration-messages.mjs';
import { eprReportSubmissions, nationalProducerRegisters, simplifiedThresholdFacts } from '../src/epr-registration-registers.mjs';
import { registerEprRegistrationRoutes } from '../src/epr-registration-routes.mjs';
import { producerStatus } from '../src/epr-registers.mjs';

const NOW = new Date('2027-09-01T12:00:00.000Z');
const LOCALES = ['en', 'pl', 'de'];
const codeOf = (operation) => {
  try { operation(); } catch (error) { return error.code; }
  return undefined;
};
const parse = (register) => (body) => register.parse(body, { now: NOW });

test('national register fact: a working register needs its first day; a register that does not work cannot have one; only Member States', () => {
  const p = parse(nationalProducerRegisters);
  const base = { countryCode: 'PL', sourceDescription: 'Notice of the authority', sourceDatedOn: '2027-01-10' };
  assert.equal(codeOf(() => p({ ...base, registerEstablished: true, operationalFrom: '2027-01-01' })), undefined);
  assert.equal(codeOf(() => p({ ...base, registerEstablished: true, operationalFrom: '2027-12-01' })), undefined, 'a register may start in the future');
  assert.equal(codeOf(() => p({ ...base, registerEstablished: false })), undefined);
  assert.equal(codeOf(() => p({ ...base, registerEstablished: true })), 'EPR_REGISTER_FACT_FIELD_REQUIRED');
  assert.equal(codeOf(() => p({ ...base, registerEstablished: false, operationalFrom: '2027-01-01' })), 'EPR_REGISTER_FACT_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => p({ ...base, countryCode: 'GB', registerEstablished: false })), 'EPR_REGISTER_FACT_FIELD_INVALID');
  assert.equal(codeOf(() => p({ ...base, countryCode: 'EL', registerEstablished: false })), 'EPR_REGISTER_FACT_FIELD_INVALID', 'Greece is GR');
  assert.equal(codeOf(() => p({ countryCode: 'PL', registerEstablished: false, sourceDatedOn: '2027-01-10' })), 'EPR_REGISTER_FACT_FIELD_REQUIRED', 'no source, no fact');
  assert.equal(codeOf(() => p({ ...base, registerEstablished: 'yes' })), 'EPR_REGISTER_FACT_FIELD_INVALID');
  assert.equal(codeOf(() => p({ ...base, registerEstablished: false, sourceDatedOn: '2027-12-01' })), 'EPR_REGISTER_FACT_DATE_IN_FUTURE');
  assert.equal(codeOf(() => p({ ...base, registerEstablished: false, evidenceId: '11111111-1111-4111-8111-111111111111' })), 'EPR_REGISTER_FACT_FIELD_UNKNOWN');
});

test('simplified threshold: strictly below 10 tonnes and above 0; a Member State and a year', () => {
  const p = parse(simplifiedThresholdFacts);
  const base = { countryCode: 'DE', calendarYear: 2027, sourceDescription: 'Regulation of the Member State', sourceDatedOn: '2027-02-01' };
  assert.equal(codeOf(() => p({ ...base, thresholdTonnes: 5 })), undefined);
  assert.equal(codeOf(() => p({ ...base, thresholdTonnes: 9.999 })), undefined);
  for (const value of [10, 12, 0, -1, 1.2345, '5']) assert.equal(codeOf(() => p({ ...base, thresholdTonnes: value })), 'EPR_THRESHOLD_FACT_FIELD_INVALID', String(value));
  assert.equal(codeOf(() => p({ ...base, thresholdTonnes: 5, calendarYear: 1999 })), 'EPR_THRESHOLD_FACT_FIELD_INVALID');
  assert.equal(codeOf(() => p({ ...base, thresholdTonnes: 5, countryCode: 'US' })), 'EPR_THRESHOLD_FACT_FIELD_INVALID');
});

test('report submission: a submission needs its day and who submitted; a missing one has neither; not before the year ended', () => {
  const p = parse(eprReportSubmissions);
  const base = { countryCode: 'PL', reportingYear: 2026, reportKind: 'annex_ix_part_b_point_1' };
  assert.equal(codeOf(() => p({ ...base, submissionState: 'submitted', submittedOn: '2027-05-30', submittedBy: 'producer' })), undefined);
  assert.equal(codeOf(() => p({ ...base, submissionState: 'not_submitted' })), undefined);
  assert.equal(codeOf(() => p({ ...base, submissionState: 'submitted', submittedBy: 'producer' })), 'EPR_REPORT_FIELD_REQUIRED');
  assert.equal(codeOf(() => p({ ...base, submissionState: 'submitted', submittedOn: '2027-05-30' })), 'EPR_REPORT_FIELD_REQUIRED');
  assert.equal(codeOf(() => p({ ...base, submissionState: 'submitted', submittedOn: '2026-12-31', submittedBy: 'producer' })), 'EPR_REPORT_PERIOD_INVALID');
  assert.equal(codeOf(() => p({ ...base, submissionState: 'not_submitted', submittedOn: '2027-05-30' })), 'EPR_REPORT_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => p({ ...base, submissionState: 'submitted', submittedOn: '2027-05-30', submittedBy: 'a_register' })), 'EPR_REPORT_FIELD_INVALID');
  assert.equal(codeOf(() => p({ ...base, reportKind: 'national_form', submissionState: 'not_submitted' })), 'EPR_REPORT_FIELD_INVALID', 'no national format');
  assert.equal(codeOf(() => p({ ...base, submissionState: 'accepted' })), 'EPR_REPORT_FIELD_INVALID', 'no state says that a register accepted');
});

test('producer status: an application and a registration are different states with their own dates', () => {
  const p = parse(producerStatus);
  const base = { countryCode: 'PL', basis: 'art_3_1_15_a' };
  assert.equal(codeOf(() => p({ ...base, registrationState: 'applied', appliedOn: '2027-01-05' })), undefined);
  assert.equal(codeOf(() => p({ ...base, registrationState: 'registered', registeredOn: '2027-02-01', registrationNumber: 'R-1', appliedOn: '2027-01-05' })), undefined);
  assert.equal(codeOf(() => p({ ...base, registrationState: 'not_registered' })), undefined);
  assert.equal(codeOf(() => p({ ...base, registeredOn: '2027-02-01', registrationNumber: 'R-1' })), undefined, 'a row recorded the old way stays valid');
  assert.equal(codeOf(() => p({ ...base, registrationState: 'applied' })), 'EPR_STATUS_FIELD_REQUIRED');
  assert.equal(codeOf(() => p({ ...base, registrationState: 'applied', appliedOn: '2027-01-05', registeredOn: '2027-02-01', registrationNumber: 'R-1' })), 'EPR_STATUS_FIELD_NOT_APPLICABLE', 'an application is not a registration');
  assert.equal(codeOf(() => p({ ...base, registrationState: 'registered', registeredOn: '2027-02-01' })), 'EPR_STATUS_FIELD_REQUIRED');
  assert.equal(codeOf(() => p({ ...base, registrationState: 'registered', registeredOn: '2027-02-01', registrationNumber: 'R-1', appliedOn: '2027-03-01' })), 'EPR_STATUS_PERIOD_INVALID');
  assert.equal(codeOf(() => p({ ...base, registrationState: 'not_registered', appliedOn: '2027-01-05' })), 'EPR_STATUS_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => p({ ...base, appliedOn: '2027-01-05' })), 'EPR_STATUS_FIELD_REQUIRED');
  assert.equal(codeOf(() => p({ ...base, registrationState: 'granted_by_register' })), 'EPR_STATUS_FIELD_INVALID');
  // The details of an organisation belong to a producer that entrusted one.
  assert.equal(codeOf(() => p({ ...base, proEmail: 'pro@example.test' })), 'EPR_STATUS_FIELD_NOT_APPLICABLE');
  assert.equal(codeOf(() => p({ ...base, fulfilmentMode: 'producer_responsibility_organisation', proName: 'PRO', proEmail: 'pro@example.test', truthStatementOn: '2027-01-02' })), undefined);
});

test('every code of the new registers and routes has an EN, PL and DE text; the prefixes are the registers\'', () => {
  const registers = [nationalProducerRegisters, simplifiedThresholdFacts, eprReportSubmissions];
  assert.deepEqual(registers.map((register) => register.prefix).sort(), [...EPR_REGISTRATION_REGISTER_PREFIXES].sort());
  for (const code of [...registers.flatMap((register) => register.codes()), 'EPR_NO_QUANTITIES']) {
    for (const locale of LOCALES) {
      const text = eprRegistrationMessageTemplate(locale, code);
      assert.equal(typeof text, 'string', `${code} has no ${locale} text`);
      if (locale !== 'en') assert.notEqual(text, eprRegistrationMessageTemplate('en', code), `${code} ${locale} is the English text`);
    }
  }
  assert.equal(eprRegistrationMessageTemplate('en', 'EPR_REPORT_NO_SUCH_CODE'), undefined, 'negative control');
  assert.ok(Object.keys(EPR_REGISTRATION_MESSAGES.en).length > 30);
});

test('the module mounts the routes of the table, answers 405 on rewrite, and mounts nothing else', () => {
  const mounted = [];
  const app = Object.fromEntries(['get', 'post', 'put', 'delete'].map((method) => [method, (path) => mounted.push(`${method.toUpperCase()} ${path}`)]));
  const noop = () => undefined;
  registerEprRegistrationRoutes(app, {
    express: { json: noop }, pool: {}, rateLimit: () => noop, asyncRoute: noop, requirePermission: noop, requirePkgId: noop, requireUuid: noop, parsePagination: noop,
  });
  assert.deepEqual(mounted.sort(), [
    'DELETE /v1/economic-operators/:id/epr-report-submissions', 'DELETE /v1/epr-simplified-thresholds', 'DELETE /v1/national-producer-registers',
    'GET /v1/economic-operators/:id/epr-report-submissions', 'GET /v1/epr-simplified-thresholds', 'GET /v1/epr/report-variant', 'GET /v1/national-producer-registers',
    'GET /v1/packaging/:id/epr-registration-inputs',
    'POST /v1/economic-operators/:id/epr-report-submissions', 'POST /v1/epr-simplified-thresholds', 'POST /v1/national-producer-registers',
    'PUT /v1/economic-operators/:id/epr-report-submissions', 'PUT /v1/epr-simplified-thresholds', 'PUT /v1/national-producer-registers',
  ].sort());
});

test('a certificate replaced by a newer accepted version is not offered as usable evidence', async () => {
  const { loadEprRegistrationInputsForRun } = await import('../src/epr-registration-service.mjs');
  const producer = '00000000-0000-4000-8000-0000000000aa';
  const certificate = '00000000-0000-4000-8000-0000000000bb';
  let evidenceSql = null;
  const client = {
    async query(sql) {
      if (sql.includes('FROM packaging_markets_current')) return { rows: [{ packaging_id: 'P1', country_code: 'DE', market_role: 'first_market', first_made_available_on: null, withdrawn_on: null }] };
      if (sql.includes('FROM packaging_epr_references_current')) return { rows: [{ packaging_id: 'P1', country_code: 'DE', producer_operator_id: producer, registration_reference: null }] };
      if (sql.includes('FROM evidence_files f')) { evidenceSql = sql; return { rows: [] }; }
      if (sql.includes('FROM producer_epr_status_current')) {
        return { rows: [{ operator_id: producer, country_code: 'DE', evidence_id: certificate, evidenceId: certificate }] };
      }
      return { rows: [] };
    },
  };
  await loadEprRegistrationInputsForRun(client, 'tenant', ['P1'], { at: NOW }).catch(() => undefined);
  assert.ok(evidenceSql !== null, 'the files of the certificates are looked up');
  assert.match(evidenceSql, /n\.version > f\.version/u, 'a file replaced by a newer accepted version is left out');
});
