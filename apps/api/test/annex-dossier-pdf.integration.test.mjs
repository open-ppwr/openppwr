// L5: the Annex VII technical documentation and the Annex VIII declaration as PDF through the API, and inside the dossier ZIP.
//
// Shows: `?format=pdf` returns a PDF on both routes and the old formats and refusals are unchanged; a dossier generated
// after the documents were recorded carries them (PDF and JSON per packaging) in the ZIP and in the checksum manifest;
// a packaging with no recorded document contributes none; the four stored artifact types are unchanged.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { createPool, migrate } from '@openppwr/database';
import { createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { createApp, createVerifiedContext } from '../src/app.mjs';
import { freezeReview, generateDossier, loadLegacyDemoCatalogue, makeClient, reassessGap, runAssessment, startTestAssessor } from './v2-client.mjs';

let database; let pool; let workerPool; let server; let baseUrl; let identities; let client; let assessor;
const storageRoot = resolve('.runtime-test', `annex-dossier-pdf-${randomUUID()}`);
const ids = {};

async function call(path, { method = 'GET', as = 'compliance_manager', body, headers = {} } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { authorization: `Bearer ${identities[as].token}`, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let parsed = null;
  try { parsed = JSON.parse(buffer.toString('utf8')); } catch { parsed = null; }
  return { status: response.status, body: parsed, buffer, headers: response.headers };
}

const fields = {
  applicableRequirementsStatement: 'Articles 5, 6, 7 and 9 apply.', riskAnalysisOfNonConformity: 'Risk of exceeding the lead limit.',
  generalDescription: 'A fictional bottle.', intendedUse: 'Sale of water.', conceptualDesignDescription: 'Cylindrical bottle.',
  materialsOfComponentsDescription: 'Body: glass.', drawingsExplanations: 'Drawing BTL-001.', assessmentsDescription: 'Assessed.',
  manufacturingControlDescription: 'Control plan CP-7.',
};

before(async () => {
  database = await startTestDatabase('api-annex-dossier-pdf');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  workerPool = createPool(database.workerUrl);
  const secret = randomBytes(24).toString('hex');
  const app = createApp({ pool, bootstrapToken: secret, storageRoot });
  await new Promise((resolveListen) => { server = app.listen(0, '127.0.0.1', resolveListen); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const created = await fetch(`${baseUrl}/v2/bootstrap`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-openppwr-bootstrap-token': secret }, body: '{}' });
  identities = (await created.json()).identities;
  client = makeClient({ baseUrl, tokenOf: (role) => identities[role].token });
  assessor = startTestAssessor(database);
  // The demonstration rule reads the legacy columns, which the 1.4.0 database carries and a file of version 2 does not write (see v2-client.mjs).
  const loaded = await loadLegacyDemoCatalogue(client, database, { key: 'annex-dossier-pdf' });
  assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
  const listed = await fetch(`${baseUrl}/v2/evidence-requirements`, { headers: { authorization: `Bearer ${identities.evidence_contributor.token}` } });
  const requirements = [...new Map((await listed.json()).items.map((item) => [item.supplier_id, item])).values()];
  const worker = await createVerifiedContext(pool, identities.worker.token);
  for (const requirement of requirements) {
    const form = new FormData();
    form.set('requirementId', requirement.id); form.set('supplierId', requirement.supplier_id); form.set('evidenceType', requirement.evidence_type);
    form.set('file', new Blob([Buffer.from(`%PDF-1.4\nSynthetic ${requirement.supplier_id}\n`)], { type: 'application/pdf' }), `declaration-${requirement.supplier_id}.pdf`);
    const uploaded = await fetch(`${baseUrl}/v2/evidence`, { method: 'POST', headers: { authorization: `Bearer ${identities.evidence_contributor.token}` }, body: form });
    const uploadedBody = await uploaded.json();
    assert.equal(uploaded.status, 202);
    assert.equal((await processNextScanJob({ pool: workerPool, identity: worker, storageRoot, scanner: new VerdictStubScanner({ runtime: 'test' }) })).scanStatus, 'clean');
    assert.equal((await call(`/v2/evidence/${uploadedBody.id}/review`, { as: 'evidence_reviewer', method: 'POST', body: { decision: 'accepted' } })).status, 200);
  }
  // Close every gap so the review can be frozen.
  assert.equal((await runAssessment(client, assessor)).status, 201);
  for (const gap of (await call('/v2/gaps')).body.items) {
    assert.equal((await call(`/v2/gaps/${gap.id}/assign`, { method: 'POST', body: { ownerId: identities.compliance_manager.id } })).status, 200);
    const remediated = await call(`/v2/gaps/${gap.id}/remediate`, { method: 'POST', body: { notes: 'Synthetic correction', packagingPatch: { recycledContentPct: 40 } } });
    assert.equal(remediated.status, 200, JSON.stringify(remediated.body));
    const reassessed = await reassessGap(client, assessor, gap.id);
    assert.equal(reassessed.status, 201, JSON.stringify(reassessed.body));
    assert.equal(reassessed.body.results[0].outcome, 'PASS');
  }
  const packagingRows = (await database.admin.query('SELECT id FROM packaging ORDER BY id')).rows;
  ids.withDocs = packagingRows[0].id;
  ids.withoutDocs = packagingRows[1].id;
  const operator = await call('/v2/economic-operators', { as: 'packaging_editor', method: 'POST', body: { legalName: 'Zażółć Hersteller GmbH', address: { line: 'Musterstrasse 1', postalCode: '10115', city: 'Berlin', countryCode: 'DE' } } });
  assert.equal(operator.status, 201, JSON.stringify(operator.body));
  assert.equal((await call(`/v2/economic-operators/${operator.body.id}/roles`, { as: 'packaging_editor', method: 'POST', body: { role: 'manufacturer' } })).status, 201);
  ids.manufacturer = operator.body.id;
  const documentation = await call(`/v2/packaging/${ids.withDocs}/technical-documentation`, { as: 'packaging_editor', method: 'POST', body: { manufacturerOperatorId: ids.manufacturer, reusability: 'single_use', placedOnMarketOn: '2026-03-01', fields, drawings: [{ kind: 'conceptual_design', reference: 'BTL-000' }, { kind: 'manufacturing_drawing', reference: 'BTL-001' }, { kind: 'scheme', reference: 'S-1' }], standards: [{ kind: 'harmonised_standard', reference: 'EN 13427:2004', appliedScope: 'full' }, { kind: 'other_technical_specification', reference: 'ISO 6486-1' }], testReports: [{ reference: 'LAB-2026-0042' }] } });
  assert.equal(documentation.status, 201, JSON.stringify(documentation.body));
  const declaration = await call(`/v2/packaging/${ids.withDocs}/declaration-of-conformity`, { method: 'POST', body: { documentationId: documentation.body.id, manufacturerOperatorId: ids.manufacturer, fields: { declarationNumber: 'DoC-1', packagingUniqueIdentification: 'PKG / type FB-05', packagingDescription: 'A fictional bottle.' }, otherUnionActsNoneApplicable: true, notifiedBodyApplicable: false, manufacturerConfirmsConformityDemonstrated: true } });
  assert.equal(declaration.status, 201, JSON.stringify(declaration.body));
  ids.documentation = documentation.body.id;
  // The documents feed the assessment (migration 085): the results are recomputed after they were recorded, so that the freeze below is not stale.
  assert.equal((await runAssessment(client, assessor)).status, 201);
});

after(async () => {
  server?.closeAllConnections?.();
  await new Promise((resolveClose) => server?.close(resolveClose));
  await pool?.end(); await workerPool?.end(); await assessor?.stop(); await database?.stop();
  await rm(storageRoot, { recursive: true, force: true });
});

test('the .pdf paths return a PDF for both documents, in every locale; json, text and refusals are unchanged', async () => {
  for (const route of ['technical-documentation', 'declaration-of-conformity']) {
    for (const locale of ['en', 'pl', 'de']) {
      // Version 2: the PDF is the path with the extension `.pdf`, `format` is no parameter.
      const response = await call(`/v2/packaging/${ids.withDocs}/${route}.pdf?locale=${locale}`, { as: 'read_only_auditor' });
      assert.equal(response.status, 200, `${route} ${locale}`);
      assert.match(response.headers.get('content-type'), /^application\/pdf/u);
      assert.match(response.headers.get('content-disposition'), new RegExp(`${route}-v1-${locale}\\.pdf`, 'u'));
      assert.equal(response.buffer.subarray(0, 5).toString(), '%PDF-');
    }
    assert.equal((await call(`/v2/packaging/${ids.withDocs}/${route}`)).body.kind, route === 'technical-documentation' ? 'technical-documentation' : 'eu-declaration-of-conformity');
    assert.equal((await call(`/v2/packaging/${ids.withDocs}/${route}.txt`)).status, 200);
    // A query parameter the route does not take is refused before the handler: 400 in version 2 (was 422 for a bad `format` value).
    assert.equal((await call(`/v2/packaging/${ids.withDocs}/${route}?format=xml`)).status, 400, 'an unknown parameter is refused');
    assert.equal((await call(`/v2/packaging/${ids.withDocs}/${route}?format[]=pdf`)).status, 400, 'array form is refused');
    const absent = await call(`/v2/packaging/${ids.withoutDocs}/${route}.pdf`);
    assert.equal(absent.status, 404, 'no recorded document: no PDF');
    assert.ok(!absent.buffer.subarray(0, 5).toString().startsWith('%PDF'));
  }
});

test('the dossier ZIP and its manifest carry the recorded annex documents of the packaging that has them, and only those', async () => {
  const frozen = await freezeReview(client, assessor, { locale: 'pl' });
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body));
  const generated = await generateDossier(client, frozen.body.id);
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  assert.deepEqual(generated.body.artifacts.map((a) => a.artifactType).sort(), ['json', 'manifest', 'pdf', 'zip'], 'stored artifact types are unchanged');
  // The v2 answer of the dossier carries no `annexDocuments` count; the four annex files are asserted on the manifest below.
  const download = async (type) => {
    const artifact = generated.body.artifacts.find((a) => a.artifactType === type);
    const response = await call(`/v2/dossiers/${artifact.id}/download`, { as: 'read_only_auditor' });
    assert.equal(response.status, 200);
    assert.equal(createHash('sha256').update(response.buffer).digest('hex'), artifact.sha256);
    return response.buffer;
  };
  const manifest = JSON.parse((await download('manifest')).toString('utf8'));
  const names = manifest.files.map((f) => f.name);
  for (const doc of ['technical-documentation', 'declaration-of-conformity']) {
    for (const ext of ['pdf', 'json']) {
      const entry = manifest.files.find((f) => f.name === `annex/${ids.withDocs}/${doc}.${ext}`);
      assert.ok(entry && /^[0-9a-f]{64}$/u.test(entry.sha256) && entry.sizeBytes > 0, `${doc}.${ext} in manifest`);
    }
  }
  assert.equal(names.filter((n) => n.startsWith('annex/')).length, 4);
  assert.ok(!names.some((n) => n.includes(ids.withoutDocs)), 'no annex entry for a packaging without documents');
  const zip = await download('zip');
  assert.ok(zip.includes(Buffer.from(`annex/${ids.withDocs}/declaration-of-conformity.pdf`)));
  // An old dossier (no annex entries) is still a valid manifest: the rule is the same one for every file.
  assert.ok(names.includes('dossier.json') && names.includes('dossier.pdf'));
});

test('R2-06: the annex documents of a dossier are the ones of the freeze, not of the day it is generated', async () => {
  const frozen = await freezeReview(client, assessor, { locale: 'en' });
  assert.equal(frozen.status, 201, JSON.stringify(frozen.body));
  // After the freeze: a new version of the documentation and of the declaration, and a signature on the declaration of the freeze.
  const changedFields = { ...fields, generalDescription: 'CHANGED AFTER THE FREEZE' };
  const documentation = await call(`/v2/packaging/${ids.withDocs}/technical-documentation`, { as: 'packaging_editor', method: 'POST', body: { manufacturerOperatorId: ids.manufacturer, reusability: 'single_use', placedOnMarketOn: '2026-03-01', fields: changedFields, drawings: [{ kind: 'conceptual_design', reference: 'BTL-000' }, { kind: 'manufacturing_drawing', reference: 'BTL-001' }, { kind: 'scheme', reference: 'S-1' }], standards: [{ kind: 'harmonised_standard', reference: 'EN 13427:2004', appliedScope: 'full' }, { kind: 'other_technical_specification', reference: 'ISO 6486-1' }], testReports: [{ reference: 'LAB-2026-0042' }] } });
  assert.equal(documentation.status, 201, JSON.stringify(documentation.body));
  const declaration = await call(`/v2/packaging/${ids.withDocs}/declaration-of-conformity`, { method: 'POST', body: { documentationId: documentation.body.id, manufacturerOperatorId: ids.manufacturer, fields: { declarationNumber: 'DoC-2-AFTER', packagingUniqueIdentification: 'PKG / type FB-05', packagingDescription: 'A fictional bottle.' }, otherUnionActsNoneApplicable: true, notifiedBodyApplicable: false, manufacturerConfirmsConformityDemonstrated: true } });
  assert.equal(declaration.status, 201, JSON.stringify(declaration.body));
  const signed = await call(`/v2/packaging/${ids.withDocs}/declaration-of-conformity/signatures`, { method: 'POST', body: { version: 1, signedOnBehalfOf: 'Fictional Manufacturer GmbH', placeOfIssue: 'Berlin', dateOfIssue: '2026-12-21', signatoryName: 'Erika Mustermann', signatoryFunction: 'Managing director', signatureMethod: 'handwritten_on_printout' } });
  assert.equal(signed.status, 201, JSON.stringify(signed.body));
  // Control: today's documents are the new ones (so the test would see them if the dossier took them).
  assert.match(JSON.stringify((await call(`/v2/packaging/${ids.withDocs}/technical-documentation`)).body), /CHANGED AFTER THE FREEZE/u);

  const generated = await generateDossier(client, frozen.body.id);
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  const zipArtifact = generated.body.artifacts.find((a) => a.artifactType === 'zip');
  const zip = (await call(`/v2/dossiers/${zipArtifact.id}/download`, { as: 'read_only_auditor' })).buffer;
  const manifestArtifact = generated.body.artifacts.find((a) => a.artifactType === 'manifest');
  const manifest = JSON.parse((await call(`/v2/dossiers/${manifestArtifact.id}/download`, { as: 'read_only_auditor' })).buffer.toString('utf8'));
  assert.equal(manifest.files.filter((f) => f.name.startsWith('annex/')).length, 4);
  // The stored ZIP is not compressed: the JSON annexes are readable in it.
  const text = zip.toString('latin1');
  assert.ok(!text.includes('CHANGED AFTER THE FREEZE'), 'the documentation of the dossier is the version of the freeze');
  assert.ok(!text.includes('DoC-2-AFTER'), 'the declaration of the dossier is the version of the freeze');
  assert.ok(text.includes('DoC-1'), 'and it is version 1');
  assert.ok(!text.includes('Erika Mustermann'), 'a signature recorded after the freeze is not in the dossier');
});
