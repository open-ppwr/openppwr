// SPDX-License-Identifier: Apache-2.0
//
// The demonstration seeding that `bootstrap-acme` performs, tested from both ends.
//
// Part one runs the *product* through the routes of 2.0.0: an embedded PostgreSQL, the real API, the rules of the K1 package, the ACME
// catalogue and the real worker scan path, with the assessor of the test process executing the queued runs. It performs the sequence
// `seed_review_readiness` performs — one requirement per supplier, upload, scan, accept, assess — and pins what holds in any rule set:
// four ACME suppliers get one accepted declaration each, a re-run replays instead of stacking a second version, the run finishes, and the
// freeze is refused while the review is not ready. The numbers of 1.x (outcomes 16/1/1/10, two open gaps) belonged to a test rule that
// 2.0.0 no longer carries; what a seeded 2.0.0 demonstration should promise instead is an open decision, not a figure this test may invent.
//
// The installer's own orchestration (which path it calls on a 1.4.0 and on a 2.0.0 server) is tested in
// seed-generations.test.mjs, with docker and curl replaced.
//
//   node --test scripts/installer/seed-demonstration.integration.test.mjs

import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';


// The promised starting state. Stated once, here, and asserted rather than derived from the run: if the
// product's behaviour or the shipped dataset changes, this test fails and the published figures are
// corrected deliberately, instead of the test quietly agreeing with whatever the new behaviour is.
const OUTCOMES = new Set(['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE']);
const EXPECTED_SUPPLIERS = 4;

// ---------------------------------------------------------------------------------------------------
// Part one — the state a seeded demonstration really lands in.
// ---------------------------------------------------------------------------------------------------

const { createPool } = await import('@openppwr/database');
const { VerdictStubScanner, processNextScanJob } = await import('@openppwr/worker');
const { createAcmeValidJsonImportV2 } = await import('@openppwr/testing');
const { createVerifiedContext } = await import('../../apps/api/src/app.mjs');
const { startRunHarness } = await import('../../apps/api/test/assessment-runs-harness.mjs');
const { clientOf, runAssessment, freezeReview } = await import('../../apps/api/test/v2-client.mjs');

let harness;
let workerPool;
let assessor;
let client;
let identities;
let seeded;

const call = async (path, options = {}) => {
  const response = await fetch(`${harness.baseUrl}${path}`, options);
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, body };
};
const bearer = (role) => ({ authorization: `Bearer ${identities[role].token}` });
const asJson = (role) => ({ ...bearer(role), 'content-type': 'application/json' });
// The installer sends the sample it downloaded; the bytes below are what `scripts/acme/acme-dataset.mjs` writes to that file.
const SAMPLE = `${JSON.stringify(createAcmeValidJsonImportV2(), null, 2)}\n`;
const IMPORT_ROUTE = '/v2/imports?kind=master-data&mode=apply';

// The declaration the installer writes and uploads: plain text, because `text/plain` is a permitted
// evidence type whose declared type, extension and content signature all agree, and because a reader who
// downloads it from the workbench gets something openable.
function declarationFor(supplierId) {
  return Buffer.from([
    'FICTIONAL ACME SAMPLE — NOT A REAL COMPLIANCE DOCUMENT',
    '',
    `Recycled-content declaration for supplier ${supplierId}.`,
    'Placed here by openppwr-installer bootstrap-acme so this demonstration starts with evidence',
    'already in place.',
    '',
  ].join('\n'), 'utf8');
}

// The installer's own selection rule, restated in JavaScript: the first requirement of each supplier, from
// the order the API returns, suppliers sorted. One accepted declaration per supplier is enough because an
// assessment resolves evidence by supplier and evidence type, not per packaging record.
// The harness of the test database also holds a three-record catalogue of its own (SUP-1, SUP-2); the installer's demonstration is the ACME part.
const isAcme = (item) => String(item.supplier_id ?? item.packaging_id ?? '').startsWith('ACME-');
function firstRequirementPerSupplier(items) {
  return items
    .filter((item, index, all) => all.findIndex((other) => other.supplier_id === item.supplier_id) === index)
    .sort((a, b) => (a.supplier_id < b.supplier_id ? -1 : a.supplier_id > b.supplier_id ? 1 : 0));
}

async function seedThroughTheProductsRoutes() {
  const requirements = await call('/v2/evidence-requirements?limit=500', { headers: bearer('evidence_contributor') });
  assert.equal(requirements.status, 200);
  const targets = firstRequirementPerSupplier(requirements.body.items.filter(isAcme));
  assert.equal(targets.length, EXPECTED_SUPPLIERS, 'the shipped catalogue must derive requirements for four suppliers');

  const uploaded = [];
  for (const target of targets) {
    const form = new FormData();
    form.set('requirementId', target.id);
    form.set('supplierId', target.supplier_id);
    form.set('evidenceType', target.evidence_type);
    form.set(
      'file',
      new Blob([declarationFor(target.supplier_id)], { type: 'text/plain' }),
      `openppwr-seed-${target.supplier_id}.txt`,
    );
    const upload = await call('/v2/evidence', { method: 'POST', headers: bearer('evidence_contributor'), body: form });
    // 202, not 201: the file is in quarantine and queued for scanning, and cannot be reviewed yet.
    assert.equal(upload.status, 202, `upload for ${target.supplier_id} was refused: ${JSON.stringify(upload.body)}`);
    uploaded.push(upload.body.id);
  }

  // ClamAV fails closed, so review is unreachable until a verdict exists. In a deployment the installer
  // polls for it; here the worker's own job processor is driven directly.
  const worker = await createVerifiedContext(harness.pool, identities.worker.token);
  for (let index = 0; index < uploaded.length; index += 1) {
    const scan = await processNextScanJob({
      pool: workerPool, identity: worker, storageRoot: harness.storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }),
    });
    assert.equal(scan.scanStatus ?? scan.status, 'clean');
  }

  for (const evidenceId of uploaded) {
    const review = await call(`/v2/evidence/${evidenceId}/review`, {
      method: 'POST', headers: asJson('evidence_reviewer'), body: JSON.stringify({ decision: 'accepted' }),
    });
    assert.equal(review.status, 200, `review of ${evidenceId} was refused: ${JSON.stringify(review.body)}`);
  }

  // 2.0.0 queues the run; the assessor of the test process executes it, as the assessor service does in a deployment.
  const assessed = await runAssessment(client, assessor, { kind: 'full' });
  assert.equal(assessed.status, 201, JSON.stringify(assessed.body));
  const gaps = await call('/v2/gaps?limit=500', { headers: bearer('compliance_manager') });
  assert.equal(gaps.status, 200);
  return { uploaded, outcomes: assessed.body.run.outcomeCounts, gaps: gaps.body.items };
}

before(async () => {
  harness = await startRunHarness('installer-seed-demonstration');
  workerPool = createPool(harness.database.workerUrl);
  assessor = harness.assessor();
  client = clientOf(harness);
  identities = harness.identities;
  // 2.0.0 ships its rules as a package; the installer's seeding runs after the rules are loaded.
  const rules = JSON.parse(await readFile(resolve('docs', 'examples', 'ppwr-k1-rule-package.json'), 'utf8'));
  const loaded = await call('/v2/rule-packages', { method: 'POST', headers: asJson('tenant_admin'), body: JSON.stringify(rules) });
  assert.equal(loaded.status, 201, JSON.stringify(loaded.body));
});

after(async () => {
  await workerPool?.end();
  await harness?.stop();
});

test('the catalogue the installer imports applies, and replays on the key the installer sends', async () => {
  const sent = () => call(IMPORT_ROUTE, {
    method: 'POST',
    headers: { ...asJson('packaging_editor'), 'idempotency-key': 'openppwr-bootstrap-acme-catalogue' },
    body: SAMPLE,
  });
  const first = await sent();
  assert.ok([200, 201].includes(first.status), JSON.stringify(first.body));
  assert.equal(first.body.status, 'accepted', JSON.stringify(first.body));
  const again = await sent();
  assert.equal(again.body.id, first.body.id, 'the same key and the same file must return the first run');
});

test('seeding uploads one declaration per ACME supplier, scans, accepts and assesses through the routes of 2.0.0', async () => {
  seeded = await seedThroughTheProductsRoutes();
  assert.equal(seeded.uploaded.length, EXPECTED_SUPPLIERS);
  // The run finished and judged every pair of the rules in force with an outcome of the closed set.
  const counted = Object.entries(seeded.outcomes).filter(([outcome]) => outcome !== 'skipped');
  assert.ok(counted.length > 0 && counted.every(([outcome]) => OUTCOMES.has(outcome)), JSON.stringify(seeded.outcomes));
  assert.ok(counted.reduce((sum, [, count]) => sum + count, 0) > 0, 'the run judged nothing');
  // The gaps carry the subject they are about, in the shape of 2.0.0.
  assert.ok(seeded.gaps.every((gap) => typeof gap.packagingId === 'string' && typeof gap.deduplicationKey === 'string'));
});

test('re-seeding replays: no second upload, no second version, the same declarations', async () => {
  const before = await call('/v2/evidence?limit=500', { headers: bearer('evidence_contributor') });
  assert.equal(before.body.items.length, EXPECTED_SUPPLIERS);

  // What the installer's plan step does on a re-run: it recognises its own declarations by filename and
  // reuses them rather than uploading a second version.
  const requirements = await call('/v2/evidence-requirements?limit=500', { headers: bearer('evidence_contributor') });
  const replayed = firstRequirementPerSupplier(requirements.body.items.filter(isAcme)).map((target) => {
    const name = `openppwr-seed-${target.supplier_id}.txt`;
    return before.body.items.find((item) => item.normalized_filename === name);
  });
  assert.equal(replayed.filter(Boolean).length, EXPECTED_SUPPLIERS,
    'a re-run must find every declaration it uploaded before, by filename');
  assert.deepEqual(replayed.map((item) => item.version), [1, 1, 1, 1],
    'a replayed run must not stack a second version on an existing declaration');
  assert.deepEqual([...new Set(replayed.map((item) => item.review_status))], ['accepted'],
    'already-accepted evidence must not be reviewed again');
});

test('the freeze is still earned: refused while the review is not ready', async () => {
  // 2.0.0 ships the rules of the K1 package, so a demonstration is not ready for review right after seeding; the refusal carries its own code.
  const premature = await freezeReview(client, assessor);
  assert.equal(premature.status, 409, JSON.stringify(premature.body));
  assert.match(premature.body.error.code, /^READY_FOR_REVIEW_/u);
});
