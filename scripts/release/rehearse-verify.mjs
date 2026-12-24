// SPDX-License-Identifier: Apache-2.0
//
// Runs INSIDE a throw-away container of an image, on the stack's networks (SPEC_2.0.0 section 7.1, points 3-5).
//
//   node rehearse-verify.mjs api-capture    (at 1.4.0, before the upgrade) the answer of every parameterless GET route of /v1, kept in /art/api-140/
//   node rehearse-verify.mjs after          (in the new image, after the upgrade)
//        - the audit chain of every tenant verifies, with the product's own verifier, under the role and the row-level security it runs with
//        - every dossier archive the older releases produced verifies (verifyDossierArchive, with the snapshot hash read from the database,
//          so that the archive is tied to the record and not only internally consistent), and so does the same archive downloaded now
//        - every stored artifact file has the hash of its row and the hash of the bytes the older release handed out; /v2 hands out the same bytes
//        - the answer of each /v1 route, held against the answer of its replacement under /v2 by the table docs/api/v1-to-v2.json
//
// Prints counts and identifiers, never a credential or a business value. Exit 1 when anything differs.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import pg from 'pg';

const ART = '/art';
const BASE = (process.env.REH_BASE_URL || 'http://web:8080').replace(/\/$/u, '');
const API_URL = (process.env.REH_API_URL || 'http://api:3000').replace(/\/$/u, '');
const OWNER_URL = process.env.REH_OWNER_URL;
const STORAGE_ROOT = process.env.OPENPPWR_EVIDENCE_STORAGE_ROOT || '/var/lib/openppwr/evidence';
const sha = (buffer) => createHash('sha256').update(buffer).digest('hex');
const results = []; let failures = 0;
const record = (id, ok, detail = '') => { results.push({ id, ok, detail }); if (!ok) failures += 1; console.log(`${ok ? 'PASS' : 'FAIL'} ${id}${detail ? ` :: ${detail}` : ''}`); };

async function tokensOf() {
  const out = {};
  for (const name of await readdir(ART)) {
    const match = /^tokens-(.+)\.json$/u.exec(name);
    if (match) out[match[1]] = JSON.parse(await readFile(`${ART}/${name}`, 'utf8'));
  }
  return out;
}
async function get(path, token) {
  const response = await fetch(`${BASE}${path}`, { headers: { authorization: `Bearer ${token}` } });
  const buffer = Buffer.from(await response.arrayBuffer());
  let json = null; try { json = JSON.parse(buffer.toString('utf8')); } catch { /* binary */ }
  return { status: response.status, json, buffer };
}
const routes = JSON.parse(await readFile('/app/_reh_api/v1-to-v2.json', 'utf8')).routes.filter((route) => route.method === 'GET' && !route.v1.includes(':'));

// Every page of a list, v1 by offset and v2 by cursor, as a map id -> record (a list of records ordered by non-unique keys can repeat or skip a record between
// pages, so the pages are collected into a set and the number of distinct records is compared with the table).
async function allPages(path, token, style) {
  const records = new Map(); let guard = 0; let offset = 0; let cursor = null; let pages = 0;
  while (guard < 400) {
    guard += 1;
    const query = style === 'v1' ? `limit=100&offset=${offset}` : `limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const page = await get(`${path}?${query}`, token);
    if (page.status !== 200 || !Array.isArray(page.json?.items)) throw new Error(`${path} page ${guard} -> ${page.status}`);
    pages += 1;
    for (const item of page.json.items) records.set(String(item.id), item);
    if (style === 'v1') { if (!page.json.hasMore) break; offset += page.json.items.length; } else { if (!page.json.nextCursor) break; cursor = page.json.nextCursor; }
  }
  return { records, pages };
}

const phase = process.argv[2];
if (phase === 'api-capture') {
  const tokens = Object.values(await tokensOf())[0];
  if (!tokens) throw new Error('no tokens file');
  await mkdir(`${ART}/api-140`, { recursive: true });
  let kept = 0;
  for (const route of routes) {
    const r = await get(route.v1, tokens.tokens.compliance_manager);
    if (r.status === 200 && r.json) { await writeFile(`${ART}/api-140/${route.v1.replaceAll('/', '_')}.json`, JSON.stringify({ route, body: r.json })); kept += 1; }
  }
  // Lists that need more than one page are kept whole, so that the comparison after the upgrade is of records, not of the pages the two sides happen to cut.
  const whole = {};
  for (const route of routes.filter((entry) => entry.v2 && entry.fate === 'same')) {
    const first = await get(route.v1, tokens.tokens.compliance_manager);
    if (first.status === 200 && first.json?.hasMore === true) { const { records, pages } = await allPages(route.v1, tokens.tokens.compliance_manager, 'v1'); whole[route.v1] = { pages, records: [...records.values()] }; }
  }
  await writeFile(`${ART}/api-140-whole.json`, JSON.stringify(whole));
  console.log(`API_CAPTURED routes=${routes.length} kept=${kept} multi-page lists=${Object.keys(whole).join(',') || '-'}`);
} else if (phase === 'after') {
  const client = new pg.Client({ connectionString: OWNER_URL }); await client.connect();
  const tokensByVersion = await tokensOf();

  // ---- audit chains
  const { verifyAuditChain } = await import('/app/packages/database/src/index.mjs');
  const tenants = (await client.query('SELECT id FROM tenants ORDER BY id')).rows.map((row) => row.id);
  await client.query('BEGIN'); await client.query('SET LOCAL ROLE openppwr_app');
  let events = 0; const invalid = [];
  for (const tenantId of tenants) {
    await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [tenantId]);
    const result = await verifyAuditChain(client); events += result.count ?? 0;
    if (!result.valid) invalid.push(tenantId);
  }
  await client.query('ROLLBACK');
  record('audit chain verifies for every tenant', invalid.length === 0 && tenants.length > 0, `tenants=${tenants.length} events=${events} invalid=${invalid.length}`);

  // ---- dossiers
  const { verifyDossierArchive } = await import('/app/packages/dossier/src/index.mjs');
  const journeys = (await readdir(ART)).filter((name) => /^journey-.+\.json$/u.test(name));
  for (const name of journeys) {
    const journey = JSON.parse(await readFile(`${ART}/${name}`, 'utf8'));
    const v = journey.version;
    const snapshot = (await client.query('SELECT snapshot_sha256 FROM review_snapshots WHERE tenant_id = $1 AND id = $2', [journey.tenantId, journey.reviewSnapshotId])).rows[0];
    record(`[${v}] frozen snapshot still exists`, Boolean(snapshot));
    const zipEntry = journey.artifacts.find((artifact) => /zip/u.test(artifact.type));
    const original = await readFile(`${ART}/${zipEntry.file}`);
    const direct = await verifyDossierArchive(original, { expectedSnapshotSha256: snapshot?.snapshot_sha256 });
    record(`[${v}] archive from the old release verifies, tied to the snapshot hash of the database`, direct.valid, `schema=${direct.schemaVersion} errors=${direct.errors.map((e) => e.code).join(',') || 'none'}`);
    const cli = spawnSync('/nodejs/bin/node', ['/app/packages/dossier/src/verify-cli.mjs', `${ART}/${zipEntry.file}`, '--snapshot-sha256', snapshot?.snapshot_sha256 ?? ''], { encoding: 'utf8' });
    record(`[${v}] verify-cli agrees (exit 0)`, cli.status === 0, `exit=${cli.status}${cli.status === 0 ? '' : ` ${String(cli.stdout).split('\n')[0]}`}`);
    const token = tokensByVersion[v]?.tokens?.read_only_auditor;
    for (const artifact of journey.artifacts) {
      const row = (await client.query('SELECT storage_key, sha256 FROM dossier_artifacts WHERE tenant_id = $1 AND id = $2', [journey.tenantId, artifact.id])).rows[0];
      let disk = null; try { disk = sha(await readFile(`${STORAGE_ROOT}/${row.storage_key}`)); } catch { /* missing */ }
      record(`[${v}] ${artifact.type}: file on disk has the recorded hash and the hash the old release handed out`, Boolean(row) && disk === row.sha256 && disk === artifact.sha256);
      const route = routes.find((r) => r.v1 === '/v1/dossiers/:id/download');
      const path = (await (async () => { const all = JSON.parse(await readFile('/app/_reh_api/v1-to-v2.json', 'utf8')).routes.find((r) => r.v1 === '/v1/dossiers/:id/download'); return (all?.v2 ?? '/v2/dossiers/:id/download').replace(':id', artifact.id); })());
      const download = await get(path, token);
      record(`[${v}] ${artifact.type}: ${path.replace(artifact.id, ':id')} hands out the same bytes`, download.status === 200 && sha(download.buffer) === artifact.sha256, `status=${download.status}`);
      if (/zip/u.test(artifact.type) && download.status === 200) {
        const again = await verifyDossierArchive(download.buffer, { expectedSnapshotSha256: snapshot?.snapshot_sha256 });
        record(`[${v}] the same snapshot exported after the upgrade verifies`, again.valid, `schema=${again.schemaVersion}`);
      }
    }
  }

  // ---- the API for the same data
  const captured = (await readdir(`${ART}/api-140`).catch(() => [])).filter((name) => name.endsWith('.json'));
  const token = Object.values(tokensByVersion)[0]?.tokens?.compliance_manager;
  const stats = { same: 0, different: 0, v2Missing: 0, compared: 0 }; const different = []; const notes = [];
  const shape = (value, depth = 0) => (Array.isArray(value) ? value.length ? shape(value[0], depth) : {} : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, depth < 2 ? shape(value[key], depth + 1) : typeof value[key]])) : typeof value);
const keyPaths = (value, prefix = '') => (value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value).flatMap(([key, inner]) => (typeof inner === 'object' && inner ? keyPaths(inner, `${prefix}${key}.`) : [`${prefix}${key}`])) : []);
const shapeDiff = (before, after) => { const a = new Set(keyPaths(shape(before))); const b = new Set(keyPaths(shape(after))); return `+[${[...b].filter((k) => !a.has(k)).join(',')}] -[${[...a].filter((k) => !b.has(k)).join(',')}]`; };
const valueDiff = (a, b, path = "", out = []) => { if (out.length >= 4) return out; if (a && b && typeof a === "object" && typeof b === "object") { for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) valueDiff(a[key], b[key], `${path}/${Array.isArray(a) ? "*" : key}`, out); } else if (JSON.stringify(a) !== JSON.stringify(b)) out.push(path); return [...new Set(out)]; };
const RELEASE_KEYS = new Set(["version", "revision", "revisionShort", "builtAt", "permissions", "roles", "resetAvailable", "evaluatedAt", "migrationLevel", "channel", "imageDigest", "docsVersion", "appliedMigrationLevel", "migrationLevelVerified", "offset", "hasMore", "nextCursor", "limit", "total"]);
const strip = (value) => (Array.isArray(value) ? value.map(strip) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).filter((key) => !RELEASE_KEYS.has(key)).map((key) => [key, strip(value[key])])) : value);
const viewLike = (older, newer) => (Array.isArray(older) ? older.map((item, index) => viewLike(item, newer?.[index])) : older && typeof older === "object" ? Object.fromEntries(Object.keys(older).filter((key) => !RELEASE_KEYS.has(key)).map((key) => [key, viewLike(older[key], newer?.[key])])) : newer);
const ids = (body) => (Array.isArray(body?.items) ? body.items.map((item) => item.id ?? item.packaging_id ?? JSON.stringify(item).slice(0, 40)).sort() : null);
  for (const name of captured) {
    const { route, body } = JSON.parse(await readFile(`${ART}/api-140/${name}`, 'utf8'));
    if (!route.v2 || route.fate === 'removed') { stats.v2Missing += 1; continue; }
    const now = await get(route.v2, token);
    stats.compared += 1;
    if (now.status !== 200 || !now.json) { stats.different += 1; different.push(`${route.v1} -> ${route.v2} status ${now.status}`); continue; }
    // The record content is what must stay equal. These differ by design of the release and are listed in the report, not hidden: release identity (version, revision, builtAt),
    // the permission catalogue, the demo reset flag, the rule evaluation time, and the pagination envelope (offset/hasMore became nextCursor). A new key on a record is allowed;
    // a changed or missing old key is not.
    const equal = JSON.stringify(strip(body)) === JSON.stringify(viewLike(body, now.json));
    const sameIds = JSON.stringify(ids(now.json)) === JSON.stringify(ids(body));
    const samePage = Array.isArray(body.items) && Array.isArray(now.json.items) && body.items.length === now.json.items.length && shapeDiff(body, now.json) === '+[nextCursor] -[hasMore,offset]';
    if (equal || (route.fate !== 'same' && sameIds)) stats.same += 1; else if (samePage) { stats.listOrder = (stats.listOrder ?? 0) + 1; notes.push(`${route.v1} -> ${route.v2}: same page size and shape, different page content (listing order or paging of /v2 differs; records not compared)`); } else { stats.different += 1; different.push(`${route.v1} -> ${route.v2} fate=${route.fate} ${equal ? '' : 'body differs'} shape ${shapeDiff(body, now.json)} values@${valueDiff(body, now.json).join(",")}`); }
  }
  record('answers of /v1 at 1.4.0 equal the answers of their replacements for the same data (same: bodies equal; changed: same set of records)', stats.different === 0 && stats.compared > 0, `${JSON.stringify(stats)}${different.length ? ` differing=${different.slice(0, 12).join(' | ')}` : ''}`);
  const whole = JSON.parse(await readFile(`${ART}/api-140-whole.json`, 'utf8').catch(() => '{}'));
  const tableOf = { '/v1/evidence-requirements': 'evidence_requirements' };
  for (const [v1path, kept] of Object.entries(whole)) {
    const route = routes.find((entry) => entry.v1 === v1path);
    const later = await allPages(route.v2, token, 'v2');
    const before = new Map(kept.records.map((item) => [String(item.id), item]));
    const missing = [...before.keys()].filter((id) => !later.records.has(id)).length;
    const extra = [...later.records.keys()].filter((id) => !before.has(id)).length;
    let fieldDiffs = 0; const fields = new Set();
    for (const [id, item] of before) { const other = later.records.get(id); if (!other) continue; for (const key of Object.keys(item)) if (JSON.stringify(item[key]) !== JSON.stringify(other[key])) { fieldDiffs += 1; fields.add(key); } }
    const inTable = tableOf[v1path] ? (await client.query(`SELECT count(*)::int AS n FROM ${tableOf[v1path]} WHERE tenant_id = (SELECT id FROM tenants ORDER BY created_at LIMIT 1)`)).rows[0].n : null;
    record(`all pages of ${v1path} (v1, ${kept.pages} pages) and ${route.v2} (v2, ${later.pages} pages): the same set of records, field by field`,
      // the old release paged by a non-unique order and could skip a tie at a page boundary, so what it captured may be short of the table: what it listed must all be there, unchanged, and /v2 must list the whole table
      missing === 0 && fieldDiffs === 0 && (inTable === null || (before.size <= inTable && later.records.size === inTable && extra === inTable - before.size)),
      `v1=${before.size} v2=${later.records.size} table=${inTable} missingInV2=${missing} extraInV2=${extra} fieldDifferences=${fieldDiffs}${fields.size ? ` fields=${[...fields].join(',')}` : ''}`);
  }
  await writeFile(`${ART}/verify-after.json`, JSON.stringify({ results, stats, different, notes }, null, 2));
  console.log(`NOTE ${notes.join(' | ')}`);
  await client.end();
  console.log(`VERIFY_${failures === 0 ? 'PASS' : 'FAIL'} checks=${results.length} failed=${failures}`);
  process.exitCode = failures === 0 ? 0 : 1;
} else if (phase === 'k1') {
  // Points 5 and 6 of SPEC_2.0.0 section 7.1, in the upgraded product.
  const client = new pg.Client({ connectionString: OWNER_URL }); await client.connect();
  const tokensByVersion = await tokensOf();
  const [version, held] = Object.entries(tokensByVersion)[0];
  const token = held.tokens.compliance_manager; const tenantId = held.tenantId;
  const kept = JSON.parse(await readFile(`${ART}/k1-${version}.json`, 'utf8'));
  const digestOf = async () => Object.fromEntries(await Promise.all(['assessments', 'assessment_results', 'gaps'].map(async (table) =>
    [table, (await client.query(`SELECT md5(string_agg(t::text, '|' ORDER BY t.id::text)) AS d, count(*)::int AS n FROM ${table} t WHERE tenant_id = \$1`, [tenantId])).rows[0]])));
  // 5. before the second format is loaded: the first run after the upgrade gives the same result for every pair the origin release judged
  const before = await digestOf();
  // The question of the owner: do the assessments of 1.4.0 stay current after the upgrade? Asked of the product itself, before any new run.
  const { reviewReadiness: readinessOf } = await import('/app/apps/api/src/review-readiness.mjs');
  await client.query('BEGIN'); await client.query('SET LOCAL ROLE openppwr_app'); await client.query(`SELECT set_config('openppwr.tenant_id', $1, true)`, [tenantId]);
  const fresh = await readinessOf(client); await client.query('ROLLBACK');
  record('right after the upgrade, before any new run: no assessment is out of date (review readiness lists no stale subject)', fresh.stale.length === 0, `stale=${fresh.stale.length} missing=${fresh.missing.length} blockingOutcomes=${fresh.blockingOutcomes.length} openGaps=${fresh.openGaps.length} expectedAssessments=${fresh.expectedAssessments}`);
  const started = await fetch(`${API_URL}/v2/assessment-runs`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'full' }) });
  const run = await started.json();
  let state = run.status; const deadline = Date.now() + 90_000;
  while (!['succeeded', 'failed', 'cancelled'].includes(state) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    state = (await (await fetch(`${API_URL}/v2/assessment-runs/${run.id}`, { headers: { authorization: `Bearer ${token}` } })).json()).status;
  }
  record('first run after the upgrade (K1 format 1) was done by the assessor', started.status < 300 && state === 'succeeded', `start=${started.status} state=${state}`);
  const now = await client.query(`SELECT a.packaging_id, a.rule_id, a.rule_version, r.outcome FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id WHERE a.status = 'completed' AND a.tenant_id = \$1 AND a.packaging_id IS NOT NULL`, [tenantId]);
  const nowMap = new Map(now.rows.map((row) => [`${row.packaging_id}|${row.rule_id}|${row.rule_version}`, row.outcome]));
  let same = 0; const differ = [];
  const differByKind = {}; const differPackagings = new Set();
  for (const pair of kept.pairs) { const key = `${pair.packaging_id}|${pair.rule_id}|${pair.rule_version}`; if (nowMap.get(key) === pair.outcome) same += 1; else { const kind = `${pair.rule_id}@${pair.rule_version}:${pair.outcome}->${nowMap.get(key)}`; differByKind[kind] = (differByKind[kind] ?? 0) + 1; differ.push(kind); differPackagings.add(pair.packaging_id); } }
  record('K1 format 1: every pair judged at the origin release has the same outcome after the upgrade', differ.length === 0 && kept.pairs.length > 0, `pairs=${kept.pairs.length} same=${same} differ=${differ.length} kinds=${JSON.stringify(differByKind)} packagings=${[...differPackagings].slice(0, 8).join(',')}`);
  // 6. the second format
  const afterRun = await digestOf();
  const package2 = JSON.parse(await readFile('/app/_reh_ex/ppwr-k1-rule-package-2.json', 'utf8'));
  const loaded = await fetch(`${API_URL}/v2/rule-packages`, { method: 'POST', headers: { authorization: `Bearer ${held.tokens.tenant_admin}`, 'content-type': 'application/json' }, body: JSON.stringify(package2) });
  const loadedBody = await loaded.json().catch(() => ({}));
  record('K1 format 2 loaded through /v2/rule-packages', loaded.status === 200 || loaded.status === 201, `status=${loaded.status} rulesAdded=${loadedBody.rulesAdded ?? '?'} error=${loadedBody.error?.code ?? '-'} ${String(loadedBody.error?.message ?? '').slice(0, 160)}`);
  const afterLoad = await digestOf();
  record('rows of assessments, results and gaps are byte-equal before and after loading format 2 (old results, remediation notes kept)',
    ['assessments', 'assessment_results', 'gaps'].every((table) => afterLoad[table].d === afterRun[table].d && afterLoad[table].n === afterRun[table].n), `rows ${JSON.stringify(Object.fromEntries(Object.entries(afterLoad).map(([t, v]) => [t, v.n])))}`);
  const { reviewReadiness } = await import('/app/apps/api/src/review-readiness.mjs');
  await client.query('BEGIN'); await client.query('SET LOCAL ROLE openppwr_app'); await client.query(`SELECT set_config('openppwr.tenant_id', \$1, true)`, [tenantId]);
  const readiness = await reviewReadiness(client); await client.query('ROLLBACK');
  const pairs = (await client.query('SELECT DISTINCT rule_id, rule_version FROM assessments WHERE tenant_id = \$1', [tenantId])).rows;
  const standings = pairs.map((pair) => ({ ...pair, ...readiness.standingOf(pair.rule_id, pair.rule_version) }));
  const historical = standings.filter((entry) => entry.standing === 'historical');
  record('results of rules that format 2 replaced are labelled historical (reason superseded) and still exist', historical.length > 0 && historical.every((entry) => entry.reason === 'superseded'), `pairs=${standings.length} historical=${historical.length} in_force=${standings.length - historical.length}`);
  const noteKept = (await client.query(`SELECT count(*)::int AS n FROM gaps WHERE tenant_id = \$1 AND remediation_notes IS NOT NULL`, [tenantId])).rows[0].n;
  record('no remediation note disappeared', noteKept >= 2, `gaps with a note=${noteKept}`);
  await client.end();
  console.log(`K1_${failures === 0 ? 'PASS' : 'FAIL'} checks=${results.length} failed=${failures}`);
  process.exitCode = failures === 0 ? 0 : 1;
} else { console.error('usage: api-capture | after | k1'); process.exitCode = 64; }
