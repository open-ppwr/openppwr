// R2b-02: what the recomputation in the freeze costs. Two shapes, measured and printed (lines starting "TIMING"): 32 packagings x the
// whole K1 package, and 1 000 packagings x 4 rules. The limits asserted are the budget the freeze transaction is sized for.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/freeze-recomputation-timing.integration.test.mjs

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { withTenantTransaction } from '@openppwr/database';
import { createVerifiedContext } from '../src/app.mjs';
import { staleAgainstRecomputation } from '../src/dossier-service.mjs';
import { startHarness } from './bulk-harness.mjs';
import { runAssessment, startTestAssessor } from './v2-client.mjs';

let h;
let assessor;
const json = { 'content-type': 'application/json' };
before(async () => { delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE; h = await startHarness('api-freeze-timing'); assessor = startTestAssessor(h.database); });
after(async () => { await assessor?.stop(); await h?.stop(); });
const sql = (text, values = []) => h.admin(text, values);
const timed = async (fn) => { const t = Date.now(); const value = await fn(); return { ms: Date.now() - t, value }; };

async function measure(label, expectedPackaging) {
  const identity = await createVerifiedContext(h.pool, h.identities.compliance_manager.token);
  const run = await timed(() => runAssessment(h.client, assessor));
  assert.equal(run.value.status, 201, JSON.stringify(run.value.body).slice(0, 300));
  const recompute = await timed(() => withTenantTransaction(h.pool, identity, (client) => staleAgainstRecomputation(client, identity, { at: new Date() }), { deadline: 'extended' }));
  assert.deepEqual(recompute.value, [], `${label}: the recomputation agrees with the run`);
  console.log(`TIMING ${label}: packagings=${expectedPackaging} results=${run.value.body.results.length} run_ms=${run.ms} recompute_ms=${recompute.ms}`);
  return { run: run.ms, recompute: recompute.ms, results: run.value.body.results.length };
}

test('32 packagings x the whole K1 package', async () => {
  const k1 = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: k1, headers: json });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body).slice(0, 300));
  for (let i = 0; i < 32; i += 1) await sql(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) VALUES ($1,$2,$2,'sales','DE','SUP-1',40) ON CONFLICT DO NOTHING`, [h.tenantId, `T32-${i}`]);
  const count = Number((await sql('SELECT count(*)::int AS n FROM packaging WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  const result = await measure('32xK1', count);
  assert.ok(result.recompute < 120_000, `recomputation ${result.recompute} ms`);
});

test('1 000 packagings x 4 rules', async () => {
  await sql(`UPDATE rule_versions SET effective_to = current_date - 1 WHERE tenant_id = $1`, [h.tenantId]);
  const demo = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'demonstration-rule-package.json'), 'utf8'));
  const rules = ['A', 'B', 'C', 'D'].map((suffix) => ({ ...demo.rules[0], ruleId: `T-RULE-${suffix}`, requiredInputs: ['recycledContentPct'], requiredEvidence: [], applicability: { countries: [], packagingTypes: ['sales'] },
    checks: [{ id: 'minimum', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }], explanationKeys: ['assessment.recycled_content.minimum'] }));
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: { ...demo, packageId: 'timing-4', rules }, headers: json });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body).slice(0, 300));
  await sql(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) SELECT $1, 'T1K-' || g, 'T1K-' || g, 'sales', 'DE', 'SUP-1', 40 FROM generate_series(1, 1000) g ON CONFLICT DO NOTHING`, [h.tenantId]);
  const count = Number((await sql('SELECT count(*)::int AS n FROM packaging WHERE tenant_id = $1', [h.tenantId])).rows[0].n);
  const result = await measure('1000x4', count);
  assert.ok(result.recompute < 120_000, `recomputation ${result.recompute} ms`);
});
