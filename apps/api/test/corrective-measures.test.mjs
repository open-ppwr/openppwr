// Unit tests for the logic of `corrective-measures-service.mjs` that needs no database: the deadline of Article 15(10),
// the state of a request, and the validation of what a caller sends. The database half (append-only grants, the
// supersede constraints, the generated deadline column) is asserted by migration 052 itself when it is applied.
//
// Article 15(10): "The relevant documents shall be made available within 10 days of receipt of the request from the
// national authority." Article 15(8) sets no number of days ("immediately"), so no test here expects one.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RESPONSE_PERIOD_DAYS,
  addDays,
  assertNotificationNotBeforeFinding,
  assertResponseNotBeforeReceipt,
  assessAuthorityRequest,
  computeResponseDueOn,
  daysBetween,
  parseAuthorityRequest,
  parseAuthorityResponse,
  parseCorrectiveMeasure,
  parseNotification,
  rejectCorrectiveRewrite,
} from '../src/corrective-measures-service.mjs';

// The clock is injected everywhere: 2026-12-21 12:00 UTC.
const NOW = new Date('2026-12-21T12:00:00.000Z');
const OPTIONS = { now: NOW };

function codeOf(operation) {
  try {
    operation();
  } catch (error) {
    return error.code;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------
// The deadline

test('the period is the 10 days of Article 15(10)', () => {
  assert.equal(RESPONSE_PERIOD_DAYS, 10);
});

test('the deadline is the date of receipt plus 10 days', () => {
  assert.equal(computeResponseDueOn('2026-09-01'), '2026-09-11');
  assert.equal(computeResponseDueOn('2026-09-20'), '2026-09-30');
});

test('the deadline crosses a month boundary', () => {
  assert.equal(computeResponseDueOn('2026-01-22'), '2026-02-01');
  assert.equal(computeResponseDueOn('2026-01-31'), '2026-02-10');
  assert.equal(computeResponseDueOn('2026-04-25'), '2026-05-05');
});

test('the deadline crosses a year boundary', () => {
  assert.equal(computeResponseDueOn('2026-12-22'), '2027-01-01');
  assert.equal(computeResponseDueOn('2026-12-31'), '2027-01-10');
});

test('the deadline follows the calendar through February, leap year and not', () => {
  assert.equal(computeResponseDueOn('2027-02-20'), '2027-03-02');
  assert.equal(computeResponseDueOn('2028-02-20'), '2028-03-01');
  assert.equal(computeResponseDueOn('2028-02-19'), '2028-02-29');
});

test('the deadline is the same in every runtime time zone: it is computed in UTC', () => {
  const previous = process.env.TZ;
  try {
    for (const zone of ['Pacific/Auckland', 'America/Los_Angeles', 'Europe/Warsaw']) {
      process.env.TZ = zone;
      assert.equal(computeResponseDueOn('2026-03-25'), '2026-04-04', zone);
      assert.equal(computeResponseDueOn('2026-10-20'), '2026-10-30', zone);
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test('negative control: a date the calendar does not have is refused, not shifted', () => {
  assert.equal(codeOf(() => computeResponseDueOn('2026-02-30')), 'CORRECTIVE_DATE_INVALID');
  assert.equal(codeOf(() => computeResponseDueOn('2026-13-01')), 'CORRECTIVE_DATE_INVALID');
  assert.equal(codeOf(() => computeResponseDueOn('01.09.2026')), 'CORRECTIVE_DATE_INVALID');
  assert.equal(codeOf(() => computeResponseDueOn(undefined)), 'CORRECTIVE_DATE_INVALID');
});

test('negative control: a period that is not a whole number of days is refused', () => {
  assert.equal(codeOf(() => computeResponseDueOn('2026-09-01', 0)), 'CORRECTIVE_VALUE_INVALID');
  assert.equal(codeOf(() => computeResponseDueOn('2026-09-01', 10.5)), 'CORRECTIVE_VALUE_INVALID');
  assert.equal(codeOf(() => computeResponseDueOn('2026-09-01', '10')), 'CORRECTIVE_VALUE_INVALID');
  assert.equal(codeOf(() => computeResponseDueOn('2026-09-01', 366)), 'CORRECTIVE_VALUE_INVALID');
  assert.equal(codeOf(() => addDays('2026-09-01', Number.NaN)), 'CORRECTIVE_VALUE_INVALID');
});

test('daysBetween counts calendar days and is negative backwards', () => {
  assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1);
  assert.equal(daysBetween('2026-09-11', '2026-09-01'), -10);
  assert.equal(daysBetween('2026-09-01', '2026-09-01'), 0);
});

// ---------------------------------------------------------------------------------------------------
// Response before receipt

test('a response on the day of receipt or later is accepted', () => {
  assert.doesNotThrow(() => assertResponseNotBeforeReceipt('2026-09-01', '2026-09-01'));
  assert.doesNotThrow(() => assertResponseNotBeforeReceipt('2026-12-30', '2027-01-04'));
});

test('negative control: a response dated before the request was received is refused', () => {
  assert.equal(codeOf(() => assertResponseNotBeforeReceipt('2026-09-01', '2026-08-31')), 'CORRECTIVE_RESPONSE_BEFORE_RECEIPT');
  assert.equal(codeOf(() => assertResponseNotBeforeReceipt('2027-01-01', '2026-12-31')), 'CORRECTIVE_RESPONSE_BEFORE_RECEIPT');
});

test('negative control: a notification dated before the finding is refused', () => {
  assert.doesNotThrow(() => assertNotificationNotBeforeFinding('2026-09-01', '2026-09-01'));
  assert.equal(codeOf(() => assertNotificationNotBeforeFinding('2026-09-01', '2026-08-31')), 'CORRECTIVE_NOTIFICATION_BEFORE_FINDING');
});

// ---------------------------------------------------------------------------------------------------
// The state of a request: no answer is null, never 0 and never false

const RECEIVED = '2026-12-01';
const DUE = '2026-12-11';

test('no response, deadline ahead: open, and every figure that needs an answer is null', () => {
  const state = assessAuthorityRequest({ receivedOn: RECEIVED, responses: [], today: '2026-12-05' });
  assert.equal(state.status, 'open');
  assert.equal(state.dueOn, DUE);
  assert.equal(state.answeredOn, null);
  assert.equal(state.daysToAnswer, null);
  assert.equal(state.answeredInTime, null);
  assert.equal(state.firstResponseOn, null);
  assert.equal(state.daysRemaining, 6);
});

test('no response, deadline passed: overdue-without-record, still null and not false', () => {
  const state = assessAuthorityRequest({ receivedOn: RECEIVED, responses: [], today: '2026-12-21' });
  assert.equal(state.status, 'overdue_no_complete_response_recorded');
  assert.equal(state.answeredInTime, null);
  assert.notEqual(state.answeredInTime, false);
  assert.equal(state.daysToAnswer, null);
  assert.notEqual(state.daysToAnswer, 0);
  assert.equal(state.daysRemaining, -10);
});

test('the deadline day itself is still open', () => {
  assert.equal(assessAuthorityRequest({ receivedOn: RECEIVED, responses: [], today: DUE }).status, 'open');
  assert.equal(assessAuthorityRequest({ receivedOn: RECEIVED, responses: [], today: '2026-12-12' }).status, 'overdue_no_complete_response_recorded');
});

test('a partial response does not answer the request', () => {
  const state = assessAuthorityRequest({
    receivedOn: RECEIVED, today: '2026-12-08', responses: [{ respondedOn: '2026-12-03', completeness: 'partial' }],
  });
  assert.equal(state.status, 'open');
  assert.equal(state.firstResponseOn, '2026-12-03');
  assert.equal(state.answeredOn, null);
  assert.equal(state.answeredInTime, null);
  assert.equal(state.daysToAnswer, null);
});

test('a complete response on the deadline day is in time', () => {
  const state = assessAuthorityRequest({
    receivedOn: RECEIVED, today: '2026-12-21', responses: [{ respondedOn: DUE, completeness: 'complete' }],
  });
  assert.equal(state.status, 'answered_in_time');
  assert.equal(state.answeredInTime, true);
  assert.equal(state.daysToAnswer, 10);
  assert.equal(state.daysRemaining, null);
});

test('a complete response a day after the deadline is late', () => {
  const state = assessAuthorityRequest({
    receivedOn: RECEIVED, today: '2026-12-21', responses: [{ respondedOn: '2026-12-12', completeness: 'complete' }],
  });
  assert.equal(state.status, 'answered_late');
  assert.equal(state.answeredInTime, false);
  assert.equal(state.daysToAnswer, 11);
});

test('a response on the day of receipt is a real zero, and only then is zero a value', () => {
  const state = assessAuthorityRequest({
    receivedOn: RECEIVED, today: '2026-12-02', responses: [{ respondedOn: RECEIVED, completeness: 'complete' }],
  });
  assert.equal(state.daysToAnswer, 0);
  assert.equal(state.answeredInTime, true);
});

test('the earliest complete response counts, wherever it sits in the list', () => {
  const state = assessAuthorityRequest({
    receivedOn: RECEIVED, today: '2026-12-21',
    responses: [
      { respondedOn: '2026-12-15', completeness: 'complete' },
      { respondedOn: '2026-12-02', completeness: 'partial' },
      { respondedOn: '2026-12-09', completeness: 'complete' },
    ],
  });
  assert.equal(state.answeredOn, '2026-12-09');
  assert.equal(state.firstResponseOn, '2026-12-02');
  assert.equal(state.answeredInTime, true);
});

test('the deadline across a year boundary is judged correctly', () => {
  const late = assessAuthorityRequest({
    receivedOn: '2026-12-22', today: '2027-02-01', responses: [{ respondedOn: '2027-01-02', completeness: 'complete' }],
  });
  assert.equal(late.dueOn, '2027-01-01');
  assert.equal(late.status, 'answered_late');
  const inTime = assessAuthorityRequest({
    receivedOn: '2026-12-22', today: '2027-02-01', responses: [{ respondedOn: '2027-01-01', completeness: 'complete' }],
  });
  assert.equal(inTime.status, 'answered_in_time');
});

test('negative control: the reference date must be a calendar date', () => {
  assert.equal(codeOf(() => assessAuthorityRequest({ receivedOn: RECEIVED, responses: [], today: undefined })), 'CORRECTIVE_DATE_INVALID');
  assert.equal(codeOf(() => assessAuthorityRequest({ receivedOn: RECEIVED, responses: [], today: '2026-02-30' })), 'CORRECTIVE_DATE_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// Parsing an authority request

const validRequest = () => ({
  receivedOn: '2026-12-01', authorityName: 'Market Surveillance Authority', authorityMemberState: 'DE',
  subjectDescription: 'Technical documentation of the packaging.',
});

test('a valid request parses, and optional fields are null, not empty', () => {
  const parsed = parseAuthorityRequest(validRequest(), OPTIONS);
  assert.equal(parsed.receivedOn, '2026-12-01');
  assert.equal(parsed.requestReference, null);
  assert.equal(parsed.requestReasons, null);
  assert.equal(parsed.authorityLanguages, null);
  assert.equal(parsed.supersedesId, null);
});

test('negative control: a date of receipt in the future is refused', () => {
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), receivedOn: '2026-12-22' }, OPTIONS)), 'CORRECTIVE_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), receivedOn: '2099-01-01' }, OPTIONS)), 'CORRECTIVE_DATE_IN_FUTURE');
});

test('today is not the future', () => {
  assert.equal(parseAuthorityRequest({ ...validRequest(), receivedOn: '2026-12-21' }, OPTIONS).receivedOn, '2026-12-21');
});

test('negative control: the caller cannot send the deadline, the period or a tenant', () => {
  for (const field of ['responseDueOn', 'responsePeriodDays', 'tenantId', 'tenant_id']) {
    assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), [field]: field === 'responsePeriodDays' ? 30 : 'x' }, OPTIONS)), 'CORRECTIVE_FIELD_UNKNOWN', field);
  }
});

test('negative control: required fields and shapes', () => {
  for (const field of ['receivedOn', 'authorityName', 'authorityMemberState', 'subjectDescription']) {
    const body = validRequest();
    delete body[field];
    assert.equal(codeOf(() => parseAuthorityRequest(body, OPTIONS)), 'CORRECTIVE_FIELD_REQUIRED', field);
  }
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), authorityMemberState: 'de' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), authorityMemberState: 'US' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID', 'E6: not a Member State of the Union');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), authorityMemberState: 'DE' }, OPTIONS)), undefined, 'E6: a Member State is accepted');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), authorityMemberState: 'DEU' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), receivedOn: '2026-02-30' }, OPTIONS)), 'CORRECTIVE_DATE_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), receivedOn: 20261201 }, OPTIONS)), 'CORRECTIVE_DATE_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), supersedesId: 'not-a-uuid' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest('text', OPTIONS)), 'REQUEST_BODY_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest(null, OPTIONS)), 'REQUEST_BODY_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest([], OPTIONS)), 'REQUEST_BODY_INVALID');
});

test('authority languages: lower-case codes, no repeats, at least one', () => {
  assert.deepEqual(parseAuthorityRequest({ ...validRequest(), authorityLanguages: ['de', 'en'] }, OPTIONS).authorityLanguages, ['de', 'en']);
  for (const bad of [[], ['DE'], ['d'], ['de', 'de'], 'de', [1], ['deutsch']]) {
    assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), authorityLanguages: bad }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID', JSON.stringify(bad));
  }
});

test('control characters and bidirectional overrides are refused in text', () => {
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), authorityName: 'Auth\u202eority' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
  assert.equal(codeOf(() => parseAuthorityRequest({ ...validRequest(), subjectDescription: 'line\u0000break' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
  // A free-text field may span lines.
  assert.equal(parseAuthorityRequest({ ...validRequest(), subjectDescription: 'line one\r\nline two' }, OPTIONS).subjectDescription, 'line one\nline two');
});

// ---------------------------------------------------------------------------------------------------
// Parsing a response

const validResponse = () => ({ respondedOn: '2026-12-10', completeness: 'complete', deliveryForm: 'electronic', description: 'Technical documentation sent.' });

test('a valid response parses; languages not recorded stay null', () => {
  const parsed = parseAuthorityResponse(validResponse(), OPTIONS);
  assert.equal(parsed.responseLanguages, null);
  assert.equal(parsed.completeness, 'complete');
});

test('negative control: a response dated in the future is refused', () => {
  assert.equal(codeOf(() => parseAuthorityResponse({ ...validResponse(), respondedOn: '2026-12-22' }, OPTIONS)), 'CORRECTIVE_DATE_IN_FUTURE');
});

test('negative control: completeness and delivery form are closed sets, and nothing defaults', () => {
  assert.equal(codeOf(() => parseAuthorityResponse({ ...validResponse(), completeness: 'done' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
  assert.equal(codeOf(() => parseAuthorityResponse({ ...validResponse(), deliveryForm: 'fax' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
  for (const field of ['respondedOn', 'completeness', 'deliveryForm', 'description']) {
    const body = validResponse();
    delete body[field];
    assert.equal(codeOf(() => parseAuthorityResponse(body, OPTIONS)), 'CORRECTIVE_FIELD_REQUIRED', field);
  }
  assert.equal(codeOf(() => parseAuthorityResponse({ ...validResponse(), tenantId: 'x' }, OPTIONS)), 'CORRECTIVE_FIELD_UNKNOWN');
  assert.equal(codeOf(() => parseAuthorityResponse({ ...validResponse(), requestId: 'x' }, OPTIONS)), 'CORRECTIVE_FIELD_UNKNOWN');
});

// ---------------------------------------------------------------------------------------------------
// Parsing a corrective measure and a notification

const validMeasure = () => ({
  nonconformityDescription: 'Recycled content below the required share.', nonconformityIdentifiedOn: '2026-12-10', measureKind: 'withdrawal',
});

test('a valid measure parses; a measure with no date taken has null, not a date and not zero', () => {
  const parsed = parseCorrectiveMeasure(validMeasure(), OPTIONS);
  assert.equal(parsed.takenOn, null);
  assert.equal(parsed.measureKind, 'withdrawal');
  assert.equal(parsed.requirementReference, null);
  assert.equal(parsed.actingOperatorId, null);
});

test('the three measures of Article 15(8) are accepted and nothing else', () => {
  for (const kind of ['bring_into_conformity', 'withdrawal', 'recall']) {
    assert.equal(parseCorrectiveMeasure({ ...validMeasure(), measureKind: kind }, OPTIONS).measureKind, kind);
  }
  assert.equal(codeOf(() => parseCorrectiveMeasure({ ...validMeasure(), measureKind: 'destroy' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
});

test('negative control: a finding or a measure dated in the future is refused', () => {
  assert.equal(codeOf(() => parseCorrectiveMeasure({ ...validMeasure(), nonconformityIdentifiedOn: '2026-12-22' }, OPTIONS)), 'CORRECTIVE_DATE_IN_FUTURE');
  assert.equal(codeOf(() => parseCorrectiveMeasure({ ...validMeasure(), measureTakenOn: '2027-01-05' }, OPTIONS)), 'CORRECTIVE_DATE_IN_FUTURE');
});

test('negative control: a measure taken before the finding is refused; the same day is accepted', () => {
  assert.equal(codeOf(() => parseCorrectiveMeasure({ ...validMeasure(), measureTakenOn: '2026-12-09' }, OPTIONS)), 'CORRECTIVE_PERIOD_INVALID');
  assert.equal(parseCorrectiveMeasure({ ...validMeasure(), measureTakenOn: '2026-12-10' }, OPTIONS).takenOn, '2026-12-10');
});

test('negative control: required fields and unknown fields of a measure', () => {
  for (const field of ['nonconformityDescription', 'nonconformityIdentifiedOn', 'measureKind']) {
    const body = validMeasure();
    delete body[field];
    assert.equal(codeOf(() => parseCorrectiveMeasure(body, OPTIONS)), 'CORRECTIVE_FIELD_REQUIRED', field);
  }
  assert.equal(codeOf(() => parseCorrectiveMeasure({ ...validMeasure(), tenantId: 'x' }, OPTIONS)), 'CORRECTIVE_FIELD_UNKNOWN');
  assert.equal(codeOf(() => parseCorrectiveMeasure({ ...validMeasure(), actingOperatorId: 'x' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
});

const validNotification = () => ({
  authorityMemberState: 'PL', notifiedOn: '2026-12-11', informedOfNonCompliance: true, informedOfMeasures: true,
});

test('a valid notification parses', () => {
  const parsed = parseNotification(validNotification(), OPTIONS);
  assert.equal(parsed.authorityMemberState, 'PL');
  assert.equal(parsed.authorityName, null);
});

test('negative control: both things Article 15(8) says the authority is informed of must be stated, never defaulted', () => {
  for (const field of ['informedOfNonCompliance', 'informedOfMeasures']) {
    const missing = validNotification();
    delete missing[field];
    assert.equal(codeOf(() => parseNotification(missing, OPTIONS)), 'CORRECTIVE_FIELD_REQUIRED', field);
    assert.equal(codeOf(() => parseNotification({ ...validNotification(), [field]: null }, OPTIONS)), 'CORRECTIVE_FIELD_REQUIRED', field);
    for (const coerced of ['false', 'true', 0, 1]) {
      assert.equal(codeOf(() => parseNotification({ ...validNotification(), [field]: coerced }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID', `${field}=${String(coerced)}`);
    }
  }
  // An explicit false is a statement, and it is kept as false.
  assert.equal(parseNotification({ ...validNotification(), informedOfMeasures: false }, OPTIONS).informedOfMeasures, false);
});

test('negative control: a notification in the future, with no Member State or with a lower-case one, is refused', () => {
  assert.equal(codeOf(() => parseNotification({ ...validNotification(), notifiedOn: '2026-12-22' }, OPTIONS)), 'CORRECTIVE_DATE_IN_FUTURE');
  const body = validNotification();
  delete body.authorityMemberState;
  assert.equal(codeOf(() => parseNotification(body, OPTIONS)), 'CORRECTIVE_FIELD_REQUIRED');
  assert.equal(codeOf(() => parseNotification({ ...validNotification(), authorityMemberState: 'pl' }, OPTIONS)), 'CORRECTIVE_FIELD_INVALID');
});

// ---------------------------------------------------------------------------------------------------
// Append-only at the route

test('a rewrite is refused with 405 and a stable code', () => {
  const refusal = rejectCorrectiveRewrite();
  assert.equal(refusal.status, 405);
  assert.equal(refusal.code, 'CORRECTIVE_RECORD_IMMUTABLE');
});
