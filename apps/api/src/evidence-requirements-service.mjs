// Evidence requirements: one reconciliation, three callers.
//
// A requirement says "this supplier owes this document for this packaging under this rule version". Until 1.3.0
// they were created at exactly one moment, when a packaging was imported, and only for the rules in force then.
// Loading a rule package afterwards, or a new version of a rule, left every packaging without the requirement
// the rule asks for, and a file can only be uploaded against an existing requirement. The rule then answered
// UNKNOWN for ever, the gap it opened blocked the review freeze, and the operator had no screen on which to fix it.
//
// `reconcileEvidenceRequirements` closes that. It computes the full set
//
//     packagings  x  rules in force  x  requiredEvidence types   (+ one per component supplier for Article 16)
//
// and inserts what is missing. It is idempotent (`ON CONFLICT DO NOTHING` on the unique key of migration 064),
// it never deletes or changes a row (an accepted file stays bound to the rule version it was accepted for, owner
// decision D-AI-80), and it reads the whole tenant in a fixed number of statements however many packagings exist.
//
// Callers: the import of packaging (after the rows exist), the loading of a rule package, and the start of an
// assessment run. All three hold a tenant transaction, so row-level security scopes every statement.

import { evaluateInputConditions, selectApplicableRules } from '@openppwr/rule-packages';
import { SUPPLIER_INFORMATION_EVIDENCE_TYPE } from '@openppwr/packaging-domain';

// Evidence types whose requirement is raised for every supplier of a component in the approved bill of materials
// and not only for the supplier of the packaging. Article 16(1): "the manufacturer shall [...] be provided with
// information by the suppliers of the components".
export const COMPONENT_SUPPLIER_EVIDENCE_TYPES = Object.freeze([SUPPLIER_INFORMATION_EVIDENCE_TYPE]);

// Rows are written in chunks so that one statement never carries an unbounded array.
const INSERT_CHUNK = 5000;

// Whether a rule raises requirements for a packaging, judged from what is known at import time.
//
// The rule's scope by type and country is read here as it is by the assessment engine, which the import used to
// ignore for country. A condition on `substances.foodContact` that definitely does not hold removes the requirement:
// a requirement a rule will never ask for would be a request for a document nobody needs. A condition that cannot
// be decided keeps it, and so does every condition on an input this function cannot see (the assessment decides
// those and answers NOT_APPLICABLE without asking for the file).
export function ruleRaisesRequirements(applicability, row) {
  const types = applicability?.packagingTypes || [];
  const countries = applicability?.countries || [];
  if (types.length && !types.includes(row.packagingType)) return false;
  if (countries.length && !countries.includes(row.country)) return false;
  const foodContact = typeof row.foodContact === 'boolean' ? row.foodContact : null;
  return evaluateInputConditions(applicability, { 'substances.foodContact': foodContact }).status !== 'NOT_MET';
}

function dayOf(value) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function candidateOf(row) {
  return {
    ruleId: row.rule_id,
    version: row.version,
    lifecycleStatus: row.lifecycle_status,
    effectiveFrom: dayOf(row.effective_from),
    effectiveTo: row.effective_to ? dayOf(row.effective_to) : null,
    precedence: row.precedence ?? 0,
    row,
  };
}

/**
 * Create the evidence requirements that the rules in force call for and the tenant does not hold yet.
 *
 * @param client      a tenant-scoped client (inside `withTenantTransaction`)
 * @param tenantId    the tenant the client is scoped to
 * @param at          the instant that decides which rules are in force
 * @param packagingIds  restrict to these packaging records; null reconciles the whole tenant
 * @returns {Promise<{rulesWithEvidence:number, packagings:number, wanted:number, created:number}>}
 */
export async function reconcileEvidenceRequirements(client, { tenantId, at = new Date(), packagingIds = null } = {}) {
  if (!tenantId) throw Object.assign(new TypeError('tenantId is required.'), { code: 'EVIDENCE_RECONCILE_TENANT_REQUIRED' });
  const scoped = Array.isArray(packagingIds);
  if (scoped && packagingIds.length === 0) return { rulesWithEvidence: 0, packagings: 0, wanted: 0, created: 0 };

  const ruleRows = (await client.query(
    `SELECT rule_id, version, lifecycle_status, effective_from, effective_to, precedence, required_evidence, applicability
       FROM rule_versions WHERE lifecycle_status IN ('draft','approved')`,
  )).rows;
  const rules = selectApplicableRules(ruleRows.map(candidateOf), { at }).map((selected) => selected.row)
    .filter((row) => Array.isArray(row.required_evidence) && row.required_evidence.length > 0);
  if (!rules.length) return { rulesWithEvidence: 0, packagings: 0, wanted: 0, created: 0 };

  const args = scoped ? [packagingIds] : [];
  const packagings = (await client.query(
    `SELECT id, packaging_type, country, supplier_id, food_contact FROM packaging ${scoped ? 'WHERE id = ANY($1::text[])' : ''} ORDER BY id`,
    args,
  )).rows.map((row) => ({
    id: row.id, packagingType: row.packaging_type, country: row.country, supplierId: row.supplier_id,
    foodContact: typeof row.food_contact === 'boolean' ? row.food_contact : null,
  }));
  if (!packagings.length) return { rulesWithEvidence: rules.length, packagings: 0, wanted: 0, created: 0 };

  // The suppliers of the components of the latest approved bill of materials, one read for the whole run. Only
  // that version decides an assessment (see `runAssessments`), so only its suppliers are asked.
  const needsComponentSuppliers = rules.some((rule) => rule.required_evidence.some((type) => COMPONENT_SUPPLIER_EVIDENCE_TYPES.includes(type)));
  const componentSuppliers = new Map();
  if (needsComponentSuppliers) {
    const found = await client.query(
      `SELECT DISTINCT b.packaging_id, c.supplier_id
         FROM boms b
         JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
         JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
        WHERE b.status = 'approved' AND c.supplier_id IS NOT NULL
          AND b.version = (SELECT max(v.version) FROM boms v WHERE v.tenant_id = b.tenant_id AND v.packaging_id = b.packaging_id AND v.status = 'approved')
          ${scoped ? 'AND b.packaging_id = ANY($1::text[])' : ''}`,
      args,
    );
    for (const row of found.rows) {
      if (!componentSuppliers.has(row.packaging_id)) componentSuppliers.set(row.packaging_id, new Set());
      componentSuppliers.get(row.packaging_id).add(row.supplier_id);
    }
  }

  const wanted = new Map();
  const want = (packagingId, supplierId, evidenceType, rule) => {
    if (!supplierId) return;
    const key = [packagingId, supplierId, evidenceType, rule.rule_id, rule.version].join('\u001f');
    if (!wanted.has(key)) wanted.set(key, [packagingId, supplierId, evidenceType, rule.rule_id, rule.version]);
  };
  for (const packaging of packagings) {
    for (const rule of rules) {
      if (!ruleRaisesRequirements(rule.applicability, packaging)) continue;
      for (const evidenceType of rule.required_evidence) {
        want(packaging.id, packaging.supplierId, evidenceType, rule);
        if (COMPONENT_SUPPLIER_EVIDENCE_TYPES.includes(evidenceType)) {
          for (const supplierId of componentSuppliers.get(packaging.id) ?? []) want(packaging.id, supplierId, evidenceType, rule);
        }
      }
    }
  }

  const tuples = [...wanted.values()];
  let created = 0;
  for (let offset = 0; offset < tuples.length; offset += INSERT_CHUNK) {
    const chunk = tuples.slice(offset, offset + INSERT_CHUNK);
    const inserted = await client.query(
      `INSERT INTO evidence_requirements (tenant_id,id,packaging_id,supplier_id,evidence_type,rule_id,rule_version)
       SELECT $1::uuid, gen_random_uuid(), t.p, t.s, t.e, t.r, t.v
         FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[]) AS t(p, s, e, r, v)
       ON CONFLICT DO NOTHING`,
      [tenantId, chunk.map((t) => t[0]), chunk.map((t) => t[1]), chunk.map((t) => t[2]), chunk.map((t) => t[3]), chunk.map((t) => t[4])],
    );
    created += inserted.rowCount;
  }
  return { rulesWithEvidence: rules.length, packagings: packagings.length, wanted: tuples.length, created };
}
