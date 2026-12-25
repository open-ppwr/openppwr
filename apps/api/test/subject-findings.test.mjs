import assert from 'node:assert/strict';
import test from 'node:test';
import { computeFailingFindings } from '../../../packages/packaging-master/src/index.mjs';
import { packagingsOfPlantFinding } from '../src/subject-findings.mjs';

const rule = { requiredInputs: ['subject.recycledContentAverage71A'], checks: [{ value: 30 }] };
const group = (categoryPoint, annexIICategory, averageValue, packagingIds) => ({ categoryPoint, annexIICategory, averageValue, packagingIds });

test('a shortfall of a plant and year is about the packagings of the category and group below the minimum, and of no recorded group', () => {
  const entry = { packagingIds: ['LOW', 'HIGH', 'NONE', 'OTHER'], groups: [group('a', '1', 10, ['LOW']), group('a', '2', 40, ['HIGH']), group('a', null, null, ['NONE']), group('d', '1', 0, ['OTHER'])] };
  assert.deepEqual(packagingsOfPlantFinding(rule, entry), ['LOW', 'NONE']);
});

test('where no group alone is below the minimum, every packaging of the category is named; a rule that names no category takes the plant', () => {
  const entry = { packagingIds: ['ONE', 'TWO', 'OTHER'], groups: [group('a', '1', 31, ['ONE']), group('a', '2', 32, ['TWO']), group('d', '1', 0, ['OTHER'])] };
  assert.deepEqual(packagingsOfPlantFinding(rule, entry), ['ONE', 'TWO']);
  assert.deepEqual(packagingsOfPlantFinding({ requiredInputs: ['subject.other'] }, entry), entry.packagingIds);
});

test('a pass on one market does not end the finding on another', () => {
  const result = (subjectKey, outcome, day) => ({ ruleId: 'R', subjectKey, outcome, evaluatedAt: new Date(`${day}T00:00:00Z`), legalArticle: 'Article 9' });
  const rows = [result('market:FR', 'FAIL', '2030-01-01'), result('market:DE', 'PASS', '2030-02-01')];
  assert.deepEqual(computeFailingFindings({ results: rows }).map((finding) => [finding.ruleId, finding.subjectKey, finding.failingSince]), [['R', 'market:FR', '2030-01-01']]);
  assert.deepEqual(computeFailingFindings({ results: rows.map(({ subjectKey, ...row }) => row) }), []);
});
