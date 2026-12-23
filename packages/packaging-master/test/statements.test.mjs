import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PACKAGING_STATEMENT_KINDS, STATEMENT_INPUTS, computeDeclarationAfterChange, computeDocumentationWithExclusions, computeInnovativeNotification, computeStatementInputs,
} from '../src/statements.mjs';

const AT = new Date('2030-06-01T00:00:00.000Z');

test('every statement kind has exactly one input name', () => {
  assert.deepEqual(Object.keys(STATEMENT_INPUTS).sort(), [...PACKAGING_STATEMENT_KINDS].sort());
  assert.equal(new Set(Object.values(STATEMENT_INPUTS)).size, PACKAGING_STATEMENT_KINDS.length);
});

test('a missing statement is null, a stated false is false, a correction replaces its predecessor, a future statement is not yet read', () => {
  const kind = 'art_15_7_information_clear_legible_not_confusable';
  const input = STATEMENT_INPUTS[kind];
  assert.equal(computeStatementInputs({ at: AT })[input], null);
  assert.equal(computeStatementInputs({ facts: [{ id: 'a', statementKind: kind, statementValue: true, statedOn: '2030-01-01' }], at: AT })[input], true);
  assert.equal(computeStatementInputs({ facts: [{ id: 'a', statementKind: kind, statementValue: false, statedOn: '2030-01-01' }], at: AT })[input], false);
  const corrected = [
    { id: 'a', statementKind: kind, statementValue: false, statedOn: '2030-01-01' },
    { id: 'b', supersedesId: 'a', statementKind: kind, statementValue: true, statedOn: '2030-02-01' },
  ];
  assert.equal(computeStatementInputs({ facts: corrected, at: AT })[input], true);
  assert.equal(computeStatementInputs({ facts: [{ id: 'a', statementKind: kind, statementValue: true, statedOn: '2031-01-01' }], at: AT })[input], null, 'a statement dated after the assessment day is not read');
  assert.equal(computeStatementInputs({ facts: [{ id: 'a', statementKind: kind, statementValue: 'yes', statedOn: '2030-01-01' }], at: AT })[input], null, 'a value that is not a boolean is not a statement');
});

test('Annex VII: a justified exclusion removes an element from the missing ones, an unjustified one does not, no documentation stays unknown', () => {
  const base = { complete: false, missing: ['risk_analysis', 'test_reports'] };
  const none = computeDocumentationWithExclusions({ base, at: AT });
  assert.deepEqual(none.missing, ['risk_analysis', 'test_reports']);
  assert.equal(none.complete, null, 'review R1 W9: a missing element without an exclusion is a gap, never a failure');
  const one = computeDocumentationWithExclusions({ base, exclusions: [{ id: 'x', element: 'test_reports', justification: 'No test applies to this format.', statedOn: '2030-01-01' }], at: AT });
  assert.deepEqual(one.missing, ['risk_analysis']);
  assert.deepEqual(one.excluded, ['test_reports']);
  const both = computeDocumentationWithExclusions({
    base, exclusions: [
      { id: 'x', element: 'test_reports', justification: 'n/a for this format', statedOn: '2030-01-01' },
      { id: 'y', element: 'risk_analysis', justification: 'n/a for this format', statedOn: '2030-01-01' },
    ], at: AT,
  });
  assert.equal(both.complete, true);
  const blank = computeDocumentationWithExclusions({ base, exclusions: [{ id: 'x', element: 'risk_analysis', justification: '   ', statedOn: '2030-01-01' }], at: AT });
  assert.deepEqual(blank.missing, ['risk_analysis', 'test_reports'], 'an exclusion without a reason is ignored');
  assert.equal(computeDocumentationWithExclusions({ base: { complete: null, missing: null }, exclusions: [], at: AT }).complete, null);
  assert.equal(computeDocumentationWithExclusions({ at: AT }).complete, null);
});

test('Article 6(10): the end of the period is the end of the fifth calendar year after the placing year; notification must precede placing', () => {
  const row = (extra) => ({ id: 'n', statedOn: '2030-01-02', ...extra });
  const none = computeInnovativeNotification({ at: AT });
  assert.equal(none.count, 0);
  assert.equal(none.periodEnd, null);
  const ok = computeInnovativeNotification({ notifications: [row({ placedOnMarketOn: '2030-03-10', notifiedOn: '2030-02-01', timelineIncluded: true })], at: AT });
  assert.deepEqual(ok, { count: 1, notifiedBeforePlacing: true, timelineIncluded: true, periodEnd: '2035-12-31', withinPeriod: true });
  const late = computeInnovativeNotification({ notifications: [row({ placedOnMarketOn: '2030-03-10', notifiedOn: '2030-03-10', timelineIncluded: false })], at: AT });
  assert.equal(late.notifiedBeforePlacing, false, 'notified on the placing day is not "before"');
  assert.equal(late.timelineIncluded, false);
  const unknown = computeInnovativeNotification({ notifications: [row({ placedOnMarketOn: null, notifiedOn: '2030-02-01' })], at: AT });
  assert.equal(unknown.notifiedBeforePlacing, null);
  assert.equal(unknown.periodEnd, null);
  assert.equal(unknown.withinPeriod, null);
  assert.equal(unknown.timelineIncluded, null);
  const over = computeInnovativeNotification({ notifications: [row({ placedOnMarketOn: '2030-12-31', notifiedOn: '2030-01-01', timelineIncluded: true })], at: new Date('2036-01-01T00:00:00Z') });
  assert.equal(over.periodEnd, '2035-12-31');
  assert.equal(over.withinPeriod, false, 'the day after the period ends');
  assert.equal(computeInnovativeNotification({ notifications: [row({ placedOnMarketOn: '2030-12-31', notifiedOn: '2030-01-01', timelineIncluded: true })], at: new Date('2035-12-31T00:00:00Z') }).withinPeriod, true, 'the last day of the period');
});

test('Article 39(2): a declaration older than the latest change that requires a re-assessment', () => {
  const change = (extra) => ({ id: 'c', reassessmentRequired: true, changedAt: '2030-03-01', ...extra });
  assert.equal(computeDeclarationAfterChange({ changes: [], issuedOn: ['2030-01-01'] }), null, 'no change requiring re-assessment');
  assert.equal(computeDeclarationAfterChange({ changes: [change()], issuedOn: [] }), null, 'no dated declaration');
  assert.equal(computeDeclarationAfterChange({ changes: [change()], issuedOn: ['2030-02-01'] }), false);
  assert.equal(computeDeclarationAfterChange({ changes: [change()], issuedOn: ['2030-03-01'] }), true, 'same day counts as after');
  assert.equal(computeDeclarationAfterChange({ changes: [change()], issuedOn: ['2030-02-01', '2030-04-01'] }), true, 'the latest declaration counts');
  assert.equal(computeDeclarationAfterChange({ changes: [change({ reassessmentRequired: false })], issuedOn: ['2030-02-01'] }), null);
  assert.equal(computeDeclarationAfterChange({ changes: [change({ changedAt: null })], issuedOn: ['2030-02-01'] }), null, 'a change with no date cannot be compared');
});

import { computeEprRegistrationChanges, computeOrderedMeasures } from '../src/statements.mjs';

test('Articles 58(4) and 60(3): an ordered measure is judged against the deadline the authority set, never against a number of days', () => {
  const m = (extra) => ({ id: 'm', authorityOrderBasis: 'article_58_non_compliance', authorityDeadlineOn: '2030-06-30', measureTakenOn: null, ...extra });
  const at = new Date('2030-06-01T00:00:00Z');
  assert.deepEqual(computeOrderedMeasures({ basis: 'article_58_non_compliance', at }), { count: 0, inTime: null });
  assert.deepEqual(computeOrderedMeasures({ measures: [m({})], basis: 'article_60_risk_although_compliant', at }), { count: 0, inTime: null }, 'the other basis is not read');
  assert.equal(computeOrderedMeasures({ measures: [m({})], basis: 'article_58_non_compliance', at }).inTime, null, 'not taken, not yet due');
  assert.equal(computeOrderedMeasures({ measures: [m({})], basis: 'article_58_non_compliance', at: new Date('2030-07-01T00:00:00Z') }).inTime, false, 'not taken after the deadline');
  assert.equal(computeOrderedMeasures({ measures: [m({ measureTakenOn: '2030-05-20' })], basis: 'article_58_non_compliance', at }).inTime, true);
  assert.equal(computeOrderedMeasures({ measures: [m({ measureTakenOn: '2030-06-30' })], basis: 'article_58_non_compliance', at }).inTime, true, 'on the deadline day');
  assert.equal(computeOrderedMeasures({ measures: [m({ measureTakenOn: '2030-07-02' })], basis: 'article_58_non_compliance', at: new Date('2030-08-01T00:00:00Z') }).inTime, false, 'taken after the deadline');
  assert.equal(computeOrderedMeasures({ measures: [m({ authorityDeadlineOn: null, measureTakenOn: '2030-05-20' })], basis: 'article_58_non_compliance', at }).inTime, null, 'no deadline stated');
  assert.equal(computeOrderedMeasures({ measures: [m({ id: 'a', measureTakenOn: '2030-05-20' }), m({ id: 'b' })], basis: 'article_58_non_compliance', at: new Date('2030-07-01T00:00:00Z') }).inTime, false, 'one late measure is enough');
  assert.equal(computeOrderedMeasures({ measures: [m({ id: 'a', measureTakenOn: '2030-05-20' }), m({ id: 'b', supersedesId: 'a', measureTakenOn: '2030-07-05' })], basis: 'article_58_non_compliance', at: new Date('2030-08-01T00:00:00Z') }).inTime, false, 'a correction replaces its predecessor');
});

test('Article 44(12): a stated change needs a notification dated on or after it, only in the States where the packaging is sold, and never FAIL', () => {
  const c = (extra) => ({ id: 'c1', operatorId: 'p', countryCode: 'DE', changedOn: '2030-03-01', notifiedOn: '2030-03-02', ...extra });
  const at = new Date('2030-06-01T00:00:00Z');
  const de = ['DE'];
  assert.deepEqual(computeEprRegistrationChanges({ at }), { count: 0, notified: null });
  assert.deepEqual(computeEprRegistrationChanges({ changes: [c({})], marketCountries: ['PL'], at }), { count: 0, notified: null }, 'a change in DE does not concern a packaging sold only in PL');
  assert.deepEqual(computeEprRegistrationChanges({ changes: [c({})], marketCountries: null, at }), { count: null, notified: null }, 'markets unknown: unresolved, not a count of zero');
  assert.deepEqual(computeEprRegistrationChanges({ changes: [c({})], marketCountries: de, at }), { count: 1, notified: true });
  assert.equal(computeEprRegistrationChanges({ changes: [c({ notifiedOn: '2030-03-01' })], marketCountries: de, at }).notified, true, 'same day');
  assert.equal(computeEprRegistrationChanges({ changes: [c({ notifiedOn: null })], marketCountries: de, at }).notified, null, 'not yet notified');
  assert.equal(computeEprRegistrationChanges({ changes: [c({ notifiedOn: '2030-02-01' })], marketCountries: de, at }).notified, null, 'a notification before the change is not an answer, and never a FAIL');
  assert.equal(computeEprRegistrationChanges({ changes: [c({})], marketCountries: de, at: new Date('2030-03-01T00:00:00Z') }).notified, null, 'notified in the future of the assessment day');
  assert.equal(computeEprRegistrationChanges({ changes: [c({ changedOn: '2031-01-01' })], marketCountries: de, at }).count, 0, 'a change after the assessment day is not read yet');
  assert.equal(computeEprRegistrationChanges({ changes: [c({}), c({ id: 'c2', countryCode: 'FR', notifiedOn: null })], marketCountries: ['DE', 'FR'], at }).notified, null, 'one open change is enough');
  assert.equal(computeEprRegistrationChanges({ changes: [c({ id: 'c3', supersedesId: 'c1', notifiedOn: null }), c({})], marketCountries: de, at }).notified, null, 'a correction replaces the row it names');
});
