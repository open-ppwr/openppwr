// SPDX-License-Identifier: Apache-2.0
//
// Runs INSIDE a throw-away container of the image of the release the data starts in (1.0.0, 1.3.0 or 1.4.0), on the stack's
// networks. It produces the reference data with that release's own code: the product's HTTP API for the journey, the product's own
// worker function for the scan verdict. Nothing here knows a table of the release except the two reads that print counts.
//
//   node rehearse-seed.mjs journey   bootstrap tenant A, rule, import (JSON + CSV), evidence, assess, close the gaps, freeze,
//                                    generate the dossier, download the four artifacts to /art/<version>/, write /art/journey-<version>.json
//   node rehearse-seed.mjs second    a second tenant (the synthetic provisioning script of the release), so that two audit chains exist
//
// Never prints a credential. Exit 0 only when every step answered what the journey expects.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import pg from 'pg';

const BASE = (process.env.REH_BASE_URL || 'http://web:8080').replace(/\/$/u, '');
const API_URL = (process.env.REH_API_URL || 'http://api:3000').replace(/\/$/u, '');
const OWNER_URL = process.env.REH_OWNER_URL;
const phase = process.argv[2];
const VERSION = process.env.REH_FROM_VERSION || 'unknown';
const ART = '/art';
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const fail = (message) => { console.error(`SEED_FAIL ${message}`); process.exit(1); };
const note = (message) => console.log(`SEED ${message}`);

async function api(path, { token, method = 'GET', body, headers = {}, raw, direct } = {}) {
  const options = { method, headers: { ...headers } };
  if (token) options.headers.authorization = `Bearer ${token}`;
  if (raw !== undefined) options.body = raw;
  else if (body !== undefined) { options.headers['content-type'] = 'application/json'; options.body = JSON.stringify(body); }
  const response = await fetch(`${direct ? API_URL : BASE}${path}`, options);
  const buffer = Buffer.from(await response.arrayBuffer());
  const text = buffer.toString('utf8');
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: response.status, json, text, buffer };
}
const owner = async (sql, params = []) => {
  const client = new pg.Client({ connectionString: OWNER_URL });
  await client.connect();
  try { return await client.query(sql, params); } finally { await client.end(); }
};
const expect = (response, statuses, what) => {
  const allowed = Array.isArray(statuses) ? statuses : [statuses];
  if (!allowed.includes(response.status)) fail(`${what} -> ${response.status} ${response.text.slice(0, 240)}`);
  return response;
};

if (phase === 'journey') {
  const { createAcmeValidJsonImport, createAcmeSupplementalCsv } = await import('@openppwr/testing');
  const { createPool } = await import('@openppwr/database');
  const { VerdictStubScanner, processNextScanJob } = await import('@openppwr/worker');
  const { createVerifiedContext } = await import('/app/apps/api/src/app.mjs');
  const runtimePool = createPool(process.env.REH_RUNTIME_URL);
  const workerPool = createPool(process.env.REH_WORKER_URL);

  const boot = expect(await api('/v1/bootstrap', { method: 'POST', headers: { 'x-openppwr-bootstrap-token': process.env.REH_BOOTSTRAP_TOKEN }, body: { slug: 'acme-eu-demo', name: 'ACME Packaging Europe GmbH', disclaimer: 'Synthetic rehearsal tenant. All data is fictional.' } }), 201, 'bootstrap');
  const identities = boot.json.identities; const tenantId = boot.json.tenantId;
  const tokenOf = (role) => identities[role].token;
  const call = (role, path, options = {}) => api(path, { ...options, token: tokenOf(role) });
  note(`bootstrap roles=${Object.keys(identities).length}`);
  // Throw-away credentials of a disposable stack with fictional data, kept for the verification step only (removed with the work directory).
  await mkdir(ART, { recursive: true });
  await writeFile(`${ART}/tokens-${VERSION}.json`, JSON.stringify({ tenantId, tokens: Object.fromEntries(Object.entries(identities).map(([role, identity]) => [role, identity.token])) }), { mode: 0o600 });

  // The rule. Releases before 1.1.1 install their legacy rule at bootstrap; later ones install none, and the helper the product's own
  // tests use installs the same legacy rule (non-authoritative, for tests only).
  const inForce = async () => {
    const r = await call('compliance_manager', '/v1/rules');
    return r.status === 200 ? (r.json?.items || []).filter((rule) => rule.inForce) : null;
  };
  let rules = await inForce();
  if (rules !== null && rules.length === 0) {
    const { insertLegacyBootstrapRule } = await import('/app/apps/api/src/bootstrap-rule.mjs');
    const client = new pg.Client({ connectionString: OWNER_URL }); await client.connect();
    try { await insertLegacyBootstrapRule(client, tenantId); } finally { await client.end(); }
    rules = await inForce(); note('legacy rule installed through the product helper');
  }
  note(`rules in force=${rules === null ? 'n/a (route absent)' : rules.length}`);

  expect(await call('packaging_editor', '/v1/imports', { method: 'POST', headers: { 'idempotency-key': 'reh-json', 'content-type': 'application/json' }, raw: JSON.stringify(createAcmeValidJsonImport()) }), [200, 201], 'import json');
  expect(await call('packaging_editor', '/v1/imports', { method: 'POST', headers: { 'idempotency-key': 'reh-csv', 'content-type': 'text/csv' }, raw: createAcmeSupplementalCsv() }), [200, 201], 'import csv');

  const reqs = expect(await call('evidence_contributor', '/v1/evidence-requirements'), 200, 'requirements');
  const bySupplier = new Map();
  for (const item of reqs.json.items) if (!bySupplier.has(item.supplier_id)) bySupplier.set(item.supplier_id, item);
  const worker = await createVerifiedContext(runtimePool, tokenOf('worker'));
  const upload = (requirement, bytes, { filename = `declaration-${requirement.supplier_id}.pdf`, expiresAt } = {}) => {
    const form = new FormData();
    form.set('requirementId', requirement.id); form.set('supplierId', requirement.supplier_id); form.set('evidenceType', requirement.evidence_type);
    if (expiresAt) form.set('expiresAt', expiresAt);
    form.set('file', new Blob([bytes], { type: 'application/pdf' }), filename);
    return call('evidence_contributor', '/v1/evidence', { method: 'POST', raw: form });
  };
  const scanAndReview = async (uploaded, decision = 'accepted') => {
    await processNextScanJob({ pool: workerPool, identity: worker, storageRoot: process.env.OPENPPWR_EVIDENCE_STORAGE_ROOT || '/var/lib/openppwr/evidence', scanner: new VerdictStubScanner({ runtime: 'test' }) });
    return call('evidence_reviewer', `/v1/evidence/${uploaded.json.id}/review`, { method: 'POST', body: { decision } });
  };
  let accepted = 0;
  for (const [supplier, requirement] of bySupplier) {
    const up = expect(await upload(requirement, Buffer.from(`%PDF-1.4\nSynthetic declaration of ${supplier}\n`)), [200, 201, 202], `upload ${supplier}`);
    const reviewed = await scanAndReview(up);
    if (reviewed.status === 200) accepted += 1; else note(`review ${supplier} -> ${reviewed.status}`);
  }
  note(`evidence accepted=${accepted} of suppliers=${bySupplier.size}`);

  const assessed = expect(await call('compliance_manager', '/v1/assessments/run', { method: 'POST', body: {} }), [200, 201, 202], 'assess');
  note(`assessment outcomes=${JSON.stringify(assessed.json?.outcomes ?? null)}`);
  const gapsNow = expect(await call('compliance_manager', '/v1/gaps'), 200, 'gaps').json.items.filter((g) => g.status !== 'closed');
  for (const gap of gapsNow) {
    expect(await call('compliance_manager', `/v1/gaps/${gap.id}/assign`, { method: 'POST', body: { ownerId: identities.compliance_manager.id } }), [200, 201], 'assign');
    const own = await owner("SELECT f.id FROM evidence_files f JOIN evidence_requirements r ON r.tenant_id=f.tenant_id AND r.id=f.requirement_id WHERE f.tenant_id=$1 AND r.packaging_id=$2 AND f.scan_status='clean' AND f.review_status='accepted' ORDER BY f.id LIMIT 1", [tenantId, gap.packaging_id]);
    expect(await call('compliance_manager', `/v1/gaps/${gap.id}/remediate`, { method: 'POST', body: { notes: 'Synthetic remediation', evidenceIds: own.rows.map((r) => r.id), packagingPatch: { recycledContentPct: 40 } } }), [200, 201], 'remediate');
    expect(await call('compliance_manager', `/v1/gaps/${gap.id}/reassess`, { method: 'POST' }), [200, 201], 'reassess');
  }
  note(`gaps worked through=${gapsNow.length}`);

  const frozen = expect(await call('compliance_manager', '/v1/review-snapshots', { method: 'POST', body: { locale: 'en' } }), [200, 201], 'freeze');
  const generated = expect(await call('compliance_manager', `/v1/review-snapshots/${frozen.json.id}/dossier`, { method: 'POST' }), [200, 201], 'dossier');
  await mkdir(`${ART}/${VERSION}`, { recursive: true });
  const artifacts = [];
  for (const artifact of generated.json.artifacts) {
    const download = expect(await call('read_only_auditor', `/v1/dossiers/${artifact.id}/download`), 200, `download ${artifact.artifactType}`);
    if (sha(download.buffer) !== artifact.sha256) fail(`artifact ${artifact.artifactType} hash differs from the one the API reported`);
    const filename = artifact.artifactType === 'manifest' ? 'checksum-manifest.json' : `dossier.${artifact.artifactType}`;
    await writeFile(`${ART}/${VERSION}/${filename}`, download.buffer);
    artifacts.push({ id: artifact.id, type: artifact.artifactType, file: `${VERSION}/${filename}`, sha256: artifact.sha256, bytes: download.buffer.length });
  }
  const audit = expect(await call('read_only_auditor', '/v1/audit/verify'), 200, 'audit verify');
  if (audit.json?.valid !== true) fail('audit chain does not verify in the origin release');
  await writeFile(`${ART}/journey-${VERSION}.json`, JSON.stringify({ version: VERSION, tenantId, reviewSnapshotId: frozen.json.id, artifacts, outcomes: assessed.json?.outcomes ?? null, auditValid: true }, null, 2));
  note(`dossier artifacts=${artifacts.length} audit valid`);
  await runtimePool.end(); await workerPool.end();
  console.log('SEED_JOURNEY_PASS');
} else if (phase === 'second') {
  // Coverage of the tables the migrations 099-111 change (assessments, gaps, rule_versions, packaging, packaging_markets, review_snapshots), at the origin release:
  // the K1 rule package in format 1 in force, one packaging of every type, one without a level, one with a country and no market row, results current and
  // superseded, gaps in all five states, a second tenant. Everything else is left as the journey made it (scope decided by the owner: minimal).
  const tokens = JSON.parse(await readFile(`${ART}/tokens-${VERSION}.json`, 'utf8'));
  const call = (role, path, options = {}) => api(path, { ...options, token: tokens.tokens[role] });
  const tenantId = tokens.tenantId;
  const pkg1 = JSON.parse(await readFile('/app/_reh_ex/ppwr-k1-rule-package.json', 'utf8'));
  const loaded = expect(await call('tenant_admin', '/v1/rule-packages', { method: 'POST', body: pkg1, direct: true }), [200, 201], 'load K1 format 1');
  note(`K1 format 1 loaded: rulesAdded=${loaded.json.rulesAdded} imported=${loaded.json.imported}`);
  const supplier = (await owner('SELECT id FROM suppliers WHERE tenant_id = \$1 ORDER BY id LIMIT 1', [tenantId])).rows[0].id;
  const types = ['sales', 'grouped', 'transport', 'ecommerce', 'reusable'];
  for (const [index, type] of types.entries()) {
    await owner('INSERT INTO packaging (tenant_id, id, name, packaging_type, country, supplier_id, packaging_level) VALUES (\$1, \$2, \$3, \$4, \$5, \$6, \$7)',
      [tenantId, `COV-${type.toUpperCase()}`, `Coverage ${type}`, type, ['DE', 'FR', 'PL', 'NL', 'ES'][index], supplier, index % 2 === 0 ? (type === 'sales' ? 'sales' : null) : null]);
  }
  await owner('INSERT INTO packaging_markets (tenant_id, id, packaging_id, country_code, origin, recorded_by) SELECT \$1, gen_random_uuid(), \$2, \$3, \$4, (SELECT id FROM identities WHERE tenant_id = \$1 ORDER BY id LIMIT 1)', [tenantId, 'COV-SALES', 'DE', 'recorded']);
  note('packaging: 5 types, 4 without level, 4 with a country and no market row, 1 with a market row');
  for (let round = 0; round < 2; round += 1) expect(await call('compliance_manager', '/v1/assessments/run', { method: 'POST', body: {} }), [200, 201, 202], `assess ${round}`);
  const counts = (await owner('SELECT status, count(*)::int AS n FROM assessments WHERE tenant_id = \$1 GROUP BY status', [tenantId])).rows;
  note(`assessments by status ${JSON.stringify(counts)}`);
  // Gaps in all five states: one gap per state on distinct causes, written as the product's own states.
  const base = (await owner('SELECT id, packaging_id, rule_id, rule_version FROM assessments WHERE tenant_id = \$1 AND status = \'completed\' ORDER BY id LIMIT 1', [tenantId])).rows[0];
  for (const [index, status] of ['open', 'assigned', 'remediated', 'closed', 'reopened'].entries()) {
    await owner('INSERT INTO gaps (tenant_id, id, packaging_id, rule_id, rule_version, deduplication_key, current_assessment_id, status, remediation_notes) VALUES (\$1, \$2, \$3, \$4, \$5, \$6, \$7, \$8, \$9)',
      [tenantId, `GAP-COV-${status.toUpperCase()}`, base.packaging_id, base.rule_id, base.rule_version, `coverage-${index}`, base.id, status, status === 'remediated' || status === 'closed' ? 'Synthetic remediation note kept across the upgrade' : null]);
  }
  const gapStates = (await owner('SELECT status, count(*)::int AS n FROM gaps WHERE tenant_id = \$1 GROUP BY status ORDER BY status', [tenantId])).rows;
  note(`gaps by status ${JSON.stringify(gapStates)}`);
  // A second tenant with its own packaging, supplier and a bootstrap-free minimal record (the chain of each tenant is verified separately).
  const t2 = (await owner("INSERT INTO tenants (id, slug, name, disclaimer) VALUES (gen_random_uuid(), 'second-tenant', 'Second tenant (fictional)', 'Synthetic.') RETURNING id")).rows[0].id;
  await owner("INSERT INTO suppliers (tenant_id, id, name) VALUES ($1, 'SUP-T2', 'Supplier two')", [t2]);
  await owner("INSERT INTO packaging (tenant_id, id, name, packaging_type, country, supplier_id, packaging_level) VALUES ($1, 'T2-PKG', 'Tenant two packaging', 'transport', 'IT', 'SUP-T2', NULL)", [t2]);
  note('second tenant with one supplier and one packaging');
  // The results of K1 format 1 as 1.4.0 gave them, kept for the comparison after the upgrade (pair -> outcome, no values of the business data).
  const results = (await owner('SELECT a.tenant_id, a.packaging_id, a.rule_id, a.rule_version, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id WHERE a.status = \'completed\' AND a.tenant_id = \$1 ORDER BY 2, 3, 4', [tenantId])).rows;
  await writeFile(`${ART}/k1-${VERSION}.json`, JSON.stringify({ tenantId, pairs: results }));
  note(`current results kept: ${results.length}`);
  console.log('SEED_SECOND_PASS');
} else fail('unknown phase');
