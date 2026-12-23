// The bulk readers of `assessment-bulk-inputs.mjs` against the per-packaging readers the registers' own routes use. A result that
// differs between a route and the assessment would show one number to a person and decide another, so every packaging of a seeded
// catalogue must give the same inputs both ways: EPR (`loadRuleInputs`), re-use system (`loadReuseSystemResult`) and minimisation
// (`loadMinimisationResult`). The catalogue has a positive case for each input AND empty packaging (the negative control: the
// readers must not invent a record), a corrected system (the correction graph is walked in both directions) and a second tenant.
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/assessment-bulk-inputs.integration.test.mjs

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createPool, migrate, withTenantTransaction } from '@openppwr/database';
import { startTestDatabase } from '../../../scripts/testing/embedded-postgres.mjs';
import { loadEprInputsForRun, loadMinimisationInputsForRun, loadReuseSystemInputsForRun } from '../src/assessment-bulk-inputs.mjs';
import { loadRuleInputs } from '../src/epr-service.mjs';
import { loadMinimisationResult } from '../src/minimisation-service.mjs';
import { loadReuseSystemResult } from '../src/reuse-systems-service.mjs';
import { computeEprRuleInputs } from '../../../packages/packaging-master/src/epr.mjs';
import { minimisationInputs } from '../../../packages/packaging-master/src/minimisation.mjs';
import { reuseSystemInputs } from '../../../packages/packaging-master/src/reuse-systems.mjs';

let database; let pool; let tenantId; let otherTenantId; let actorId; let producer; let participant;
const AT = new Date('2026-12-22T12:00:00.000Z');
const admin = (sql, values = []) => database.admin.query(sql, values);
const IDS = ['P-EMPTY', 'P-EPR', 'P-EPR-PRO', 'P-REUSE', 'P-REUSE-CORRECTED', 'P-REUSE-OPEN', 'P-MIN', 'P-MIN-FEATURE'];
const system = { a: randomUUID(), b1: randomUUID(), b2: randomUUID(), c: randomUUID() };

before(async () => {
  database = await startTestDatabase('api-bulk-inputs');
  await migrate(database.adminUrl);
  pool = createPool(database.runtimeUrl);
  tenantId = randomUUID(); otherTenantId = randomUUID(); actorId = randomUUID();
  for (const id of [tenantId, otherTenantId]) {
    await admin('INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,$3,$4)', [id, `bulk-${randomUUID().slice(0, 8)}`, 'Bulk (fictional)', 'Synthetic.']);
    await admin(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'SUP','Supplier')`, [id]);
  }
  for (const id of IDS) {
    await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,reusable,volume_cm3) VALUES ($1,$2,$2,'sales','DE','SUP',$3,500)`, [tenantId, id, id.startsWith('P-REUSE')]);
  }
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,reusable) VALUES ($1,'P-OTHER','x','sales','DE','SUP',true)`, [otherTenantId]);
  const operator = async (name) => {
    const id = randomUUID();
    await admin(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,$3,'Musterstrasse 1','10115','Berlin','DE',$4)`, [tenantId, id, name, actorId]);
    await admin(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'manufacturer',$3)`, [tenantId, id, actorId]);
    return id;
  };
  producer = await operator('Fictional Producer'); participant = await operator('Fictional Participant');

  // EPR: first market DE with a producer and a registration; a second packaging whose producer entrusted a PRO.
  for (const id of ['P-EPR', 'P-EPR-PRO']) {
    await admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','first_market','2025-03-01','recorded',$3)`, [tenantId, id, actorId]);
    const market = (await admin(`SELECT id FROM packaging_markets WHERE tenant_id=$1 AND packaging_id=$2 AND country_code='FR'`, [tenantId, id])).rows[0].id;
    await admin(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'FR',$4,true,$5)`, [tenantId, id, market, producer, actorId]);
  }
  await admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,registration_number,fulfilment_mode,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','art_3_1_15_d','FR-1','individual',$3)`, [tenantId, producer, actorId]);
  await admin(`INSERT INTO epr_end_user_information (tenant_id,id,operator_id,country_code,item,state,channel,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','art_55_1_a_prevention_role','provided','signposting',$3)`, [tenantId, producer, actorId]);
  await admin(`INSERT INTO epr_end_user_information (tenant_id,id,operator_id,country_code,item,state,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','art_55_1_b_reuse_arrangements','not_provided',$3)`, [tenantId, producer, actorId]);

  // Re-use systems: a closed loop (A), a system corrected once (B1 -> B2), an open loop (C).
  for (const [id, loop, supersedes] of [[system.a, 'closed_loop', null], [system.b1, 'open_loop', null], [system.b2, 'closed_loop', system.b1], [system.c, 'open_loop', null]]) {
    await admin(`INSERT INTO reuse_systems (tenant_id,id,system_name,loop_type,supersedes_id,recorded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [tenantId, id, `System ${loop}`, loop, supersedes, actorId]);
  }
  for (const [packaging, systemId] of [['P-REUSE', system.a], ['P-REUSE-CORRECTED', system.b1], ['P-REUSE-OPEN', system.c]]) {
    await admin(`INSERT INTO packaging_reuse_declarations (tenant_id,id,packaging_id,reuse_system_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,$4)`, [tenantId, packaging, systemId, actorId]);
    await admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE','first_market','2026-01-01','recorded',$3)`, [tenantId, packaging, actorId]);
  }
  // Statements are made against the row they were made on; after the correction a result reads across the whole chain.
  await admin(`INSERT INTO reuse_system_facts (tenant_id,id,reuse_system_id,has_system_operator,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,true,DATE '2026-06-01',$3)`, [tenantId, system.b1, actorId]);
  await admin(`INSERT INTO reuse_system_markets (tenant_id,id,reuse_system_id,country_code,has_collection_incentive,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE',true,DATE '2026-06-01',$3)`, [tenantId, system.b2, actorId]);
  await admin(`INSERT INTO reuse_system_markets (tenant_id,id,reuse_system_id,country_code,has_collection_incentive,uses_existing_system,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,'DE',false,false,DATE '2026-06-01',$3)`, [tenantId, system.a, actorId]);
  await admin(`INSERT INTO reuse_system_requirements (tenant_id,id,reuse_system_id,requirement_point,is_met,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,'part_a_1_a_governance_structure',false,DATE '2026-06-01',$3)`, [tenantId, system.a, actorId]);
  await admin(`INSERT INTO reuse_system_confirmations (tenant_id,id,reuse_system_id,participant_operator_id,participant_action,confirmation_status,requested_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'fills','requested',DATE '2026-06-01',$4)`, [tenantId, system.a, participant, actorId]);

  // Minimisation.
  await admin(`INSERT INTO minimisation_assessments (tenant_id,id,packaging_id,assessed_on,minimum_volume_cm3,perceived_volume_feature,recorded_by) VALUES ($1,gen_random_uuid(),'P-MIN',DATE '2026-06-01',400,false,$2)`, [tenantId, actorId]);
  await admin(`INSERT INTO minimisation_assessments (tenant_id,id,packaging_id,assessed_on,perceived_volume_feature,perceived_volume_feature_description,recorded_by) VALUES ($1,gen_random_uuid(),'P-MIN-FEATURE',DATE '2026-06-01',true,'A false bottom.',$2)`, [tenantId, actorId]);
  await admin(`INSERT INTO minimisation_assessment_criteria (tenant_id,id,packaging_id,criterion,reasons_description,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),'P-MIN','logistics','Pallet pattern needs this wall.',DATE '2026-06-01',$2)`, [tenantId, actorId]);
});

after(async () => { await pool?.end(); await database?.stop(); });

const asTenant = (operation) => withTenantTransaction(pool, { tenantId, actorId }, operation);

test('EPR inputs: the bulk reader and the per-packaging reader agree for every packaging, and the seeded cases are not all empty', async () => {
  const bulk = await asTenant((client) => loadEprInputsForRun(client, tenantId, null, { at: AT }));
  const scoped = await asTenant((client) => loadEprInputsForRun(client, tenantId, ['P-EPR', 'P-EMPTY'], { at: AT }));
  let informative = 0;
  for (const id of IDS) {
    const single = (await loadRuleInputs(pool, { tenantId, actorId }, id, { at: AT })).inputs;
    // A packaging with no market and no reference is not in the map; the assessment answers it as an empty record.
    // The bulk reader also carries the two Article 44(12) inputs (registration changes); the per-packaging route does not, so they are set aside here.
    const { 'derived.eprRegistrationChangeCount': changes, 'derived.eprRegistrationChangesNotified': notified, 'derived.eprAuthorisationChangeCount': authorisationChanges, 'derived.eprAuthorisationChangesNotified': authorisationNotified, ...rest } = bulk.get(id) ?? { 'derived.eprRegistrationChangeCount': 0, 'derived.eprRegistrationChangesNotified': null, ...computeEprRuleInputs({ at: AT }).inputs };
    assert.deepEqual(rest, single, id);
    assert.equal(changes, 0, `${id}: no producer status was corrected`);
    assert.equal(notified, null, id);
    assert.equal(authorisationChanges ?? 0, 0, `${id}: no authorisation change was recorded`);
    assert.equal(authorisationNotified ?? null, null, id);
    if (Object.values(single).some((value) => value !== null)) informative += 1;
  }
  assert.deepEqual(scoped.get('P-EPR'), bulk.get('P-EPR'), 'a scoped run gives the same inputs as a full run');
  assert.ok(informative >= 2, 'the seed must produce non-null EPR inputs (positive control)');
  assert.ok(!bulk.has('P-OTHER'), 'another tenant is invisible');
});

test('re-use system inputs: the bulk reader equals the per-packaging reader, including a corrected system', async () => {
  const rows = (await admin(`SELECT id, reusable, volume_cm3 FROM packaging WHERE tenant_id = $1 ORDER BY id`, [tenantId])).rows;
  const bulk = await asTenant((client) => loadReuseSystemInputsForRun(client, tenantId, rows, { at: AT }));
  let informative = 0;
  for (const row of rows) {
    const single = reuseSystemInputs(await asTenant((client) => loadReuseSystemResult(client, tenantId, row.id, { at: AT })));
    assert.deepEqual(bulk.get(row.id), single, row.id);
    if (single['derived.reuseSystemLoopType'] !== null) informative += 1;
  }
  assert.equal(informative, 3, 'three packaging declare a system (positive control)');
  assert.equal(bulk.get('P-REUSE-CORRECTED')['derived.reuseSystemLoopType'], 'closed_loop', 'the correction wins over the row declared on');
  assert.equal(bulk.get('P-EMPTY')['derived.reuseSystemLoopType'], null);
});

test('minimisation inputs: the bulk reader equals the per-packaging reader', async () => {
  const rows = (await admin(`SELECT id, reusable, volume_cm3 FROM packaging WHERE tenant_id = $1 ORDER BY id`, [tenantId])).rows;
  const bulk = await asTenant((client) => loadMinimisationInputsForRun(client, tenantId, rows, { at: AT }));
  let informative = 0;
  for (const row of rows) {
    const single = minimisationInputs(await asTenant((client) => loadMinimisationResult(client, tenantId, row.id, { at: AT })));
    assert.deepEqual(bulk.get(row.id), single, row.id);
    if (single['derived.minimisationApparentFeatureUnexceptedCount'] !== null) informative += 1;
  }
  assert.ok(informative >= 1, 'an assessment with a stated feature produces a count (positive control)');
});

// Review R1b N6 and review R1 W14: the route of the packaging and the assessment run read the same function, and a file counts
// only when it is of the type the rule requires, belongs to the packaging, is accepted, clean, unexpired and not replaced. The
// test writes `evidence_id` (the equivalence test above writes none), so the two readers are compared on a file that matters.
test('minimisation evidence: the route and the run agree, and only the right file counts (negative controls for each way a file can be wrong)', async () => {
  await admin(`INSERT INTO rule_versions (tenant_id, rule_id, version, source_reference, publication_date, effective_from, lifecycle_status, reviewer_status, required_inputs, required_evidence, applicability, checks, explanation_keys)
               VALUES ($1,'R-FIXTURE','1.0.0','fixture',DATE '2026-01-01',DATE '2026-01-01','draft','requires_human_regulatory_review','[]','[]','{}','[]','[]')`, [tenantId]);
  const file = async (packagingId, { type = 'MINIMISATION_ASSESSMENT', scan = 'clean', review = 'accepted', expires = null, version = 1, requirement = null } = {}) => {
    let requirementId = requirement;
    if (requirementId === null) {
      requirementId = randomUUID();
      await admin(`INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version) VALUES ($1,$2,$3,'SUP',$4,'R-FIXTURE','1.0.0')`, [tenantId, requirementId, packagingId, `${type}-${requirementId}`]);
    }
    const id = randomUUID();
    await admin(
      `INSERT INTO evidence_files (tenant_id,id,requirement_id,supplier_id,evidence_type,version,original_filename,normalized_filename,declared_mime,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,expires_at,uploaded_by)
       VALUES ($1,$2,$3,'SUP',$4,$5,'f.pdf','f.pdf','application/pdf','application/pdf',100,repeat('a',64),$6,$7,$8,$9,$10)`,
      [tenantId, id, requirementId, type, version, `fixture/${id}`, scan, review, expires, actorId]);
    return { id, requirementId };
  };
  const complete = async (packagingId, evidenceId) => {
    await admin(`INSERT INTO minimisation_assessments (tenant_id,id,packaging_id,assessed_on,minimum_weight_g,minimum_volume_cm3,calculation_description,batch_variation_description,assessment_method_description,perceived_volume_feature,evidence_id,recorded_by)
                 VALUES ($1,gen_random_uuid(),$2,DATE '2026-06-01',10,400,'calc','variation','method',false,$3,$4)`, [tenantId, packagingId, evidenceId, actorId]);
  };
  const { MINIMISATION_CRITERIA } = await import('../../../packages/packaging-master/src/minimisation.mjs');
  const withCriteria = async (packagingId) => {
    for (const criterion of MINIMISATION_CRITERIA) {
      await admin(`INSERT INTO minimisation_assessment_criteria (tenant_id,id,packaging_id,criterion,design_requirement_description,identification_method_description,reasons_description,reduction_opportunities_investigated,relies_on_material_substitution_only,stated_on,recorded_by)
                   VALUES ($1,gen_random_uuid(),$2,$3,'d','m','r',true,false,DATE '2026-06-01',$4)`, [tenantId, packagingId, criterion, actorId]);
    }
  };
  const cases = [];
  // The right file.
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,reusable,volume_cm3) VALUES ($1,'E-OK','E-OK','sales','DE','SUP',false,500)`, [tenantId]);
  const ok = await file('E-OK');
  await complete('E-OK', ok.id); await withCriteria('E-OK');
  cases.push({ name: 'right file', packagingId: 'E-OK', expected: true });
  // Each way a file can be wrong. The packagings must exist before the file that is bound to them.
  for (const [name, id, options, expected] of [
    ['file of another type', 'E-TYPE', { type: 'OTHER_EVIDENCE' }, null],
    ['file rejected', 'E-REJ', { review: 'rejected' }, null],
    ['file still pending', 'E-PEND', { review: 'pending' }, null],
    ['file infected', 'E-INF', { scan: 'infected' }, null],
    ['file expired', 'E-EXP', { expires: '2026-01-01T00:00:00Z' }, null],
  ]) {
    await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,reusable,volume_cm3) VALUES ($1,$2,$2,'sales','DE','SUP',false,500)`, [tenantId, id]);
    const stored = await file(id, options);
    await complete(id, stored.id); await withCriteria(id);
    cases.push({ name, packagingId: id, expected });
  }
  // A file of ANOTHER packaging.
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,reusable,volume_cm3) VALUES ($1,'E-HOLDER','E-HOLDER','sales','DE','SUP',false,500),($1,'E-FOREIGN','E-FOREIGN','sales','DE','SUP',false,500)`, [tenantId]);
  const foreign = await file('E-HOLDER');
  await complete('E-FOREIGN', foreign.id); await withCriteria('E-FOREIGN');
  cases.push({ name: 'file of another packaging', packagingId: 'E-FOREIGN', expected: null });
  // A file replaced by a newer accepted version of the same requirement; the newer one is the file in force.
  await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,reusable,volume_cm3) VALUES ($1,'E-REPL','E-REPL','sales','DE','SUP',false,500),($1,'E-NEWER','E-NEWER','sales','DE','SUP',false,500)`, [tenantId]);
  const first = await file('E-REPL');
  await file('E-REPL', { version: 2, requirement: first.requirementId });
  await complete('E-REPL', first.id); await withCriteria('E-REPL');
  cases.push({ name: 'file replaced by a newer accepted version', packagingId: 'E-REPL', expected: null });
  // A newer version that is only pending does not replace the accepted one (positive control for the rule above).
  const base = await file('E-NEWER');
  await file('E-NEWER', { version: 2, requirement: base.requirementId, review: 'pending' });
  await complete('E-NEWER', base.id); await withCriteria('E-NEWER');
  cases.push({ name: 'a pending newer version does not replace the accepted file', packagingId: 'E-NEWER', expected: true });

  const rows = (await admin(`SELECT id, reusable, volume_cm3 FROM packaging WHERE tenant_id = $1 AND id LIKE 'E-%' ORDER BY id`, [tenantId])).rows;
  const bulk = await asTenant((client) => loadMinimisationInputsForRun(client, tenantId, rows, { at: AT }));
  for (const item of cases) {
    const route = await asTenant((client) => loadMinimisationResult(client, tenantId, item.packagingId, { at: AT }));
    assert.equal(route.complete, item.expected, `route: ${item.name}`);
    assert.deepEqual(bulk.get(item.packagingId), minimisationInputs(route), `route and run agree: ${item.name}`);
  }
});

// Review R1b N5: point (f) of Article 55(1) is read from the register of exemption facts (ground art_7_4_e_compostable_plastic).
// Every route reads the same function; an unrecorded compostability is UNKNOWN, never PASS.
test('Article 55(1)(f): compostability comes from the exemption facts; not recorded is UNKNOWN, recorded false does not apply, recorded true requires it', async () => {
  const producerF = await (async () => {
    const id = randomUUID();
    await admin(`INSERT INTO economic_operators (tenant_id,id,legal_name,address_line,postal_code,city,country_code,created_by) VALUES ($1,$2,'Fictional F Producer','Musterstrasse 1','10115','Berlin','DE',$3)`, [tenantId, id, actorId]);
    await admin(`INSERT INTO economic_operator_roles (tenant_id,operator_id,role,assigned_by) VALUES ($1,$2,'manufacturer',$3)`, [tenantId, id, actorId]);
    await admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,registration_number,fulfilment_mode,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','art_3_1_15_d','FR-9','individual',$3)`, [tenantId, id, actorId]);
    for (const item of ['art_55_1_a_prevention_role', 'art_55_1_b_reuse_arrangements', 'art_55_1_c_separate_collection', 'art_55_1_e_discarding_impact']) {
      await admin(`INSERT INTO epr_end_user_information (tenant_id,id,operator_id,country_code,item,state,channel,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR',$3,'provided','signposting',$4)`, [tenantId, id, item, actorId]);
    }
    return id;
  })();
  const cases = [['F-UNKNOWN', null, null], ['F-TRUE', true, null], ['F-FALSE', false, 0], ['F-TRUE-PROVIDED', true, 0]];
  for (const [id, applies] of cases.map(([i, a]) => [i, a])) {
    await admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,reusable,volume_cm3) VALUES ($1,$2,$2,'sales','DE','SUP',false,500)`, [tenantId, id]);
    await admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','first_market','2025-03-01','recorded',$3)`, [tenantId, id, actorId]);
    const market = (await admin(`SELECT id FROM packaging_markets WHERE tenant_id=$1 AND packaging_id=$2`, [tenantId, id])).rows[0].id;
    await admin(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'FR',$4,true,$5)`, [tenantId, id, market, producerF, actorId]);
    if (applies !== null) await admin(`INSERT INTO exemption_facts (tenant_id,id,packaging_id,ground_kind,applies,stated_on,recorded_by) VALUES ($1,gen_random_uuid(),$2,'art_7_4_e_compostable_plastic',$3,DATE '2026-06-01',$4)`, [tenantId, id, applies, actorId]);
  }
  const bulk = await asTenant((client) => loadEprInputsForRun(client, tenantId, cases.map(([id]) => id), { at: AT }));
  const count = (id) => bulk.get(id)['derived.eprEndUserInformationNotProvidedCount'];
  assert.equal(count('F-UNKNOWN'), null, 'compostability not recorded and (f) not provided: UNKNOWN');
  assert.equal(count('F-TRUE'), null, 'compostable and no record for (f): UNKNOWN (required, not recorded)');
  assert.equal(count('F-FALSE'), 0, 'recorded not compostable: (f) does not apply');
  for (const [id] of cases) {
    const single = (await loadRuleInputs(pool, { tenantId, actorId }, id, { at: AT })).inputs;
    const { 'derived.eprRegistrationChangeCount': a, 'derived.eprRegistrationChangesNotified': b, 'derived.eprAuthorisationChangeCount': c, 'derived.eprAuthorisationChangesNotified': d, ...rest } = bulk.get(id);
    assert.deepEqual(rest, single, `route and run agree: ${id}`);
  }
  // Positive control: the same packaging with (f) provided is 0 whatever the compostability.
  await admin(`INSERT INTO epr_end_user_information (tenant_id,id,operator_id,country_code,item,state,channel,recorded_by) VALUES ($1,gen_random_uuid(),$2,'FR','art_55_1_f_compostable_packaging','provided','signposting',$3)`, [tenantId, producerF, actorId]);
  const after = await asTenant((client) => loadEprInputsForRun(client, tenantId, ['F-UNKNOWN', 'F-TRUE'], { at: AT }));
  assert.equal(after.get('F-UNKNOWN')['derived.eprEndUserInformationNotProvidedCount'], 0);
  assert.equal(after.get('F-TRUE')['derived.eprEndUserInformationNotProvidedCount'], 0);
});
