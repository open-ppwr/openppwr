// Shared set-up of the subject integration tests: a rule package in format 2 with a rule about a producer in a Member State, a rule about a packaging
// in a Member State and a rule about a packaging, and a catalogue of fifty packagings of one producer in one Member State. Not a test file.

import { randomUUID } from 'node:crypto';
import { startRunHarness } from './assessment-runs-harness.mjs';

const legal = { act: 'Regulation (EU) 2025/40', article: 'Article 44', paragraph: '2', url: 'https://eur-lex.europa.eu/eli/reg/2025/40/oj' };
const common = {
  version: '1.0.0', sourceReference: 'Synthetic rule for a test of the subject model; not a statement of law.', legalBasis: legal, publicationDate: '2025-01-22', effectiveFrom: '2026-08-12',
  lifecycleStatus: 'draft', reviewerStatus: 'requires_human_regulatory_review', requiredEvidence: [],
};
export const RULES = {
  operatorMarket: {
    ...common, ruleId: 'SUBJ-OPERATOR-MARKET-REGISTERED', subjectKind: 'operator_market',
    requiredInputs: ['subject.eprRegisterOperatingPackagingCount', 'subject.eprRegistrationNumberMissingCount'],
    applicability: { countries: [], inputConditions: [{ id: 'register-operating', input: 'subject.eprRegisterOperatingPackagingCount', operator: 'gte', value: 1 }] },
    checks: [{ id: 'number-recorded', input: 'subject.eprRegistrationNumberMissingCount', operator: 'eq', value: 0, explanationKey: 'assessment.epr.a44.registration_recorded' }],
    explanationKeys: ['assessment.epr.a44.registration_recorded'],
  },
  packaging: {
    ...common, ruleId: 'SUBJ-PACKAGING-RECYCLED', subjectKind: 'packaging', requiredInputs: ['recycledContentPct'], applicability: { countries: [] },
    checks: [{ id: 'recycled', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }],
    explanationKeys: ['assessment.recycled_content.minimum'],
  },
  // A later version of the fixture rule the test installation carries, without its evidence requirement: it takes the older version out of force.
  fixtureSuccessor: {
    ...common, ruleId: 'OPENPPWR-DEMO-RC', version: '2.0.0', subjectKind: 'packaging', requiredInputs: ['recycledContentPct'], applicability: { countries: [] },
    checks: [{ id: 'minimum-recycled-content', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }],
    explanationKeys: ['assessment.recycled_content.minimum'],
  },
  packagingMarket: {
    ...common, ruleId: 'SUBJ-PACKAGING-MARKET-RECYCLED', subjectKind: 'packaging_market', requiredInputs: ['recycledContentPct'], applicability: { countries: [] },
    checks: [{ id: 'recycled', input: 'recycledContentPct', operator: 'gte', value: 30, explanationKey: 'assessment.recycled_content.minimum' }],
    explanationKeys: ['assessment.recycled_content.minimum'],
  },
};
export const rulePackage = (rules, version = '1') => ({
  schemaVersion: 'rule-package-2', packageId: 'subject-test', packageVersion: version, issuer: 'test', issuedAt: '2026-12-23T00:00:00.000Z', jurisdiction: 'EU', rules,
});

/**
 * Starts the harness and seeds fifty packagings of the harness producer with a first market in Germany, a register fact for Germany and, when
 * `status` is given, the producer's status there. The three packagings of the harness catalogue have no market and no producer: they belong to no subject.
 */
export async function startSubjectHarness(name, { rules = [RULES.operatorMarket, RULES.packaging], status = 'registered', count = 50 } = {}) {
  const h = await startRunHarness(name);
  try {
  const loaded = await h.json('/v2/rule-packages', { method: 'POST', as: 'tenant_admin', body: rulePackage(rules) });
  if (loaded.status !== 201) throw new Error(`rule package refused: ${JSON.stringify(loaded.body)}`);
  h.fifty = Array.from({ length: count }, (_, index) => `PS-${String(index).padStart(3, '0')}`);
  await h.admin(`INSERT INTO packaging (tenant_id,id,name,packaging_type,country,supplier_id,recycled_content_pct) SELECT $1,id,id,'sales','DE','SUP-1',40 FROM unnest($2::text[]) AS id`, [h.tenantId, h.fifty]);
  await addMarkets(h, h.fifty, 'DE');
  await h.admin(`INSERT INTO national_producer_register_facts (tenant_id,id,country_code,register_established,operational_from,source_description,source_dated_on,recorded_by) VALUES ($1,gen_random_uuid(),'DE',true,DATE '2026-01-01','Synthetic',DATE '2026-06-01',$2)`, [h.tenantId, h.actorId]);
  if (status) await setStatus(h, 'DE', status);
  return h;
  } catch (error) { await h.stop(); throw error; }
}

export async function addMarkets(h, packagingIds, country, { producer = h.operators.producer } = {}) {
  await h.admin(`INSERT INTO packaging_markets (tenant_id,id,packaging_id,country_code,market_role,first_made_available_on,origin,recorded_by) SELECT $1,gen_random_uuid(),id,$3,'first_market',DATE '2026-09-01','recorded',$4 FROM unnest($2::text[]) AS id`, [h.tenantId, packagingIds, country, h.actorId]);
  await h.admin(`INSERT INTO packaging_epr_references (tenant_id,id,packaging_id,market_id,country_code,producer_operator_id,identified_by_data_carrier,recorded_by) SELECT $1,gen_random_uuid(),m.packaging_id,m.id,m.country_code,$4,true,$5 FROM packaging_markets m WHERE m.tenant_id=$1 AND m.country_code=$3 AND m.packaging_id = ANY($2::text[])`, [h.tenantId, packagingIds, country, producer, h.actorId]);
}

// `registered`: the producer is registered with a number; `not_registered`: it states it has not applied; `none`: nothing recorded.
export async function setStatus(h, country, state) {
  const supersedes = (await h.admin('SELECT id FROM producer_epr_status WHERE tenant_id=$1 AND operator_id=$2 AND country_code=$3 ORDER BY seq DESC LIMIT 1', [h.tenantId, h.operators.producer, country])).rows[0]?.id ?? null;
  const columns = state === 'registered'
    ? `registration_state,registered_on,registration_number` : 'registration_state';
  const values = state === 'registered' ? `'registered',DATE '2026-03-01','DE-1'` : `'not_registered'`;
  await h.admin(`INSERT INTO producer_epr_status (tenant_id,id,operator_id,country_code,basis,fulfilment_mode,${columns},supersedes_id,recorded_by) VALUES ($1,gen_random_uuid(),$2,$3,'art_3_1_15_a','individual',${values},$4,$5)`, [h.tenantId, h.operators.producer, country, supersedes, h.actorId]);
}
