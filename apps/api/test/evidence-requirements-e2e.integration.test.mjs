import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { DEFAULT_RATE_LIMIT_RULES, createRateLimiter } from '@openppwr/security';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { catalogueV2, freezeReview, generateDossier, makeClient, runAssessment, startTestAssessor } from './v2-client.mjs';

let database;
let pool;
let workerPool;
let server;
let baseUrl;
let identities;
let client;
let assessor;
const storageRoot = resolve('.runtime-test', `evreq-e2e-${randomUUID()}`);

async function jsonRequest(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, options);
  return { response, body: await response.json() };
}

function auth(role, contentType = 'application/json') {
  return { authorization: `Bearer ${identities[role].token}`, 'content-type': contentType };
}

before(async () => {
  database = await startTestDatabase('api-evreq-e2e');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  workerPool = createPool(database.workerUrl);
  const bootstrapSecret = randomUUID();
  const app = createApp({ pool, bootstrapToken:bootstrapSecret, storageRoot, rateLimiterFactory: ({ pool: limiterPool }) => createRateLimiter({ pool: limiterPool, rules: { ...DEFAULT_RATE_LIMIT_RULES, ruleManage: [{ dimension: 'tenant', windowMs: 3_600_000, max: 1000 }] } }) });
  await new Promise((resolveListen) => { server = app.listen(0,'127.0.0.1',resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await jsonRequest('/v2/bootstrap', { method:'POST',headers:{'content-type':'application/json','x-openppwr-bootstrap-token':bootstrapSecret},body:'{}' });
  assert.equal(created.response.status, 201);
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  identities = created.body.identities;
});

after(async () => {
  await assessor?.stop();
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end();
  await workerPool?.end();
  await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

// Fictional catalogue. P-MULTI has components from two suppliers (Article 16 concerns each of them); P-ONE and P-TWO
// have one supplier each, the same one.
const catalogue = {
  schemaVersion: '1.1',
  suppliers: [{ id: 'SUP-A', name: 'Fictional supplier A' }, { id: 'SUP-B', name: 'Fictional supplier B' }],
  materials: [{ id: 'MAT-PAPER', name: 'Fictional board', family: 'paper', isPlastic: false }],
  components: [
    { id: 'CMP-A', name: 'Board body A', materialId: 'MAT-PAPER', supplierId: 'SUP-A', massG: 100 },
    { id: 'CMP-B', name: 'Board lid B', materialId: 'MAT-PAPER', supplierId: 'SUP-B', massG: 50 },
  ],
  packaging: [
    { id: 'P-MULTI', components: ['CMP-A', 'CMP-B'] },
    { id: 'P-ONE', components: ['CMP-A'] },
    { id: 'P-TWO', components: ['CMP-A'] },
  ].map((item) => ({
    id: item.id, name: item.id, packagingType: 'sales', country: 'DE', supplierId: 'SUP-A', recycledContentPct: 40, reusable: false,
    bom: { id: `BOM-${item.id}`, version: 1, lines: item.components.map((componentId) => ({ componentId, quantity: 1, unit: 'piece' })) },
  })),
};

const ART16 = 'PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED';
const HEAVY = 'PPWR-K1-A5-4-HEAVY-METALS';
const q = (text, params = []) => database.admin.query(text, params);
const requirements = async (where = '', params = []) => (await q(
  `SELECT id, packaging_id, supplier_id, evidence_type, rule_id, rule_version FROM evidence_requirements WHERE rule_id <> 'OPENPPWR-DEMO-RC' ${where} ORDER BY packaging_id, supplier_id, rule_id, rule_version`, params,
)).rows;

async function acceptFile(requirement) {
  const worker = await createVerifiedContext(pool, identities.worker.token);
  const form = new FormData();
  form.set('requirementId', requirement.id);
  form.set('supplierId', requirement.supplier_id);
  form.set('evidenceType', requirement.evidence_type);
  form.set('file', new Blob([Buffer.from(`%PDF-1.4\nSynthetic ${requirement.id}\n`)], { type: 'application/pdf' }), `declaration-${requirement.id}.pdf`);
  const uploaded = await jsonRequest('/v2/evidence', { method: 'POST', headers: { authorization: `Bearer ${identities.evidence_contributor.token}` }, body: form });
  assert.equal(uploaded.response.status, 202, JSON.stringify(uploaded.body));
  assert.equal((await processNextScanJob({ pool: workerPool, identity: worker, storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }) })).scanStatus, 'clean');
  const reviewed = await jsonRequest(`/v2/evidence/${uploaded.body.id}/review`, { method: 'POST', headers: auth('evidence_reviewer'), body: JSON.stringify({ decision: 'accepted' }) });
  assert.equal(reviewed.response.status, 200, JSON.stringify(reviewed.body));
  return uploaded.body.id;
}

const latestOutcome = async (packagingId, ruleId) => (await q(
  `SELECT r.outcome, a.evidence_snapshot FROM assessments a JOIN assessment_results r ON r.assessment_id = a.id AND r.tenant_id = a.tenant_id
    WHERE a.packaging_id = $1 AND a.rule_id = $2 ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1`, [packagingId, ruleId],
)).rows[0] ?? null;

test('item 8: import before the package, load K1, assess, answer the requirement through the API, PASS, dossier', async () => {
  const imported = await jsonRequest('/v2/imports?kind=master-data&mode=apply', { method: 'POST', headers: { ...auth('packaging_editor'), 'idempotency-key': 'evreq-e2e-catalogue' }, body: JSON.stringify(catalogueV2(catalogue)) });
  assert.equal(imported.response.status, 200, JSON.stringify(imported.body));
  // The demonstration rule the installation ships (format 1) reads the legacy columns, which a file of /v2 no longer writes; they carry the figures of this catalogue
  // the way a database upgraded from 1.4.0 does.
  await q("UPDATE packaging SET recycled_content_pct = 40, packaging_type = 'sales'");
  assert.equal((await requirements()).length, 0);

  const k1 = JSON.parse(await readFile(resolve('..', '..', 'docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  // A multi-rule package that this catalogue can satisfy: the Article 16 rule under test and ten rules that do not apply to
  // sales packaging with no reuse, no corrective measure and no authority request on record. Every one of them is in force at
  // the freeze, together with the rule the installation ships, and none is withdrawn to make the freeze pass. (Until 1.3.0 this
  // test took every other rule out of force first, because the freeze counted one assessment per packaging record.)
  const SATISFIABLE = new Set([ART16, 'PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED', 'PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME', 'PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE', 'PPWR-ART15-8-AUTHORITIES-INFORMED', 'PPWR-ART26-1-REUSE-SYSTEM-INCENTIVE', 'PPWR-ART26-2-PARTICIPANT-CONFIRMATIONS', 'PPWR-ART27-1-ANNEX-VI-PART-A-REQUIREMENTS', 'PPWR-ART27-2-RECONDITIONING-PART-B', 'PPWR-ART27-4-CLOSED-LOOP-RETURN', 'PPWR-EPR-A44-PRODUCER-REGISTRATION-RECORDED']);
  k1.rules = k1.rules.filter((item) => SATISFIABLE.has(item.ruleId));
  assert.ok(new Set(k1.rules.map((item) => item.ruleId)).size >= 10, 'control: the package under test holds many rules');
  const loaded = await jsonRequest('/v2/rule-packages', { method: 'POST', headers: auth('tenant_admin'), body: JSON.stringify(k1) });
  assert.equal(loaded.response.status, 201, JSON.stringify(loaded.body));

  // The Article 16 requirement exists for every supplier of the multi-supplier packaging, with no assessment run yet.
  const art16 = await requirements(`AND rule_id = '${ART16}'`);
  assert.deepEqual(art16.filter((row) => row.packaging_id === 'P-MULTI').map((row) => row.supplier_id).sort(), ['SUP-A', 'SUP-B']);

  // The Article 44 registration rule (EPR) cannot judge a packaging whose markets are not recorded: UNKNOWN, by design. The catalogue
  // states one subsequent market per packaging, which owes no first-market registration, so only the evidence is left to answer.
  await q("INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, market_role, recorded_by) SELECT tenant_id, gen_random_uuid(), id, 'DE', 'subsequent_market', gen_random_uuid() FROM packaging");

  // Before anything is answered the outcome is UNKNOWN naming the evidence, never PASS.
  const first = await runAssessment(client, assessor);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal((await latestOutcome('P-MULTI', ART16)).outcome, 'UNKNOWN');

  // Answer every requirement through the API: upload, scan, review. One declaration per supplier is enough. The rule the
  // installation ships asks for one recycled-content declaration per supplier; it is answered, not withdrawn.
  const demoRequirements = (await q("SELECT id, packaging_id, supplier_id, evidence_type FROM evidence_requirements WHERE rule_id = 'OPENPPWR-DEMO-RC' ORDER BY supplier_id, packaging_id")).rows;
  for (const requirement of [...new Map(demoRequirements.map((row) => [row.supplier_id, row])).values()]) await acceptFile(requirement);
  const find = (supplierId) => art16.find((row) => row.packaging_id === 'P-MULTI' && row.supplier_id === supplierId);
  await acceptFile(find('SUP-A'));
  await acceptFile(find('SUP-B'));

  const run = await runAssessment(client, assessor);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  assert.equal(run.body.outcomes.FAIL ?? 0, 0);
    assert.equal(run.body.outcomes.UNKNOWN ?? 0, 0, JSON.stringify(run.body.outcomes));
  assert.equal((await latestOutcome('P-MULTI', ART16)).outcome, 'PASS');

  const rulesInForce = (await jsonRequest('/v2/rules', { headers: { authorization: `Bearer ${identities.tenant_admin.token}` } })).body.items.filter((item) => item.inForce);
  assert.ok(rulesInForce.length >= 11, `control: several rules in force at the freeze (${rulesInForce.length})`);
  const frozen = await freezeReview(client, assessor, { locale: 'en' });
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body));
  const generated = await generateDossier(client, frozen.body.id);
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  assert.equal(generated.body.artifacts.length, 4);
  for (const artifact of generated.body.artifacts) {
    const response = await fetch(`${baseUrl}/v2/dossiers/${artifact.id}/download`, { headers: { authorization: `Bearer ${identities.read_only_auditor.token}` } });
    assert.equal(response.status, 200);
    assert.equal(createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex'), artifact.sha256);
  }
});
