// SPDX-License-Identifier: Apache-2.0
//
// EU declaration of conformity (Annex VIII to Regulation (EU) 2025/40) on a real PostgreSQL with migration 049 applied.
//
// The product assembles a declaration from what the manufacturer entered. It does not declare and does not decide
// conformity. The controls below can fail:
//
//   1. a complete record gives a complete declaration in English, Polish and German, unsigned until a signature is recorded;
//   2. an item that was not entered is a named gap with the annex point, never a default;
//   3. the sentence of conformity and the statement of Article 39(1) exist only when the manufacturer entered them;
//   4. another tenant sees nothing and a write with a foreign tenant_id is refused by row-level security;
//   5. German output carries the marker of the German dossier;
//   6. a document without a (matching) signature is never presented as signed.
//
// Fictional data only.

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { migrate } from '../../database/src/migrate.mjs';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { DE_REGULATORY_REVIEW_MARKER, DocumentValidationError, recordTechnicalDocumentation } from '../src/technical-documentation.mjs';
import {
  DECLARATION_STATUS, buildDeclarationOfConformity, declarationContentDigest, generateDeclarationOfConformity,
  loadDeclarationOfConformity, recordDeclarationOfConformity, recordDeclarationSignature,
} from '../src/declaration-of-conformity.mjs';

const { Pool } = pg;
const GENERATED_AT = '2026-12-21T10:00:00.000Z';
const CONFORMITY_SENTENCE = {
  en: 'is in conformity with the relevant Union harmonisation legislation',
  pl: 'jest zgodny z odpowiednimi przepisami unijnego prawodawstwa harmonizacyjnego',
  de: 'erfüllt die einschlägigen Rechtsvorschriften der Union in Bezug auf die Harmonisierung',
};
const SOLE_RESPONSIBILITY = {
  en: 'This declaration of conformity is issued under the sole responsibility of the manufacturer.',
  pl: 'Niniejsza deklaracja zgodności wydana zostaje na wyłączną odpowiedzialność wytwórcy',
  de: 'Die alleinige Verantwortung für die Ausstellung dieser Konformitätserklärung trägt der Erzeuger.',
};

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
    for (const id of ['PKG-1', 'PKG-2', 'PKG-3']) {
      await admin.query(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id) VALUES ($1,$2,$3,'sales','DE','SUP-1')`, [tenantId, id, `Fictional bottle ${id}`]);
    }
    const manufacturerId = randomUUID();
    await admin.query(
      `INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,'Fictional Manufacturer GmbH','Musterstrasse 1','10115','Berlin','DE',$3)`,
      [tenantId, manufacturerId, actorId]);
    await admin.query(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'manufacturer',$3)`, [tenantId, manufacturerId, actorId]);
    const importerId = randomUUID();
    await admin.query(
      `INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,city,country_code,created_by) VALUES ($1,$2,'Fictional Importer BV','Hoofdstraat 5','Utrecht','NL',$3)`,
      [tenantId, importerId, actorId]);
    await admin.query(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'importer',$3)`, [tenantId, importerId, actorId]);
    await admin.query('COMMIT');
    return { tenantId, actorId, manufacturerId, importerId };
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

const documentation = (tenant, packagingId, standards = true) => inTenant(tenant, (client) => recordTechnicalDocumentation(client, {
  actorId: tenant.actorId, packagingId, manufacturerOperatorId: tenant.manufacturerId, reusability: 'single_use', placedOnMarketOn: '2026-03-01',
  fields: { generalDescription: 'A fictional bottle.', intendedUse: 'Still water.' },
  standards: standards ? [{ kind: 'harmonised_standard', reference: 'EN 13427:2004', appliedScope: 'full' }, { kind: 'other_technical_specification', reference: 'ISO 6486-1' }] : [],
}));

const completeDeclaration = (tenant, packagingId, documentationId, extra = {}) => inTenant(tenant, (client) => recordDeclarationOfConformity(client, {
  actorId: tenant.actorId, packagingId, documentationId, manufacturerOperatorId: tenant.manufacturerId,
  fields: {
    declarationNumber: 'DoC-2026-0001', packagingUniqueIdentification: 'PKG-1 / type FB-05', packagingDescription: '0.5 l fictional glass bottle with steel closure.',
    additionalInformation: 'Closure supplied separately.',
  },
  otherUnionActsNoneApplicable: true, notifiedBodyApplicable: false, manufacturerConfirmsConformityDemonstrated: true,
  ...extra,
}));

const sign = (tenant, packagingId, version = null) => inTenant(tenant, (client) => recordDeclarationSignature(client, {
  actorId: tenant.actorId, packagingId, version, signedOnBehalfOf: 'Fictional Manufacturer GmbH', placeOfIssue: 'Berlin', dateOfIssue: '2026-12-21',
  signatoryName: 'Erika Mustermann', signatoryFunction: 'Managing director', signatureMethod: 'handwritten_on_printout', signatureReference: 'Archive A-12',
}));

const generate = (tenant, packagingId, locale, version = null) => inTenant(tenant, (c) => generateDeclarationOfConformity(c, { packagingId, version, locale, generatedAt: GENERATED_AT }));
const signatureRows = async (declarationId) => (await database.admin.query('SELECT count(*)::int AS n FROM eu_declaration_signatures WHERE declaration_id = $1', [declarationId])).rows[0].n;

before(async () => {
  database = await startTestDatabase('dossier-declaration');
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
test('1 and 6. a complete declaration is unsigned until a signature is recorded, in three languages', async () => {
  const doc = await documentation(tenantA, 'PKG-1');
  const declaration = await completeDeclaration(tenantA, 'PKG-1', doc.id);
  for (const locale of ['en', 'pl', 'de']) {
    const out = await generate(tenantA, 'PKG-1', locale);
    assert.equal(out.status, DECLARATION_STATUS.COMPLETE_UNSIGNED, `${locale}: ${JSON.stringify(out.gaps)}`);
    assert.deepEqual(out.gaps, []);
    assert.equal(out.signature.state, 'NONE');
    assert.ok(out.text.includes(SOLE_RESPONSIBILITY[locale]), `${locale}: Annex VIII item 3 wording`);
    assert.ok(out.text.includes(CONFORMITY_SENTENCE[locale]), `${locale}: the manufacturer entered the statement, so the sentence of item 5 is there`);
    assert.ok(out.text.includes('DoC-2026-0001') && out.text.includes('Musterstrasse 1') && out.text.includes('EN 13427:2004'));
    // Not signed means the document says so, and never says a signature is recorded.
    assert.ok(/NOT SIGNED|NIEPODPISANA|NICHT UNTERZEICHNET/u.test(out.text), `${locale}: says not signed`);
    assert.ok(!/signature recorded in the product|podpis zapisany w produkcie|Unterschrift im Produkt erfasst/u.test(out.text));
    assert.ok(out.disclaimer.length > 40);
  }
  const before = await signatureRows(declaration.id);
  assert.equal(before, 0);
  await sign(tenantA, 'PKG-1');
  assert.equal(await signatureRows(declaration.id), 1);
  for (const locale of ['en', 'pl', 'de']) {
    const out = await generate(tenantA, 'PKG-1', locale);
    assert.equal(out.status, DECLARATION_STATUS.COMPLETE_SIGNATURE_RECORDED);
    assert.equal(out.signature.state, 'RECORDED');
    assert.equal(out.signature.signatoryName, 'Erika Mustermann');
    assert.ok(out.text.includes('Erika Mustermann') && out.text.includes('2026-12-21') && out.text.includes('Archive A-12'));
  }
  // Control: the same three outputs differ by language.
  assert.notEqual((await generate(tenantA, 'PKG-1', 'en')).text, (await generate(tenantA, 'PKG-1', 'pl')).text);
});

test('2 and 3. nothing entered: every item is a named gap, and the sentence of conformity is not written', async () => {
  const doc = await documentation(tenantA, 'PKG-2', false);
  const declaration = await inTenant(tenantA, (client) => recordDeclarationOfConformity(client, {
    actorId: tenantA.actorId, packagingId: 'PKG-2', documentationId: doc.id, manufacturerOperatorId: tenantA.manufacturerId,
  }));
  assert.equal(declaration.version, 1);
  for (const locale of ['en', 'pl', 'de']) {
    const out = await generate(tenantA, 'PKG-2', locale);
    assert.equal(out.status, DECLARATION_STATUS.INCOMPLETE);
    const refs = out.gaps.map((g) => g.ref);
    for (const ref of ['Annex VIII heading, (*1)', 'Annex VIII item 1', 'Annex VIII item 4', 'Annex VIII item 5', 'Article 39(1), Annex VII point 1', 'Annex VIII item 6', 'Annex VIII item 7']) {
      assert.ok(refs.includes(ref), `${locale}: gap ${ref}; got ${refs.join(' | ')}`);
    }
    assert.ok(!refs.includes('Annex VIII item 8'), 'item 8 is optional by nature');
    assert.ok(!refs.includes('Annex VIII item 2'), 'the manufacturer is named and has an address');
    for (const e of out.items.filter((i) => i.status === 'MISSING')) assert.equal(e.value, null, `${e.ref} has no default`);
    // The product must not write a claim the manufacturer did not enter.
    assert.ok(!out.text.includes(CONFORMITY_SENTENCE[locale]), `${locale}: no conformity sentence`);
    assert.equal(out.conformityStatementByManufacturer, null);
    assert.ok(/DRAFT|SZKIC|ENTWURF/u.test(out.text), `${locale}: the document says it is a draft`);
    assert.ok(out.text.includes('[Annex VIII item 1]'));
  }
  // The gap list is the reason a signature is refused, and nothing is written when it is.
  await assert.rejects(sign(tenantA, 'PKG-2'), (error) => error instanceof DocumentValidationError && error.code === 'DECLARATION_INCOMPLETE' && error.details.length > 0);
  assert.equal(await signatureRows(declaration.id), 0, 'no signature row was created');
});

test('3. the manufacturer says "not demonstrated": no sentence of conformity and no signature', async () => {
  const doc = await documentation(tenantA, 'PKG-3');
  const declaration = await completeDeclaration(tenantA, 'PKG-3', doc.id, { manufacturerConfirmsConformityDemonstrated: false });
  const out = await generate(tenantA, 'PKG-3', 'en');
  assert.equal(out.status, DECLARATION_STATUS.INCOMPLETE);
  assert.equal(out.conformityStatementByManufacturer, false);
  assert.ok(!out.text.includes(CONFORMITY_SENTENCE.en));
  assert.ok(out.text.includes('NOT been demonstrated'));
  await assert.rejects(sign(tenantA, 'PKG-3'), (error) => error.code === 'DECLARATION_INCOMPLETE');
  assert.equal(await signatureRows(declaration.id), 0);
  // Later version, same packaging, the manufacturer now states it: a new version, the old one stays readable.
  const second = await completeDeclaration(tenantA, 'PKG-3', doc.id);
  assert.equal(second.version, 2);
  assert.equal((await generate(tenantA, 'PKG-3', 'en')).status, DECLARATION_STATUS.COMPLETE_UNSIGNED);
  assert.equal((await generate(tenantA, 'PKG-3', 'en', 1)).status, DECLARATION_STATUS.INCOMPLETE);
});

test('item-level gaps: item 2 needs an address, item 7 needs every detail when a notified body is named, item 6 needs listed specifications', async () => {
  const data = await inTenant(tenantA, (c) => loadDeclarationOfConformity(c, { packagingId: 'PKG-1' }));
  const build = (mutate) => { const copy = structuredClone(data); mutate(copy); return buildDeclarationOfConformity(copy, { locale: 'en', generatedAt: GENERATED_AT }); };
  assert.equal(build(() => {}).gaps.length, 0, 'control: unmodified data has no gap');
  assert.ok(build((d) => { d.manufacturer.address_line = null; d.manufacturer.city = null; d.manufacturer.country_code = null; d.manufacturer.postal_code = null; }).gaps.some((g) => g.ref === 'Annex VIII item 2'));
  assert.ok(build((d) => { d.documentationData.standards = []; }).gaps.some((g) => g.ref === 'Annex VIII item 6'));
  const notified = build((d) => { d.declaration.notified_body_applicable = true; d.declaration.notified_body_name = 'NB 0000'; });
  const notifiedRefs = notified.gaps.filter((g) => g.ref === 'Annex VIII item 7');
  assert.equal(notifiedRefs.length, 4, 'address, number, intervention and certificate details are still missing');
  assert.ok(build((d) => { d.declaration.notified_body_applicable = null; }).gaps.some((g) => g.ref === 'Annex VIII item 7'));
  assert.ok(build((d) => { d.declaration.declaration_number = '   '; }).gaps.some((g) => g.ref === 'Annex VIII heading, (*1)'), 'a blank value is missing');
  // Technical documentation incomplete: a warning, not silence.
  const warned = build((d) => { d.documentationData.documentation.general_description = null; });
  assert.ok(warned.warnings.length === 1 && warned.technicalDocumentation.status === 'INCOMPLETE');
  assert.equal(build(() => {}).warnings.length, 1, 'the complete declaration still points at technical documentation with missing items (only two were entered in this fixture)');
});

test('6. a signature bound to other content is not presented as a signature', async () => {
  const before = await generate(tenantA, 'PKG-1', 'en');
  assert.equal(before.status, DECLARATION_STATUS.COMPLETE_SIGNATURE_RECORDED, 'control: the signature matches while the content is unchanged');
  // Tamper as the owner (the runtime role cannot): the description the signature was bound to changes.
  await database.admin.query(`UPDATE eu_declarations_of_conformity SET packaging_description = 'A different packaging than the one signed' WHERE tenant_id = $1 AND packaging_id = 'PKG-1'`, [tenantA.tenantId]);
  try {
    for (const locale of ['en', 'pl', 'de']) {
      const out = await generate(tenantA, 'PKG-1', locale);
      assert.equal(out.status, DECLARATION_STATUS.SIGNATURE_DIGEST_MISMATCH);
      assert.equal(out.signature.state, 'DIGEST_MISMATCH');
      assert.ok(!/signature recorded in the product|podpis zapisany w produkcie|Unterschrift im Produkt erfasst/u.test(out.text), `${locale}: not presented as signed`);
      assert.ok(!out.text.includes('Erika Mustermann'));
    }
  } finally {
    await database.admin.query(`UPDATE eu_declarations_of_conformity SET packaging_description = '0.5 l fictional glass bottle with steel closure.' WHERE tenant_id = $1 AND packaging_id = 'PKG-1'`, [tenantA.tenantId]);
  }
  assert.equal((await generate(tenantA, 'PKG-1', 'en')).status, DECLARATION_STATUS.COMPLETE_SIGNATURE_RECORDED, 'restored content matches again');
  assert.match(declarationContentDigest({ version: 1 }), /^[0-9a-f]{64}$/u);
});

test('4. another tenant sees nothing and a write with a foreign tenant_id is refused by row-level security', async () => {
  assert.equal(await inTenant(tenantB, (c) => loadDeclarationOfConformity(c, { packagingId: 'PKG-1' })), null);
  await assert.rejects(generate(tenantB, 'PKG-1', 'en'), (error) => error.code === 'DOCUMENT_NOT_FOUND');
  assert.ok(await inTenant(tenantA, (c) => loadDeclarationOfConformity(c, { packagingId: 'PKG-1' })), 'control: tenant A still sees it');
  assert.equal((await inTenant(tenantB, (c) => c.query('SELECT count(*)::int AS n FROM eu_declarations_of_conformity'))).rows[0].n, 0);
  assert.equal((await inTenant(tenantB, (c) => c.query('SELECT count(*)::int AS n FROM eu_declaration_signatures'))).rows[0].n, 0);
  const aDeclaration = (await database.admin.query(`SELECT id, documentation_id FROM eu_declarations_of_conformity WHERE tenant_id = $1 AND packaging_id = 'PKG-1'`, [tenantA.tenantId])).rows[0];
  await assert.rejects(inTenant(tenantB, (c) => c.query(
    `INSERT INTO eu_declarations_of_conformity (tenant_id,id,packaging_id,version,documentation_id,manufacturer_operator_id,recorded_by) VALUES ($1,$2,'PKG-1',9,$3,$4,$5)`,
    [tenantA.tenantId, randomUUID(), aDeclaration.documentation_id, tenantA.manufacturerId, tenantB.actorId])), /row-level security/);
  await assert.rejects(inTenant(tenantB, (c) => c.query(
    `INSERT INTO eu_declaration_signatures (tenant_id,id,declaration_id,signed_on_behalf_of,place_of_issue,date_of_issue,signatory_name,signatory_function,signature_method,content_sha256,recorded_by)
     VALUES ($1,$2,$3,'x','x','2026-12-21','x','x','handwritten_on_printout',$4,$5)`,
    [tenantA.tenantId, randomUUID(), aDeclaration.id, 'a'.repeat(64), tenantB.actorId])), /row-level security/);
  // B cannot attach a declaration to A's documentation: the composite foreign key carries tenant_id.
  await assert.rejects(inTenant(tenantB, (c) => recordDeclarationOfConformity(c, {
    actorId: tenantB.actorId, packagingId: 'PKG-1', documentationId: aDeclaration.documentation_id, manufacturerOperatorId: tenantB.manufacturerId })), /foreign key/);
  // And a declaration cannot point at the documentation of ANOTHER packaging of the same tenant.
  const otherPackagingDocumentation = (await database.admin.query(`SELECT id FROM technical_documentation WHERE tenant_id = $1 AND packaging_id = 'PKG-2'`, [tenantA.tenantId])).rows[0].id;
  await assert.rejects(inTenant(tenantA, (c) => recordDeclarationOfConformity(c, {
    actorId: tenantA.actorId, packagingId: 'PKG-1', documentationId: otherPackagingDocumentation, manufacturerOperatorId: tenantA.manufacturerId })), /foreign key/);
});

test('5. German output carries the marker of the German dossier, English and Polish do not', async () => {
  const output = {};
  for (const locale of ['en', 'pl', 'de']) output[locale] = await generate(tenantA, 'PKG-1', locale);
  assert.equal(output.de.regulatoryReview, DE_REGULATORY_REVIEW_MARKER);
  assert.ok(output.de.text.includes(DE_REGULATORY_REVIEW_MARKER));
  assert.equal(output.en.regulatoryReview, null);
  assert.equal(output.pl.regulatoryReview, null);
  assert.ok(!output.en.text.includes(DE_REGULATORY_REVIEW_MARKER) && !output.pl.text.includes(DE_REGULATORY_REVIEW_MARKER));
  // Also on an incomplete German declaration.
  assert.ok((await generate(tenantA, 'PKG-2', 'de')).text.includes(DE_REGULATORY_REVIEW_MARKER));
});

test('input validation and database constraints', async () => {
  const doc = (await database.admin.query(`SELECT id FROM technical_documentation WHERE tenant_id = $1 AND packaging_id = 'PKG-1'`, [tenantA.tenantId])).rows[0].id;
  const bad = (changes, pattern) => assert.rejects(inTenant(tenantA, (c) => recordDeclarationOfConformity(c, {
    actorId: tenantA.actorId, packagingId: 'PKG-1', documentationId: doc, manufacturerOperatorId: tenantA.manufacturerId, ...changes })), pattern);
  await bad({ fields: { unknown: 'x' } }, /unknown field/);
  await bad({ otherUnionActsNoneApplicable: false }, /true or omitted/);
  await bad({ otherUnionActsNoneApplicable: true, fields: { otherUnionActsReference: 'Directive 2009/48/EC' } }, /not both/);
  await bad({ notifiedBodyApplicable: false, fields: { notifiedBodyName: 'NB 1234' } }, /only when notifiedBodyApplicable is true/);
  await bad({ manufacturerConfirmsConformityDemonstrated: 'yes' }, /true, false or omitted/);
  await bad({ manufacturerOperatorId: tenantA.importerId }, /foreign key/);
  await bad({ authorisedRepresentativeOperatorId: tenantA.manufacturerId }, /foreign key|representative_distinct/);
  // The database refuses the same conflicts without the service.
  await assert.rejects(inTenant(tenantA, (c) => c.query(
    `INSERT INTO eu_declarations_of_conformity (tenant_id,id,packaging_id,version,documentation_id,manufacturer_operator_id,notified_body_applicable,notified_body_name,recorded_by)
     VALUES (openppwr_current_tenant(),$1,'PKG-1',70,$2,$3,false,'NB 1',$4)`, [randomUUID(), doc, tenantA.manufacturerId, tenantA.actorId])), /item7_consistent/);
  await assert.rejects(inTenant(tenantA, (c) => c.query(
    `INSERT INTO eu_declarations_of_conformity (tenant_id,id,packaging_id,version,documentation_id,manufacturer_operator_id,other_union_acts_none_applicable,recorded_by)
     VALUES (openppwr_current_tenant(),$1,'PKG-1',71,$2,$3,false,$4)`, [randomUUID(), doc, tenantA.manufacturerId, tenantA.actorId])), /other_union_acts_none_applic/);
  // Signature input: every field of the Annex VIII block is required.
  await assert.rejects(inTenant(tenantA, (c) => recordDeclarationSignature(c, { actorId: tenantA.actorId, packagingId: 'PKG-1', signedOnBehalfOf: 'X', placeOfIssue: 'Y', dateOfIssue: '2026-12-21', signatoryName: ' ', signatoryFunction: 'Z', signatureMethod: 'handwritten_on_printout' })), /signatoryName is required/);
  await assert.rejects(inTenant(tenantA, (c) => recordDeclarationSignature(c, { actorId: tenantA.actorId, packagingId: 'PKG-1', signedOnBehalfOf: 'X', placeOfIssue: 'Y', dateOfIssue: '2026-12-21', signatoryName: 'N', signatoryFunction: 'Z', signatureMethod: 'stamp' })), /signatureMethod is invalid/);
  await assert.rejects(inTenant(tenantA, (c) => recordDeclarationSignature(c, { actorId: tenantA.actorId, packagingId: 'NO-SUCH', signedOnBehalfOf: 'X', placeOfIssue: 'Y', dateOfIssue: '2026-12-21', signatoryName: 'N', signatoryFunction: 'Z', signatureMethod: 'handwritten_on_printout' })), (error) => error.code === 'DOCUMENT_NOT_FOUND');
  // Append-only for the runtime principal.
  await assert.rejects(inTenant(tenantA, (c) => c.query(`UPDATE eu_declarations_of_conformity SET additional_information = 'x'`)), /permission denied/);
  await assert.rejects(inTenant(tenantA, (c) => c.query(`DELETE FROM eu_declaration_signatures`)), /permission denied/);
  await assert.rejects(generate(tenantA, 'PKG-1', 'fr'), /Unsupported locale/);
});
