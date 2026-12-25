// Article 15(8) over every subject of a packaging: a failing result about the packaging on a market, or about a plant and year that made it, calls for a corrective
// measure as a failing result about the packaging does. The released rule version 1.1.0 is the negative control: it reads the packaging results only.
//
// The market and plant rules are synthetic; the two versions of the rule of Article 15(8) are those of the K1 package.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/subject-findings.integration.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { drive, getRun, request, startRunHarness } from './assessment-runs-harness.mjs';

const RECORDED = 'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED';
const k1 = JSON.parse(readFileSync(new URL('../../../docs/examples/ppwr-k1-rule-package-2.json', import.meta.url), 'utf8'));
const released = (version) => k1.rules.find((rule) => rule.ruleId === RECORDED && rule.version === version);
const synthetic = (ruleId, subjectKind, article, input, value, countries = []) => ({
  ruleId, version: '1.0.0', subjectKind, sourceReference: 'Synthetic rule for a test; not a statement of law.',
  legalBasis: { act: 'Regulation (EU) 2025/40', article, paragraph: '1', url: 'https://eur-lex.europa.eu/eli/reg/2025/40/oj' }, publicationDate: '2025-01-22',
  effectiveFrom: '2026-08-12', lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review', requiredEvidence: [], requiredInputs: [input], applicability: { countries },
  checks: [{ id: 'check', input, operator: 'eq', value, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'],
});
const packageOf = (rules, version) => ({ schemaVersion: 'rule-package-2', packageId: 'subject-findings-test', packageVersion: version, issuer: 'test', issuedAt: '2026-12-25T00:00:00.000Z', jurisdiction: 'EU', rules });

let h;
let marketPackaging;
let plantPackaging;
let otherPackaging;
before(async () => {
  h = await startRunHarness('api-subject-findings', { fixtureRule: false });
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: packageOf([
    synthetic('TEST-A9-MARKET', 'packaging_market', 'Article 9', 'subject.countryIsMemberState', false, ['FR']),
    synthetic('TEST-A7-PLANT', 'plant_year', 'Article 7', 'subject.recycledContentDutyReached71', true),
    synthetic('TEST-A25-MARKET', 'packaging_market', 'Article 25', 'subject.countryIsMemberState', false, ['IT']),
    synthetic('TEST-A5-PASSES', 'packaging', 'Article 5', 'packagingType', 'sales'),
    released('1.1.0'),
  ], '1') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  [marketPackaging, plantPackaging, otherPackaging] = (await h.admin('SELECT id FROM packaging WHERE tenant_id=$1 ORDER BY id', [h.tenantId])).rows.map((row) => row.id);
  assert.ok(otherPackaging, 'three packagings');
  for (const [packaging, country] of [[marketPackaging, 'FR'], [otherPackaging, 'IT']]) {
    await h.admin('INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4)', [h.tenantId, packaging, country, h.actorId]);
  }
  await h.admin(`INSERT INTO manufacturing_plants (tenant_id,id,operator_id,plant_code,country_code,recorded_by) VALUES ($1,gen_random_uuid(),$2,'P-1','DE',$3)`, [h.tenantId, h.operators.producer, h.actorId]);
  await h.admin(`INSERT INTO packaging_plant_production (tenant_id,id,packaging_id,plant_code,calendar_year,units_produced,recorded_by) VALUES ($1,gen_random_uuid(),$2,'P-1',2025,1000,$3)`, [h.tenantId, plantPackaging, h.actorId]);
});
after(async () => { await h?.stop(); });

const assess = async (kind = 'full') => {
  const created = await request(h, { kind });
  assert.equal(created.status, 202, JSON.stringify(created.body));
  await drive(h.assessor());
  assert.equal((await getRun(h, created.body.id)).status, 'succeeded');
};
const outcomeOf = async (packaging) => (await h.admin(
  `SELECT a.rule_version, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id
    WHERE a.tenant_id=$1 AND a.status='completed' AND a.subject_kind='packaging' AND a.packaging_id=$2 AND a.rule_id=$3`, [h.tenantId, packaging, RECORDED])).rows[0];
const count = async () => (await h.admin('SELECT count(*)::int AS n FROM assessments WHERE tenant_id=$1', [h.tenantId])).rows[0].n;

test('control: the released version 1.1.0 reads the packaging results only, so a failing market or plant starts nothing', async () => {
  await assess();
  for (const packaging of [marketPackaging, plantPackaging]) assert.deepEqual(await outcomeOf(packaging), { rule_version: '1.1.0', outcome: 'NOT_APPLICABLE' });
});

test('version 2.0.0: a failing market and a failing plant and year call for a measure, in one run; a rule outside Articles 5 to 12 does not', async () => {
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: packageOf([released('2.0.0')], '2') });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  await assess();
  for (const packaging of [marketPackaging, plantPackaging]) assert.deepEqual(await outcomeOf(packaging), { rule_version: '2.0.0', outcome: 'UNKNOWN' });
  assert.deepEqual(await outcomeOf(otherPackaging), { rule_version: '2.0.0', outcome: 'NOT_APPLICABLE' });
  const written = await count();
  await assess('incremental');
  assert.equal(await count(), written, 'a second run over the same data writes nothing');
});

test('a measure answers both, and the verifier, which computes every result itself, refuses none', async () => {
  for (const packaging of [marketPackaging, plantPackaging]) {
    await h.admin(`INSERT INTO corrective_measures (tenant_id,id,packaging_id,nonconformity_description,nonconformity_identified_on,measure_kind,measure_taken_on,recorded_by)
      VALUES ($1,gen_random_uuid(),$2,'found',current_date,'bring_into_conformity',current_date,$3)`, [h.tenantId, packaging, h.actorId]);
  }
  await assess();
  for (const packaging of [marketPackaging, plantPackaging]) assert.equal((await outcomeOf(packaging)).outcome, 'PASS');
  assert.equal((await h.admin("SELECT count(*)::int AS n FROM assessments WHERE tenant_id=$1 AND status='rejected'", [h.tenantId])).rows[0].n, 0);
});
