// The two rules of 2.1.0 that read a finding from the record beside a yes-or-no statement, evaluated by the assessment engine.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { evaluateRuleForPackaging } from '../../../apps/api/src/assessment-service.mjs';
import { validateRulePackage } from '../src/index.mjs';

const pack = validateRulePackage(JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/examples/ppwr-k1-rule-package-2.json', import.meta.url)), 'utf8')));
const run = (ruleId, input) => {
  const r = pack.rules.find((item) => item.ruleId === ruleId && item.version === '1.0.0');
  assert.ok(r, ruleId);
  return evaluateRuleForPackaging({
    assessmentId: 'recorded', input, evidence: [], at: new Date('2031-03-01T12:00:00.000Z'),
    rule: { id: r.ruleId, version: r.version, sourceReference: r.sourceReference, publicationDate: r.publicationDate, effectiveFrom: r.effectiveFrom,
      effectiveTo: r.effectiveTo, status: r.lifecycleStatus, reviewerStatus: r.reviewerStatus, requiredInputs: r.requiredInputs,
      requiredEvidence: r.requiredEvidence, applicability: r.applicability, checks: r.checks },
  }).outcome;
};

test('PPWR-K1-A14-CLAIM-RECORD-NOT-BEYOND-MINIMUM: the record decides, without a file and without a declaration', () => {
  const figures = (comparable, notBeyond) => ({ 'derived.environmentalClaimsComparableCount': comparable, 'derived.environmentalClaimsRecordNotBeyondMinimumCount': notBeyond });
  const id = 'PPWR-K1-A14-CLAIM-RECORD-NOT-BEYOND-MINIMUM';
  assert.equal(run(id, figures(1, 1)), 'FAIL');
  assert.equal(run(id, figures(1, 0)), 'PASS');
  assert.equal(run(id, figures(1, null)), 'UNKNOWN');
  assert.equal(run(id, figures(0, 0)), 'NOT_APPLICABLE');
});

test('PPWR-ART55-2-INFORMATION-RECORDED-NOT-PROVIDED: an item recorded as not provided fails whatever the statement says', () => {
  const id = 'PPWR-ART55-2-INFORMATION-RECORDED-NOT-PROVIDED';
  assert.equal(run(id, { 'derived.eprEndUserInformationNotProvidedCount': 2, 'derived.endUserInformationUpToDateStated': true }), 'FAIL');
  assert.equal(run(id, { 'derived.eprEndUserInformationNotProvidedCount': 0 }), 'NOT_APPLICABLE');
  assert.notEqual(run(id, {}), 'PASS');
});
