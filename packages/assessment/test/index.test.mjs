import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateAssessment, createGaps, assignGap, addRemediationEvidence } from '../src/index.mjs';

const rule = {
  id: 'OPENPPWR-DEMO-MATERIAL-001',
  version: '1.0.0',
  sourceReference: 'Demonstration rule — not legal advice',
  publicationDate: '2026-01-01',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  status: 'draft',
  reviewerStatus: 'engineering_review',
  requiredInputs: ['country', 'packagingType', 'recycledContentPercent'],
  requiredEvidence: ['RECYCLED_CONTENT_DECLARATION'],
  applicability: { countries: ['DE', 'PL'], packagingTypes: ['sales'] },
  checks: [{ id: 'minimum-recycled-content', input: 'recycledContentPercent', operator: 'gte', value: 30, explanationKey: 'assessment.minimumRecycledContent' }],
};

const evidence = [{ id: 'ACME-EVD-001', type: 'RECYCLED_CONTENT_DECLARATION', status: 'accepted', scanStatus: 'clean', expired: false }];

test('produces PASS with exact rule/evidence references', () => {
  const result = evaluateAssessment({ assessmentId: 'A-1', rule, input: { country: 'PL', packagingType: 'sales', recycledContentPercent: 35 }, evidence, at: '2026-07-28' });
  assert.equal(result.outcome, 'PASS');
  assert.equal(result.ruleVersion, '1.0.0');
  assert.deepEqual(result.evidenceIds, ['ACME-EVD-001']);
});

test('produces FAIL, UNKNOWN and NOT_APPLICABLE without hard-coded success', () => {
  assert.equal(evaluateAssessment({ assessmentId: 'A-2', rule, input: { country: 'PL', packagingType: 'sales', recycledContentPercent: 10 }, evidence, at: '2026-07-28' }).outcome, 'FAIL');
  assert.equal(evaluateAssessment({ assessmentId: 'A-3', rule, input: { country: 'PL', packagingType: 'sales' }, evidence: [], at: '2026-07-28' }).outcome, 'UNKNOWN');
  assert.equal(evaluateAssessment({ assessmentId: 'A-4', rule, input: { country: 'FR', packagingType: 'sales', recycledContentPercent: 35 }, evidence, at: '2026-07-28' }).outcome, 'NOT_APPLICABLE');
});

test('creates deterministic gaps and preserves remediation history', () => {
  const assessment = evaluateAssessment({ assessmentId: 'A-5', rule, input: { country: 'PL', packagingType: 'sales', recycledContentPercent: 10 }, evidence, at: '2026-07-28' });
  const [gap] = createGaps(assessment);
  assert.equal(gap.status, 'open');
  const assigned = assignGap(gap, { ownerId: 'ACME-USER-001', actorId: 'ACME-USER-002', at: '2026-07-28T10:00:00.000Z' });
  const remediated = addRemediationEvidence(assigned, { evidenceId: 'ACME-EVD-002', actorId: 'ACME-USER-001', at: '2026-07-29T10:00:00.000Z' });
  assert.equal(remediated.status, 'remediated');
  assert.equal(remediated.history.length, 2);
  assert.deepEqual(remediated.remediationEvidenceIds, ['ACME-EVD-002']);
});

// ---------------------------------------------------------------------------------------------------
// Markets (OPP-P2-003): the scope test is an intersection of sets, not a comparison of one scalar.
//
// The rule above applies in DE and PL. The semantics are a decision of the owner
// (D-AI-84): a rule applies when ANY market of the packaging is in scope, and NOT_APPLICABLE means none is.

const AT = '2026-07-28';
const inputFor = (extra) => ({ country: 'PL', packagingType: 'sales', recycledContentPercent: 35, ...extra });
const run = (input, id = 'A-M') => evaluateAssessment({ assessmentId: id, rule, input, evidence, at: AT });
// Everything the verdict consists of except the snapshot, which legitimately differs by the `markets` field.
const verdict = ({ inputSnapshot: _snapshot, ...rest }) => rest;

test('backward compatibility: a one-element markets gives the result the scalar country gave, in every outcome', () => {
  const scenarios = [
    ['PASS', { country: 'PL' }],
    ['PASS', { country: 'DE' }],
    ['FAIL', { country: 'PL', recycledContentPercent: 10 }],
    ['NOT_APPLICABLE', { country: 'FR' }],
    ['NOT_APPLICABLE', { country: 'PL', packagingType: 'transport' }],
  ];
  for (const [expected, overrides] of scenarios) {
    const scalar = run(inputFor(overrides));
    const set = run(inputFor({ ...overrides, markets: [overrides.country] }));
    assert.equal(scalar.outcome, expected, JSON.stringify(overrides));
    assert.deepEqual(verdict(set), verdict(scalar), `markets=[${overrides.country}] must not change the verdict`);
  }
  assert.equal(run({ country: 'PL', packagingType: 'sales' }, 'A-U1').outcome, 'UNKNOWN');
  assert.deepEqual(verdict(run({ country: 'PL', packagingType: 'sales', markets: ['PL'] }, 'A-U1')), verdict(run({ country: 'PL', packagingType: 'sales' }, 'A-U1')));
});

test('backward compatibility: a snapshot frozen before markets existed reproduces its stored result byte for byte', () => {
  // Written by hand in the shape stored in a dossier of 1.0.x, not produced by this engine, so a change of the
  // engine cannot move the expectation with it. The snapshot has `country` and no `markets` field at all.
  const frozen = (outcome, snapshot, trace, extra = {}) => ({
    id: `FROZEN-${outcome}`, outcome, ruleId: 'OPENPPWR-DEMO-MATERIAL-001', ruleVersion: '1.0.0', inputSnapshot: snapshot,
    evidenceIds: [], trace, missingInputs: [], missingEvidence: [], evaluatedAt: '2026-07-28T00:00:00.000Z', ...extra,
  });
  const cases = [
    frozen('PASS', { country: 'PL', packagingType: 'sales', recycledContentPercent: 35 },
      [{ checkId: 'minimum-recycled-content', explanationKey: 'assessment.minimumRecycledContent', actual: 35, operator: 'gte', expected: 30, passed: true }],
      { evidenceIds: ['ACME-EVD-001'] }),
    frozen('FAIL', { country: 'DE', packagingType: 'sales', recycledContentPercent: 10 },
      [{ checkId: 'minimum-recycled-content', explanationKey: 'assessment.minimumRecycledContent', actual: 10, operator: 'gte', expected: 30, passed: false }],
      { evidenceIds: ['ACME-EVD-001'] }),
    frozen('NOT_APPLICABLE', { country: 'FR', packagingType: 'sales', recycledContentPercent: 35 }, [{ code: 'country_out_of_scope', passed: true }]),
    frozen('NOT_APPLICABLE', { country: 'PL', packagingType: 'grouped', recycledContentPercent: 35 }, [{ code: 'packaging_type_out_of_scope', passed: true }]),
  ];
  for (const stored of cases) {
    assert.equal('markets' in stored.inputSnapshot, false, 'the fixture must be a pre-markets snapshot');
    const replayed = evaluateAssessment({ assessmentId: stored.id, rule, input: stored.inputSnapshot, evidence, at: '2026-07-28T00:00:00.000Z' });
    assert.deepEqual(replayed, stored, `replaying the frozen ${stored.outcome} snapshot must reproduce the stored result`);
  }
  const missing = frozen('UNKNOWN', { country: 'PL', packagingType: 'sales' },
    [{ code: 'required_input_missing', field: 'recycledContentPercent', passed: false }, { code: 'required_evidence_missing', evidenceType: 'RECYCLED_CONTENT_DECLARATION', passed: false }],
    { missingInputs: ['recycledContentPercent'], missingEvidence: ['RECYCLED_CONTENT_DECLARATION'] });
  assert.deepEqual(evaluateAssessment({ assessmentId: missing.id, rule, input: missing.inputSnapshot, evidence: [], at: '2026-07-28T00:00:00.000Z' }), missing);
});

test('any market inside the rule scope makes the rule apply', () => {
  const both = run(inputFor({ country: 'FR', markets: ['FR', 'PL'] }));
  assert.equal(both.outcome, 'PASS', 'main market FR is outside the rule, PL is inside');
  assert.equal(run(inputFor({ country: 'FR', markets: ['FR', 'PL'], recycledContentPercent: 10 })).outcome, 'FAIL', 'an applicable rule is evaluated, not waved through');
  assert.equal(run(inputFor({ country: 'PL', markets: ['PL', 'FR', 'CH'] })).outcome, 'PASS');
  assert.equal(run(inputFor({ country: 'DE', markets: ['DE', 'PL'] })).outcome, 'PASS');
});

test('NOT_APPLICABLE only when no market is inside the rule scope', () => {
  const result = run(inputFor({ country: 'FR', markets: ['FR', 'CH', 'IT'] }));
  assert.equal(result.outcome, 'NOT_APPLICABLE');
  assert.deepEqual(result.trace, [{ code: 'country_out_of_scope', passed: true }]);
  // Negative control for the case above: removing nothing but one market that IS in scope flips the verdict.
  assert.equal(run(inputFor({ country: 'FR', markets: ['FR', 'CH', 'IT', 'DE'] })).outcome, 'PASS');
  // And the scope test still depends on the rule: a rule limited to DE ignores a PL-only packaging.
  const germanOnly = { ...rule, applicability: { countries: ['DE'], packagingTypes: ['sales'] } };
  assert.equal(evaluateAssessment({ assessmentId: 'A-DE', rule: germanOnly, input: inputFor({ markets: ['PL'] }), evidence, at: AT }).outcome, 'NOT_APPLICABLE');
  assert.equal(evaluateAssessment({ assessmentId: 'A-DE', rule: germanOnly, input: inputFor({ markets: ['PL', 'DE'] }), evidence, at: AT }).outcome, 'PASS');
});

test('a rule with no country list applies whatever the markets are', () => {
  const unrestricted = { ...rule, applicability: { countries: [], packagingTypes: ['sales'] } };
  for (const markets of [undefined, [], ['FR'], ['FR', 'CH']]) {
    assert.equal(evaluateAssessment({ assessmentId: 'A-ALL', rule: unrestricted, input: inputFor({ country: 'FR', markets }), evidence, at: AT }).outcome, 'PASS', JSON.stringify(markets));
  }
});

test('the main market counts even when markets omits it, and an empty markets list falls back to it', () => {
  assert.equal(run(inputFor({ country: 'PL', markets: ['FR'] })).outcome, 'PASS', 'country is the main market by definition');
  assert.equal(run(inputFor({ country: 'PL', markets: [] })).outcome, 'PASS');
  assert.equal(run(inputFor({ country: 'FR', markets: [] })).outcome, 'NOT_APPLICABLE');
  assert.equal(run({ packagingType: 'sales', recycledContentPercent: 35, markets: [] }).outcome, 'NOT_APPLICABLE', 'no market at all is in no scope');
  // The demo rule also lists `country` among its required inputs, so with markets alone the verdict is UNKNOWN for
  // that missing input. What matters here is that the scope test passed: it is not NOT_APPLICABLE.
  const marketsOnly = run({ packagingType: 'sales', recycledContentPercent: 35, markets: ['DE'] });
  assert.equal(marketsOnly.outcome, 'UNKNOWN', 'markets alone is enough for the scope test');
  assert.deepEqual(marketsOnly.missingInputs, ['country']);
});

test('the snapshot keeps the markets that decided the verdict', () => {
  const result = run(inputFor({ country: 'FR', markets: ['FR', 'PL'] }));
  assert.deepEqual(result.inputSnapshot.markets, ['FR', 'PL']);
});

test('negative control: a malformed markets value is refused, not ignored', () => {
  for (const markets of ['PL', { 0: 'PL' }, [1], ['PL', null], 42]) {
    assert.throws(() => run(inputFor({ country: 'FR', markets })), (error) => error.code === 'INPUT_MARKETS_INVALID', JSON.stringify(markets));
  }
  // null is "absent", as it is for every other input.
  assert.equal(run(inputFor({ country: 'PL', markets: null })).outcome, 'PASS');
});
