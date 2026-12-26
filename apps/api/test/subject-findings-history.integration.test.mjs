// The history a run over some packagings reads for the findings about their markets and plants (subject-findings.mjs): the same
// results as a read of the whole history of the tenant, from the rows of those packagings only. The assessor reads it chunk by chunk
// and the verifier computes every chunk again; the run over all packagings (no restriction) is the reference.
//
// The bound is a number of rows, not a time: it does not depend on the machine.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/subject-findings-history.integration.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { authenticateToken, withTenantTransaction } from '@openppwr/database';
import { loadRulesInForce, runAssessments } from '../src/assessment-service.mjs';
import { loadSubjectFindings } from '../src/subject-findings.mjs';
import { drive, getRun, request, startRunHarness } from './assessment-runs-harness.mjs';

const RECORDED = 'PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED';
const k1 = JSON.parse(readFileSync(new URL('../../../docs/examples/ppwr-k1-rule-package-2.json', import.meta.url), 'utf8'));
const synthetic = (ruleId, subjectKind, article, input, value, countries = []) => ({
  ruleId, version: '1.0.0', subjectKind, sourceReference: 'Synthetic rule for a test; not a statement of law.',
  legalBasis: { act: 'Regulation (EU) 2025/40', article, paragraph: '1', url: 'https://eur-lex.europa.eu/eli/reg/2025/40/oj' }, publicationDate: '2025-01-22',
  effectiveFrom: '2026-08-12', lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review', requiredEvidence: [], requiredInputs: [input], applicability: { countries },
  checks: [{ id: 'check', input, operator: 'eq', value, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'],
});

let h;
let ids;
before(async () => {
  h = await startRunHarness('api-subject-findings-history', { fixtureRule: false });
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: { schemaVersion: 'rule-package-2', packageId: 'subject-findings-history-test', packageVersion: '1', issuer: 'test', issuedAt: '2026-12-25T00:00:00.000Z', jurisdiction: 'EU', rules: [
    synthetic('TEST-A9-MARKET', 'packaging_market', 'Article 9', 'subject.countryIsMemberState', false, ['FR']),
    synthetic('TEST-A25-MARKET', 'packaging_market', 'Article 25', 'subject.countryIsMemberState', false, ['IT']),
    synthetic('TEST-A7-PLANT', 'plant_year', 'Article 7', 'subject.recycledContentDutyReached71', true),
    k1.rules.find((rule) => rule.ruleId === RECORDED && rule.version === '2.0.0'),
  ] } });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
  ids = (await h.admin('SELECT id FROM packaging WHERE tenant_id=$1 ORDER BY id', [h.tenantId])).rows.map((row) => row.id);
  for (const [packaging, country] of [[ids[0], 'FR'], [ids[0], 'IT'], [ids[1], 'IT'], [ids[2], 'FR']]) {
    await h.admin('INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4)', [h.tenantId, packaging, country, h.actorId]);
  }
  for (const [plant, packaging] of [['P-1', ids[0]], ['P-1', ids[1]], ['P-2', ids[2]]]) {
    await h.admin(`INSERT INTO manufacturing_plants (tenant_id,id,operator_id,plant_code,country_code,recorded_by) SELECT $1,gen_random_uuid(),$2,$3::text,'DE',$4
      WHERE NOT EXISTS (SELECT 1 FROM manufacturing_plants WHERE tenant_id=$1 AND plant_code=$3::text)`, [h.tenantId, h.operators.producer, plant, h.actorId]);
    await h.admin(`INSERT INTO packaging_plant_production (tenant_id,id,packaging_id,plant_code,calendar_year,units_produced,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,2025,1000,$4)`, [h.tenantId, packaging, plant, h.actorId]);
  }
  // Three background runs, one packaging per chunk: the verifier computes each chunk again and ends a run only when it agrees.
  for (let pass = 0; pass < 3; pass += 1) {
    const created = await request(h, { kind: 'full' });
    assert.equal(created.status, 202, JSON.stringify(created.body));
    await drive(h.assessor({ chunkSize: 1 }));
    assert.equal((await getRun(h, created.body.id)).status, 'succeeded');
  }
});
after(async () => { await h?.stop(); });

const AT = new Date(Date.now() + 3_600_000);
// The findings of the packagings named, read for `scope` (null: the whole history), and the number of history rows that read.
const read = (scope, packagings, persist) => withTenantTransaction(h.pool, { tenantId: h.tenantId, actorId: h.actorId }, async (client) => {
  const at = AT;
  let rowsRead = 0;
  const counting = { query: async (sql, values) => { const result = await client.query(sql, values); if (String(sql).includes('legal_article')) rowsRead += result.rowCount; return result; } };
  const findings = await loadSubjectFindings(counting, h.tenantId, { rules: await loadRulesInForce(client, at), at, persist, packagingIds: scope, evaluate: () => 'FAIL' });
  const results = packagings.map((packagingId) => findings.resultsFor({
    packagingId, input: { packagingId, markets: ['FR', 'IT'] }, judgedAt: at, evidence: () => [],
  }));
  return { results, rowsRead };
}, { deadline: 'extended' });

test('a restricted read gives the same findings as the read of the whole history, for every chunk, in a run and in a recomputation', async () => {
  for (const persist of [true, false]) {
    for (const scope of [[ids[0]], [ids[1]], [ids[2]], [ids[0], ids[2]], ids]) {
      const restricted = await read(scope, scope, persist);
      const whole = await read(null, scope, persist);
      assert.deepEqual(restricted.results, whole.results, `${persist} ${scope}`);
    }
  }
  // Control: the history that is compared holds several runs of both kinds, so the comparison can fail.
  const [first] = (await read(null, [ids[0]], true)).results;
  for (const kind of ['market:', 'plant:']) assert.ok(first.filter((row) => row.subjectKey.startsWith(kind) && row.evaluatedAt < AT).length >= 3, kind);
});

test('a restricted read takes from the database only the history of its packagings and of their plants', async () => {
  const own = (await h.admin(
    `SELECT count(*)::int AS n FROM assessments WHERE tenant_id=$1 AND status IN ('completed','superseded')
        AND ((subject_kind='packaging_market' AND packaging_id=$2) OR (subject_kind='plant_year' AND subject->>'plantCode'='P-2'))`, [h.tenantId, ids[2]])).rows[0].n;
  const all = (await h.admin(`SELECT count(*)::int AS n FROM assessments WHERE tenant_id=$1 AND status IN ('completed','superseded') AND subject_kind IN ('packaging_market','plant_year')`, [h.tenantId])).rows[0].n;
  assert.equal((await read([ids[2]], [ids[2]], true)).rowsRead, own);
  assert.equal((await read(null, [ids[2]], true)).rowsRead, all);
  assert.ok(own > 0 && own < all / 2, `${own} of ${all}`);
});

test('the chunked runs dated the findings as a run over all packagings does', async () => {
  const dated = async () => (await h.admin(
    `SELECT a.packaging_id, r.outcome, (SELECT jsonb_object_agg(key, value) FROM jsonb_each(a.input_snapshot) WHERE key LIKE 'derived.correctiveMeasure%') AS inputs
       FROM assessments a JOIN assessment_results r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id
      WHERE a.tenant_id=$1 AND a.status='completed' AND a.subject_kind='packaging' AND a.rule_id=$2
        AND NOT EXISTS (SELECT 1 FROM assessments n WHERE n.tenant_id=a.tenant_id AND n.supersedes_id=a.id)
      ORDER BY a.packaging_id, a.evaluated_at DESC`, [h.tenantId, RECORDED])).rows.filter((row, index, rows) => row.packaging_id !== rows[index - 1]?.packaging_id);
  const chunked = await dated();
  assert.equal(chunked.length, ids.length);
  assert.ok(chunked.every((row) => row.inputs && Object.keys(row.inputs).length), JSON.stringify(chunked));
  const { token } = h.identities.compliance_manager;
  await runAssessments(h.pool, await authenticateToken(h.pool, token));
  assert.deepEqual(await dated(), chunked);
});
