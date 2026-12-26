// SPDX-License-Identifier: Apache-2.0
// Records the fictional register examples of the ACME demonstration, after the ACME catalogue has been imported.
//
//   OPENPPWR_DEMO_SEED_CONFIRM=yes OPENPPWR_SEED_API_URL=http://127.0.0.1:8080 \
//     OPENPPWR_SEED_TOKEN=... node scripts/acme/seed-registers.mjs
//   ... node scripts/acme/seed-registers.mjs --identities /path/to/acme-bootstrap.json
//
// Everything goes through the public HTTP API as a signed-in actor (tenant administrator or compliance manager), so
// validation, permissions, append-only rules and the audit chain apply as for a person. It records nothing twice.
//
// Fails closed: without the confirmation, or when the tenant does not hold the ACME catalogue, nothing is written.
//
// Run it before the first assessment: a record entered afterwards marks the results read from the same subject as out of date.
import { readFile } from 'node:fs/promises';
import { ACME_CLAIM, ACME_DOCUMENTED, ACME_OPERATORS, ACME_REGISTERS, ACME_REPORT_LINK_KINDS } from './acme-registers.mjs';

const flag = process.argv.indexOf('--identities');
const identitiesFile = flag > 0 ? process.argv[flag + 1] : null;
const baseUrl = (process.env.OPENPPWR_SEED_API_URL || '').replace(/\/+$/u, '');

class SeedRefusal extends Error {}

async function readToken() {
  if (process.env.OPENPPWR_SEED_TOKEN) return process.env.OPENPPWR_SEED_TOKEN;
  if (!identitiesFile) return null;
  const identities = JSON.parse(await readFile(identitiesFile, 'utf8')).identities || {};
  return identities.compliance_manager?.token || identities.tenant_admin?.token || null;
}

function client(token) {
  return async function call(method, path, body) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60_000),
      redirect: 'error',
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* an error page is not JSON */ }
    return { status: response.status, body: json };
  };
}

async function expectStatus(promise, expected, what) {
  const response = await promise;
  if (response.status !== expected) {
    // The code of the refusal only: a response body is not copied into the output.
    throw new SeedRefusal(`${what}: HTTP ${response.status} ${response.body?.error?.code || response.body?.code || ''}`.trim());
  }
  return response.body;
}

async function listAll(call, path) {
  const items = [];
  const separator = path.includes('?') ? '&' : '?';
  let cursor = null;
  do {
    const page = await expectStatus(call('GET', `${path}${separator}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), 200, `list ${path}`);
    items.push(...page.items);
    cursor = page.nextCursor ?? null;
  } while (cursor);
  return items;
}

const same = (identity, row, body) => identity.every((name) => (row[name] ?? null) === (body[name] ?? null));

async function seed(call) {
  const totals = {};
  const count = (name, created) => {
    totals[name] ??= { created: 0, present: 0 };
    totals[name][created ? 'created' : 'present'] += 1;
  };

  const catalogue = await expectStatus(call('GET', '/v2/catalog/packaging?limit=100'), 200, 'catalogue');
  if (!catalogue.items.some((row) => row.id === 'ACME-PKG-001' && row.name === 'Synthetic packaging 01')) {
    throw new SeedRefusal('the tenant does not hold the ACME catalogue; import it first, and never run this on a tenant with real data');
  }

  const operators = {};
  const known = await listAll(call, '/v2/economic-operators');
  for (const entry of ACME_OPERATORS) {
    let found = known.find((row) => row.legalName === entry.body.legalName);
    count('economic-operators', !found);
    found ??= await expectStatus(call('POST', '/v2/economic-operators', entry.body), 201, 'economic operator');
    for (const role of entry.roles) {
      if (!(found.roles || []).includes(role)) await expectStatus(call('POST', `/v2/economic-operators/${found.id}/roles`, { role }), 201, `role ${role}`);
    }
    operators[entry.key] = found.id;
  }

  const base = `/v2/packaging/${ACME_DOCUMENTED.packagingId}`;
  const documentation = await call('GET', `${base}/technical-documentation`);
  if (![200, 404].includes(documentation.status)) throw new SeedRefusal(`technical documentation: HTTP ${documentation.status}`);
  count('technical-documentation', documentation.status === 404);
  if (documentation.status === 404) {
    await expectStatus(call('POST', `${base}/technical-documentation`,
      { manufacturerOperatorId: operators[ACME_DOCUMENTED.manufacturer], ...ACME_DOCUMENTED.technicalDocumentation }), 201, 'technical documentation');
  }

  const results = {};
  for (const [kind, path, body, identity] of [
    ['heavy_metal', 'heavy-metal-results', ACME_DOCUMENTED.heavyMetalResult, ['componentId', 'metal']],
    ['pfas', 'pfas-results', ACME_DOCUMENTED.pfasResult, ['sampleId', 'analysisType']],
  ]) {
    let found = (await listAll(call, `${base}/${path}?current=true`)).find((row) => same(identity, row, body));
    count(path, !found);
    found ??= await expectStatus(call('POST', `${base}/${path}`, body), 201, path);
    results[kind] = found.id;
  }

  const claims = `/v2/packaging/${ACME_CLAIM.packagingId}/environmental-claims`;
  const claimed = (await listAll(call, `${claims}?current=true`)).some((row) => row.claimText === ACME_CLAIM.body.claimText);
  count('environmental-claims', !claimed);
  if (!claimed) await expectStatus(call('POST', claims, ACME_CLAIM.body), 201, 'environmental claim');

  const links = await listAll(call, `${base}/substance-report-links?current=true`);
  for (const resultKind of ACME_REPORT_LINK_KINDS) {
    const body = { resultKind, resultId: results[resultKind], reportReference: ACME_DOCUMENTED.reportReference, statedOn: ACME_DOCUMENTED.statedOn };
    const linked = links.some((row) => same(['resultKind', 'resultId'], row, body));
    count('substance-report-links', !linked);
    if (!linked) await expectStatus(call('POST', `${base}/substance-report-links`, body), 201, 'substance report link');
  }

  for (const { register, scope, identity, rows } of ACME_REGISTERS) {
    const listed = new Map();
    for (const row of rows) {
      const path = scope === 'packaging'
        ? `/v2/packaging/${row.packagingId}/${register}`
        : `/v2/economic-operators/${operators[row.operator]}/${register}`;
      const { member, ...rest } = row.body;
      const body = member ? { ...rest, memberOperatorId: operators[member] } : rest;
      if (!listed.has(path)) listed.set(path, await listAll(call, `${path}?current=true`));
      const present = listed.get(path).some((existing) => same(identity, existing, body));
      count(register, !present);
      if (!present) await expectStatus(call('POST', path, body), 201, register);
    }
  }
  return totals;
}

async function main() {
  if (process.env.OPENPPWR_DEMO_SEED_CONFIRM !== 'yes') throw new SeedRefusal('refusing to write without OPENPPWR_DEMO_SEED_CONFIRM=yes');
  if (!baseUrl) throw new SeedRefusal('no API address: set OPENPPWR_SEED_API_URL');
  const bearer = await readToken();
  if (!bearer) throw new SeedRefusal('no credential: set OPENPPWR_SEED_TOKEN or pass --identities FILE');
  const totals = await seed(client(bearer));
  for (const [register, value] of Object.entries(totals)) console.log(`DEMO_SEED_REGISTER ${register} created=${value.created} present=${value.present}`);
  console.log(`DEMO_SEED_REGISTERS_PASS registers=${Object.keys(totals).length} created=${Object.values(totals).reduce((sum, value) => sum + value.created, 0)}`);
}

main().catch((error) => {
  console.error(`DEMO_SEED_REGISTERS_FAIL ${error.message}`);
  process.exitCode = 1;
});
