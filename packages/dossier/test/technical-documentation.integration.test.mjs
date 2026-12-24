// SPDX-License-Identifier: Apache-2.0
//
// Technical documentation (Annex VII to Regulation (EU) 2025/40) on a real PostgreSQL with migration 049 applied.
//
// Five controls that can fail, each paired with the positive case that proves the control is not vacuous:
//
//   1. a complete record produces a complete document in English, Polish and German;
//   2. an item that was not entered comes out as a named gap with the annex point, never as a default;
//   3. another tenant's data is invisible, and a write with a foreign tenant_id is refused by row-level security;
//   4. German output carries the marker of the German dossier, and English and Polish do not;
//   5. a document is never presented as complete when items are missing.
//
// Fictional data only.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { migrate } from '../../database/src/migrate.mjs';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { GERMAN_REVIEW_MARKER } from '../src/v2/catalog.mjs';
import {
  DE_REGULATORY_REVIEW_MARKER, DOCUMENT_STATUS, DocumentValidationError, addYearsIso, buildTechnicalDocumentation,
  generateTechnicalDocumentation, loadTechnicalDocumentation, recordTechnicalDocumentation,
} from '../src/technical-documentation.mjs';

const { Pool } = pg;
const here = dirname(fileURLToPath(import.meta.url));
const GENERATED_AT = '2026-12-21T10:00:00.000Z';

let database;
let runtime;
let tenantA;
let tenantB;

async function seedTenant(label) {
  const tenantId = randomUUID();
  const actorId = randomUUID();
  const admin = await database.admin.connect();
  try {
  await admin.query('BEGIN');
  await admin.query('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [tenantId, `${label}-${randomUUID().slice(0, 8)}`, `Tenant ${label} (fictional)`, 'Synthetic.']);
  await admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP-1','Fictional supplier')`, [tenantId]);
  for (const id of ['PKG-1', 'PKG-2']) {
    await admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$3,'sales','DE','SUP-1')`, [tenantId, id, `Fictional bottle ${id}`]);
  }
  const operator = async (name, role, withAddress = true) => {
    const id = randomUUID();
    await admin.query(
      `INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [tenantId, id, name, withAddress ? 'Musterstrasse 1' : null, withAddress ? '10115' : null, withAddress ? 'Berlin' : null, withAddress ? 'DE' : null, actorId]);
    await admin.query(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,$3,$4)`, [tenantId, id, role, actorId]);
    return id;
  };
  const manufacturerId = await operator('Fictional Manufacturer GmbH', 'manufacturer');
  const representativeId = await operator('Fictional Representative sp. z o.o.', 'authorised_representative');
  const otherManufacturerId = await operator('Another Fictional Manufacturer AG', 'manufacturer');
  const mandateId = randomUUID();
  await admin.query(
    `INSERT INTO authorised_representative_mandates (tenant_id,id,represented_operator_id,representative_operator_id,scope,written_mandate_reference,valid_from,created_by)
     VALUES ($1,$2,$3,$4,'Keeps the technical documentation','MANDATE-2026-001','2026-01-01',$5)`, [tenantId, mandateId, manufacturerId, representativeId, actorId]);
  await admin.query('COMMIT');
  return { tenantId, actorId, manufacturerId, representativeId, otherManufacturerId, mandateId };
  } catch (error) { await admin.query('ROLLBACK').catch(() => {}); throw error; } finally { admin.release(); }
}

async function inTenant(tenant, operation) {
  const client = await runtime.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('openppwr.tenant_id',$1,true), set_config('openppwr.actor_id',$2,true)`, [tenant.tenantId, tenant.actorId]);
    const result = await operation(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}

const completeFields = {
  applicableRequirementsStatement: 'Articles 5, 6, 7 and 9 apply; Articles 8, 10 to 12 do not apply to this fictional bottle.',
  riskAnalysisOfNonConformity: 'Risk of exceeding the lead limit in the closure; mitigated by supplier testing.',
  generalDescription: 'A 0.5 l fictional glass bottle with a metal closure.',
  intendedUse: 'Sale of still water to consumers.',
  conceptualDesignDescription: 'Cylindrical bottle, 28 mm neck finish.',
  materialsOfComponentsDescription: 'Body: soda-lime glass. Closure: steel with PE liner.',
  drawingsExplanations: 'Drawing BTL-001 shows the neck finish; scheme S-1 shows the closure seat.',
  standardsNotAppliedSolutionsDescription: null,
  assessmentsDescription: 'Recyclability assessed by comparison with the design-for-recycling guideline; recycled content by supplier declaration.',
  manufacturingControlDescription: 'Batch control plan CP-7 monitors wall thickness and closure torque.',
};

function completeRecord(tenant, overrides = {}) {
  return {
    actorId: tenant.actorId, packagingId: 'PKG-1', manufacturerOperatorId: tenant.manufacturerId,
    reusability: 'single_use', placedOnMarketOn: '2026-03-01', fields: completeFields,
    drawings: [{ kind: 'conceptual_design', reference: 'BTL-000' }, { kind: 'manufacturing_drawing', reference: 'BTL-001' }, { kind: 'scheme', reference: 'S-1' }],
    standards: [
      { kind: 'harmonised_standard', reference: 'EN 13427:2004', appliedScope: 'full' },
      { kind: 'common_specification', reference: 'CS-2026-01', appliedScope: 'partial', appliedParts: 'Section 3 only' },
      { kind: 'other_technical_specification', reference: 'ISO 6486-1 (lead release)' },
    ],
    testReports: [{ reference: 'LAB-2026-0042' }],
    ...overrides,
  };
}

before(async () => {
  database = await startTestDatabase('dossier-technical-documentation');
  await migrate(database.adminUrl);
  runtime = new Pool({ connectionString: database.runtimeUrl, max: 4 });
  tenantA = await seedTenant('a');
  tenantB = await seedTenant('b');
});

after(async () => {
  await runtime?.end();
  await database?.stop();
});

// ---------------------------------------------------------------------------------------------------
test('1. complete data produces a complete technical documentation in English, Polish and German', async () => {
  await inTenant(tenantA, (client) => recordTechnicalDocumentation(client, completeRecord(tenantA)));
  const expectedLabel = { en: 'test reports', pl: 'sprawozdania z badań', de: 'Prüfberichte' };
  for (const locale of ['en', 'pl', 'de']) {
    const document = await inTenant(tenantA, (client) => generateTechnicalDocumentation(client, { packagingId: 'PKG-1', locale, generatedAt: GENERATED_AT }));
    assert.equal(document.locale, locale);
    assert.match(document.documentationId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u, `${locale}: the response names the recorded row`);
    assert.equal(document.status, DOCUMENT_STATUS.COMPLETE, `${locale}: ${JSON.stringify(document.gaps)}`);
    assert.deepEqual(document.gaps, []);
    for (const entry of document.items.filter((e) => !e.optional)) assert.equal(entry.status, 'PROVIDED', `${locale} ${entry.ref} ${entry.label}`);
    assert.ok(document.text.includes(expectedLabel[locale]), `${locale}: the verbatim item wording of Annex VII 2(f) is in the text`);
    assert.ok(document.text.includes('BTL-001') && document.text.includes('LAB-2026-0042') && document.text.includes('Section 3 only'));
    assert.equal(document.retention.retainUntil, '2031-03-01', 'single-use packaging placed on the market 2026-03-01: five years');
    assert.ok(document.disclaimer.length > 40);
  }
  // Control: the same data in English really differs from Polish, so the three outputs are not one text three times.
  const en = buildTechnicalDocumentation(await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' })), { locale: 'en', generatedAt: GENERATED_AT });
  const pl = buildTechnicalDocumentation(await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' })), { locale: 'pl', generatedAt: GENERATED_AT });
  assert.notEqual(en.text, pl.text);
  // Reproducible: same data, locale and time give the same bytes.
  const again = buildTechnicalDocumentation(await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' })), { locale: 'en', generatedAt: GENERATED_AT });
  assert.equal(again.text, en.text);
});

test('2. a missing item is a named gap with the annex point, and nothing is defaulted', async () => {
  await inTenant(tenantA, (client) => recordTechnicalDocumentation(client, {
    actorId: tenantA.actorId, packagingId: 'PKG-2', manufacturerOperatorId: tenantA.manufacturerId,
    fields: { generalDescription: 'A fictional bottle described, and nothing else.' },
  }));
  const expectedMissing = {
    en: 'MISSING - not entered', pl: 'BRAK - nie wprowadzono', de: 'FEHLT - nicht erfasst',
  };
  for (const locale of ['en', 'pl', 'de']) {
    const document = await inTenant(tenantA, (client) => generateTechnicalDocumentation(client, { packagingId: 'PKG-2', locale, generatedAt: GENERATED_AT }));
    assert.equal(document.status, DOCUMENT_STATUS.INCOMPLETE);
    const missingRefs = document.gaps.map((g) => g.ref);
    for (const ref of ['Annex VII point 2', 'Annex VII point 2(a)', 'Annex VII point 2(b)', 'Annex VII point 2(c)', 'Annex VII point 2(d)', 'Annex VII point 2(d)(v)',
      'Annex VII point 2(e)', 'Annex VII point 2(f)', 'Annex VII point 3', 'Annex VII point 4, Article 15(3)']) {
      assert.ok(missingRefs.includes(ref), `${locale}: gap ${ref} is named; got ${missingRefs.join(' | ')}`);
    }
    // The one item that was entered is provided and is not a gap (control: the check is not "everything is missing").
    const general = document.items.find((e) => e.label.length && e.ref === 'Annex VII point 2(a)' && e.status === 'PROVIDED');
    assert.ok(general, `${locale}: the entered general description is provided`);
    // Every missing item has a null value: no default, no placeholder text standing in for a value.
    for (const entry of document.items.filter((e) => e.status === 'MISSING')) assert.equal(entry.value, null);
    assert.ok(document.text.includes(expectedMissing[locale]), `${locale}: the text says MISSING`);
    assert.ok(document.text.includes('[Annex VII point 2(e)]'), `${locale}: the text names the annex point of the gap`);
    assert.equal(document.retention.retainUntil, null, 'no reusability and no date: no retention end is computed');
    assert.equal(document.retention.years, null);
  }
});

test('2b. retention is computed only from two stated facts', async () => {
  assert.equal(addYearsIso('2026-03-01', 5), '2031-03-01');
  assert.equal(addYearsIso('2026-03-01', 10), '2036-03-01');
  assert.equal(addYearsIso('2024-02-29', 5), '2029-02-28', 'a leap day does not roll into March');
  assert.equal(addYearsIso('not-a-date', 5), null);
  const base = await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' }));
  const noDate = structuredClone(base); noDate.documentation.placed_on_market_on = null;
  assert.equal(buildTechnicalDocumentation(noDate, { locale: 'en', generatedAt: GENERATED_AT }).retention.retainUntil, null);
  const noType = structuredClone(base); noType.documentation.reusability = null;
  assert.equal(buildTechnicalDocumentation(noType, { locale: 'en', generatedAt: GENERATED_AT }).retention.retainUntil, null);
  const reusable = structuredClone(base); reusable.documentation.reusability = 'reusable';
  assert.equal(buildTechnicalDocumentation(reusable, { locale: 'en', generatedAt: GENERATED_AT }).retention.retainUntil, '2036-03-01');
});

test('2c. item (d)(v) is required exactly when neither a harmonised standard nor a common specification is listed', async () => {
  const base = await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' }));
  const onlyOther = structuredClone(base);
  onlyOther.standards = onlyOther.standards.filter((s) => s.specification_kind === 'other_technical_specification');
  const gapsOnlyOther = buildTechnicalDocumentation(onlyOther, { locale: 'en', generatedAt: GENERATED_AT }).gaps.map((g) => g.ref);
  assert.ok(gapsOnlyOther.includes('Annex VII point 2(d)(v)'), 'no standard and no specification applied: the solutions must be described');
  onlyOther.documentation.standards_not_applied_solutions_description = 'Alternative: in-house migration test per procedure P-9.';
  assert.deepEqual(buildTechnicalDocumentation(onlyOther, { locale: 'en', generatedAt: GENERATED_AT }).gaps, [], 'described: no gap');
  // Control: with a harmonised standard listed, (v) is not demanded.
  assert.equal(buildTechnicalDocumentation(base, { locale: 'en', generatedAt: GENERATED_AT }).gaps.length, 0);
});

test('3. another tenant sees nothing, and a write with a foreign tenant_id is refused by row-level security', async () => {
  // Tenant B has no documentation of its own: it must not see A's, even by the exact packaging id A uses.
  assert.equal(await inTenant(tenantB, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' })), null);
  await assert.rejects(
    inTenant(tenantB, (c) => generateTechnicalDocumentation(c, { packagingId: 'PKG-1', locale: 'en', generatedAt: GENERATED_AT })),
    (error) => error instanceof DocumentValidationError && error.code === 'DOCUMENT_NOT_FOUND');
  // Control: A still sees its own (the null above is not a broken loader).
  assert.ok(await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' })));
  // Raw count as the runtime role in B's context: zero rows from A.
  const count = await inTenant(tenantB, (c) => c.query('SELECT count(*)::int AS n FROM technical_documentation'));
  assert.equal(count.rows[0].n, 0);
  // Writing a row that names tenant A while the session is tenant B is refused by the policy, not by application code.
  await assert.rejects(
    inTenant(tenantB, (c) => c.query(
      `INSERT INTO technical_documentation (tenant_id,id,packaging_id,version,manufacturer_operator_id,recorded_by) VALUES ($1,$2,'PKG-1',9,$3,$4)`,
      [tenantA.tenantId, randomUUID(), tenantA.manufacturerId, tenantB.actorId])),
    /row-level security/);
  // Control: the same insert with the session's own tenant and its own operator is accepted.
  await inTenant(tenantB, (c) => c.query(
    `INSERT INTO technical_documentation (tenant_id,id,packaging_id,version,manufacturer_operator_id,recorded_by) VALUES ($1,$2,'PKG-1',1,$3,$4)`,
    [tenantB.tenantId, randomUUID(), tenantB.manufacturerId, tenantB.actorId]));
  // The service cannot be pointed at another tenant's manufacturer either: the composite foreign key carries tenant_id.
  await assert.rejects(
    inTenant(tenantB, (c) => recordTechnicalDocumentation(c, { actorId: tenantB.actorId, packagingId: 'PKG-2', manufacturerOperatorId: tenantA.manufacturerId })),
    /foreign key/);
});

test('4. German output carries the marker of the German dossier; English and Polish do not', async () => {
  // The marker must be the one the German dossier uses: both schemas. The file of schema 1 is frozen, so the constant is compared with its source.
  const dossierSource = await readFile(resolve(here, '../src/v1/index.mjs'), 'utf8');
  assert.ok(dossierSource.includes(`review:'${DE_REGULATORY_REVIEW_MARKER}'`), 'the constant equals the marker of the dossier of schema 1');
  assert.equal(DE_REGULATORY_REVIEW_MARKER, GERMAN_REVIEW_MARKER, 'the constant equals the marker of the dossier of schema 2');
  const output = {};
  for (const locale of ['en', 'pl', 'de']) output[locale] = await inTenant(tenantA, (c) => generateTechnicalDocumentation(c, { packagingId: 'PKG-1', locale, generatedAt: GENERATED_AT }));
  assert.equal(output.de.regulatoryReview, DE_REGULATORY_REVIEW_MARKER);
  assert.ok(output.de.text.includes(DE_REGULATORY_REVIEW_MARKER));
  assert.equal(output.en.regulatoryReview, null);
  assert.equal(output.pl.regulatoryReview, null);
  assert.ok(!output.en.text.includes(DE_REGULATORY_REVIEW_MARKER) && !output.pl.text.includes(DE_REGULATORY_REVIEW_MARKER));
  // An incomplete German document carries it too.
  const incomplete = await inTenant(tenantA, (c) => generateTechnicalDocumentation(c, { packagingId: 'PKG-2', locale: 'de', generatedAt: GENERATED_AT }));
  assert.ok(incomplete.text.includes(DE_REGULATORY_REVIEW_MARKER));
});

test('5. an incomplete document says it is incomplete and is never presented as finished', async () => {
  const incomplete = await inTenant(tenantA, (c) => generateTechnicalDocumentation(c, { packagingId: 'PKG-2', locale: 'en', generatedAt: GENERATED_AT }));
  assert.equal(incomplete.status, 'INCOMPLETE');
  assert.ok(incomplete.text.includes('INCOMPLETE - items of the annex are missing'));
  assert.ok(!incomplete.text.includes('All items of the annex are present'));
  const complete = await inTenant(tenantA, (c) => generateTechnicalDocumentation(c, { packagingId: 'PKG-1', locale: 'en', generatedAt: GENERATED_AT }));
  assert.ok(complete.text.includes('All items of the annex are present'));
  assert.ok(!complete.text.includes('INCOMPLETE'));
  // The product does not claim to be a declaration.
  assert.ok(complete.disclaimer.includes('not a declaration of conformity'));
});

test('a mandate that does not name this representative for this manufacturer is a gap', async () => {
  const record = completeRecord(tenantA, { packagingId: 'PKG-2', authorisedRepresentative: { operatorId: tenantA.representativeId, mandateId: tenantA.mandateId } });
  await inTenant(tenantA, (client) => recordTechnicalDocumentation(client, record));
  const document = await inTenant(tenantA, (c) => generateTechnicalDocumentation(c, { packagingId: 'PKG-2', locale: 'en', generatedAt: GENERATED_AT }));
  assert.equal(document.status, 'COMPLETE', 'the mandate names this representative and this manufacturer');
  // Same record, but the mandate was drawn between another pair: the document must not accept it.
  const data = await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-2' }));
  data.mandate.represented_operator_id = tenantA.otherManufacturerId;
  const mismatched = buildTechnicalDocumentation(data, { locale: 'en', generatedAt: GENERATED_AT });
  assert.equal(mismatched.status, 'INCOMPLETE');
  assert.ok(mismatched.gaps.some((g) => g.ref === 'Annex VII point 5'));
});

test('input validation and append-only storage', async () => {
  const bad = async (changes, pattern) => assert.rejects(
    inTenant(tenantA, (c) => recordTechnicalDocumentation(c, { actorId: tenantA.actorId, packagingId: 'PKG-1', manufacturerOperatorId: tenantA.manufacturerId, ...changes })), pattern);
  await bad({ fields: { notAnAnnexField: 'x' } }, /unknown field/);
  await bad({ fields: { generalDescription: 12 } }, /must be a string/);
  await bad({ fields: { generalDescription: 'x'.repeat(20001) } }, /longer than/);
  await bad({ placedOnMarketOn: '2026-02-30' }, /calendar date/);
  await bad({ reusability: 'sometimes' }, /reusability/);
  await bad({ standards: [{ kind: 'harmonised_standard', reference: 'EN 1', appliedScope: 'partial' }] }, /parts applied are required/);
  await bad({ standards: [{ kind: 'other_technical_specification', reference: 'X', appliedScope: 'full' }] }, /harmonised standards and common specifications only/);
  await bad({ drawings: [{ kind: 'photo', reference: 'x' }] }, /kind is invalid/);
  await bad({ manufacturerOperatorId: 'not-a-uuid' }, /must be a UUID/);
  // The database refuses what the service would let through: a representative without a mandate (Annex VII point 5).
  await assert.rejects(inTenant(tenantA, (c) => c.query(
    `INSERT INTO technical_documentation (tenant_id,id,packaging_id,version,manufacturer_operator_id,authorised_representative_operator_id,recorded_by)
     VALUES (openppwr_current_tenant(),$1,'PKG-1',50,$2,$3,$4)`, [randomUUID(), tenantA.manufacturerId, tenantA.representativeId, tenantA.actorId])), /representative_needs_mandate/);
  // The manufacturer must hold the manufacturer role.
  await assert.rejects(inTenant(tenantA, (c) => recordTechnicalDocumentation(c, { actorId: tenantA.actorId, packagingId: 'PKG-1', manufacturerOperatorId: tenantA.representativeId })), /foreign key/);
  // Unsupported locale: no silent fall-back.
  await assert.rejects(inTenant(tenantA, (c) => generateTechnicalDocumentation(c, { packagingId: 'PKG-1', locale: 'fr', generatedAt: GENERATED_AT })), /Unsupported locale/);
  // Append-only for the runtime principal.
  await assert.rejects(inTenant(tenantA, (c) => c.query(`UPDATE technical_documentation SET general_description = 'changed'`)), /permission denied/);
  await assert.rejects(inTenant(tenantA, (c) => c.query(`DELETE FROM technical_documentation`)), /permission denied/);
  // A change is a new version; the latest is current and the earlier one is still readable.
  const second = await inTenant(tenantA, (c) => recordTechnicalDocumentation(c, completeRecord(tenantA, { fields: { ...completeFields, intendedUse: 'Sale of sparkling water.' } })));
  assert.equal(second.version, 2);
  const current = await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1' }));
  assert.equal(current.documentation.version, 2);
  assert.equal(current.documentation.intended_use, 'Sale of sparkling water.');
  const first = await inTenant(tenantA, (c) => loadTechnicalDocumentation(c, { packagingId: 'PKG-1', version: 1 }));
  assert.equal(first.documentation.intended_use, 'Sale of still water to consumers.');
});

test('the schema: forced row-level security, runtime grant, annex comments, and the demonstration reset still works', async () => {
  const tables = ['technical_documentation', 'technical_documentation_drawings', 'technical_documentation_standards', 'technical_documentation_test_reports', 'eu_declarations_of_conformity', 'eu_declaration_signatures'];
  for (const table of tables) {
    const flags = (await database.admin.query(`SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass`, [table])).rows[0];
    assert.deepEqual(flags, { relrowsecurity: true, relforcerowsecurity: true }, table);
    assert.equal((await database.admin.query(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename = $1 AND policyname = 'tenant_isolation'`, [table])).rows[0].n, 1, table);
    const privileges = (await database.admin.query(
      `SELECT has_table_privilege('openppwr_app',$1,'SELECT') AS s, has_table_privilege('openppwr_app',$1,'INSERT') AS i,
              has_table_privilege('openppwr_app',$1,'UPDATE') AS u, has_table_privilege('openppwr_app',$1,'DELETE') AS d`, [table])).rows[0];
    assert.deepEqual(privileges, { s: true, i: true, u: false, d: false }, table);
    const uncommented = (await database.admin.query(
      `SELECT a.attname FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
          AND coalesce(col_description(a.attrelid, a.attnum), '') !~ '(Annex VII|Annex VIII|Article 39|Not an annex item)'`, [table])).rows;
    // retain_until (migration 053) carries a duty of an Article and not a point of an Annex; its comment says which.
    assert.deepEqual(uncommented.map((row) => row.attname), table === 'technical_documentation' ? ['retain_until'] : [], `${table}: every column names its annex point`);
    if (table === 'technical_documentation') {
      const comment = (await database.admin.query(
        `SELECT col_description(attrelid, attnum) AS text FROM pg_attribute WHERE attrelid = 'technical_documentation'::regclass AND attname = 'retain_until'`)).rows[0].text;
      assert.match(comment, /Article 15\(3\)/u);
    }
  }
  // The assertion of migration 046, applied to these tables: no reference to packaging with NO ACTION.
  const noAction = (await database.admin.query(
    `SELECT cl.relname FROM pg_constraint c JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_class ref ON ref.oid = c.confrelid
      WHERE c.contype = 'f' AND ref.relname = 'packaging' AND c.confdeltype = 'a' AND cl.relname = ANY ($1)`, [tables])).rows;
  assert.deepEqual(noAction, []);
  // Control: the query can fail, because a table that does reference packaging without cascade exists (composition, 042).
  const control = (await database.admin.query(
    `SELECT DISTINCT cl.relname FROM pg_constraint c JOIN pg_class cl ON cl.oid = c.conrelid JOIN pg_class ref ON ref.oid = c.confrelid
      WHERE c.contype = 'f' AND ref.relname = 'packaging' AND c.confdeltype = 'a' AND cl.relname = 'packaging_composition'`)).rows;
  assert.equal(control.length, 1);
  // Deleting packaging, which is what the reset does, removes the whole chain and does not raise.
  const id = `RESET-${randomUUID().slice(0, 8)}`;
  await database.admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,'Reset probe','sales','PL','SUP-1')`, [tenantA.tenantId, id]);
  await inTenant(tenantA, (c) => recordTechnicalDocumentation(c, completeRecord(tenantA, { packagingId: id })));
  assert.equal((await database.admin.query(`SELECT count(*)::int AS n FROM technical_documentation_drawings d JOIN technical_documentation t ON t.id = d.documentation_id WHERE t.packaging_id = $1`, [id])).rows[0].n, 3);
  await database.admin.query(`DELETE FROM packaging WHERE tenant_id = $1 AND id = $2`, [tenantA.tenantId, id]);
  for (const table of tables.slice(0, 4)) {
    const sql = table === 'technical_documentation'
      ? `SELECT count(*)::int AS n FROM technical_documentation WHERE packaging_id = $1`
      : `SELECT count(*)::int AS n FROM ${table} x WHERE NOT EXISTS (SELECT 1 FROM technical_documentation t WHERE t.id = x.documentation_id)`;
    assert.equal((await database.admin.query(sql, table === 'technical_documentation' ? [id] : [])).rows[0].n, 0, table);
  }
});
