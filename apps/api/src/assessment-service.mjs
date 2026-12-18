import { createHash, randomUUID } from 'node:crypto';
import { createGaps, evaluateAssessment } from '@openppwr/assessment';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { selectApplicableRules } from '@openppwr/rule-packages';
import { computeMassBalance, computeRecycledShare, computeVolumeRelation } from '@openppwr/packaging-domain';

function serviceError(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }

function mapRule(row) {
  return {
    id: row.rule_id,
    version: row.version,
    sourceReference: row.source_reference,
    publicationDate: row.publication_date.toISOString().slice(0, 10),
    effectiveFrom: row.effective_from.toISOString().slice(0, 10),
    effectiveTo: row.effective_to?.toISOString().slice(0, 10) || null,
    status: row.lifecycle_status,
    reviewerStatus: row.reviewer_status,
    requiredInputs: row.required_inputs,
    requiredEvidence: row.required_evidence,
    applicability: row.applicability,
    checks: row.checks,
    legalBasis: row.legal_basis ?? null,
    precedence: row.precedence ?? 0,
  };
}

// The shape `selectApplicableRules` resolves precedence over, carrying the row it came from so the winner
// can be mapped without a second lookup. Dates arrive from the driver as `Date` and are compared as
// calendar days, which is the granularity `effective_from` and `effective_to` are declared at.
export function ruleSelectionCandidate(row) {
  return {
    ruleId: row.rule_id,
    version: row.version,
    lifecycleStatus: row.lifecycle_status,
    effectiveFrom: row.effective_from.toISOString().slice(0, 10),
    effectiveTo: row.effective_to?.toISOString().slice(0, 10) || null,
    precedence: row.precedence ?? 0,
    row,
  };
}

// Exported so the identifier contract can be tested against the producer rather than against a copy of
// it. A validator proved correct against a replica of the derivation proves nothing about the derivation
// nothing about the derivation: the two can drift, and the test would keep passing.
export function gapIdentity(tenantId, packagingId, ruleId, discriminator) {
  const hash = createHash('sha256').update(`${tenantId}:${packagingId}:${ruleId}:${discriminator}`).digest('hex').slice(0, 24).toUpperCase();
  return { id: `GAP-${hash}`, deduplicationKey: discriminator };
}

async function synchronizeGaps(client, identity, packagingId, assessmentId, result, at) {
  const failed = new Map();
  for (const item of (result.trace || []).filter((entry) => entry.passed === false)) {
    const discriminator = item.checkId || item.field || item.evidenceType || item.code;
    failed.set(discriminator, item);
  }
  const existing = await client.query('SELECT * FROM gaps WHERE packaging_id=$1 AND rule_id=$2 FOR UPDATE', [packagingId,result.ruleId]);
  const byKey = new Map(existing.rows.map((gap) => [gap.deduplication_key,gap]));
  for (const [discriminator, trace] of failed) {
    const current = byKey.get(discriminator);
    const event = { action: current?.status === 'closed' ? 'reopened' : 'assessment_linked', actorId: identity.actorId, assessmentId, at };
    if (current) {
      const status = ['closed','remediated'].includes(current.status) ? 'reopened' : current.status;
      await client.query(`UPDATE gaps SET current_assessment_id=$1,rule_version=$2,status=$3,history=$4::jsonb,updated_at=$5 WHERE id=$6`, [assessmentId,result.ruleVersion,status,JSON.stringify([...(current.history || []),event]),at,current.id]);
    } else {
      const key = gapIdentity(identity.tenantId,packagingId,result.ruleId,discriminator);
      await client.query(
        `INSERT INTO gaps (tenant_id,id,packaging_id,rule_id,rule_version,deduplication_key,current_assessment_id,status,history) VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8::jsonb)`,
        [identity.tenantId,key.id,packagingId,result.ruleId,result.ruleVersion,key.deduplicationKey,assessmentId,JSON.stringify([{ action:'created', actorId:identity.actorId, assessmentId, code:trace.checkId || trace.code, at }])],
      );
    }
  }
  for (const gap of existing.rows) {
    if (!failed.has(gap.deduplication_key) && gap.status !== 'closed') {
      await client.query(`UPDATE gaps SET current_assessment_id=$1,status='closed',history=$2::jsonb,updated_at=$3 WHERE id=$4`, [assessmentId,JSON.stringify([...(gap.history || []),{action:'closed_by_reassessment',actorId:identity.actorId,assessmentId,at}]),at,gap.id]);
    }
  }
}

// The advisory-lock key shared with `freezeReviewSnapshot`. An assessment run creates, reopens and closes
// gaps, and a review freeze reads them to decide whether the review is complete — so the two must not
// interleave, and a lock only excludes the parties that take it. Namespaced away from the audit chain's key,
// which locks on the tenant identifier alone.
export const reviewSerializationKey = (tenantId) => `review-freeze:${tenantId}`;

// Run statuses (1.1.1). `NO_RULES_IN_FORCE` is an answer, not an error: see the early return in `runAssessments`.
export const NO_RULES_IN_FORCE = 'NO_RULES_IN_FORCE';
export const ASSESSMENT_EVALUATED = 'EVALUATED';

// Reclassified from the (default) interactive class to extended on 2026-08-01: unlike `assignGap` and
// `remediateGap`, which touch one gap, this loops the whole packaging catalogue in one transaction — the
// same "walks a whole tenant" shape `freezeReviewSnapshot`, `generateDossier` and `verifyAuditChain`
// already carry the extended class for, and named as exactly that shape in the comment above
// `DEADLINE_VARIABLES` in `packages/database/src/index.mjs` before this reclassification closed it. A
// statement timeout sized for a single-row interactive read would have been miscalibrated for the
// thousands of per-packaging statements this issues; extended is the class measured for that. This
// changes only which `statement_timeout` applies when an operator has set one — the response shape,
// status codes and business logic below are unchanged.
export async function runAssessments(pool, identity, { packagingIds = null, at = new Date() } = {}) {
  return withTenantTransaction(pool, identity, async (client) => {
    // Taken before any read, and in the same order as the freeze takes it, so the pair cannot deadlock:
    // both acquire this key first and the audit chain's key second.
    //
    // Without it the freeze's readiness check and its gap read saw two different committed states under
    // READ COMMITTED, and a gap created in between passed the check and then appeared inside the frozen
    // review — an artifact stating the review was complete while containing an open gap.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reviewSerializationKey(identity.tenantId)]);
    // Every rule in force, not the newest one.
    //
    // This read carried `LIMIT 1` until migration 040 gave the product a way to hold a second rule. The
    // limit was never a statement about the regulation — two obligations from two articles are two
    // obligations — it was a consequence of there being exactly one rule to read. Collision handling now
    // lives in `selectApplicableRules`: different rule identifiers all stay in force, and two versions of
    // the same identifier resolve to exactly one, deterministically, so two runs over the same data
    // cannot disagree.
    const ruleResult = await client.query(`SELECT * FROM rule_versions WHERE lifecycle_status IN ('draft','approved') AND effective_from <= $1 AND (effective_to IS NULL OR effective_to >= $1)`, [at.toISOString().slice(0,10)]);
    const rules = ruleResult.rowCount
      ? selectApplicableRules(ruleResult.rows.map(ruleSelectionCandidate), { at }).map((candidate) => mapRule(candidate.row))
      : [];
    // Nothing in force is a state to report, not an error to raise (changed in 1.1.1).
    //
    // Before 1.1.1 a fresh installation always held one rule, so an empty set only arose after an operator
    // withdrew it, and the answer was a 409. Since 1.1.1 bootstrap installs no rule at all, which makes
    // "no rule in force" the normal state of a new deployment and the first thing a new operator sees. A
    // refusal there reads as a malfunction; worse, any client that treated an empty run as "nothing wrong"
    // would be reading silence as compliance. So the run answers 200 with a status that says what happened,
    // no result at all, and an explicit statement that this is not a legal assessment. The existing fields
    // keep their names and meaning; `status`, `legalAssessment` and `notice` are new.
    if (!rules.length) {
      return {
        status: NO_RULES_IN_FORCE,
        legalAssessment: false,
        notice: { code: 'assessment.no_rules_in_force', rulesInForce: 0 },
        ruleId: null,
        ruleVersion: null,
        rules: [],
        results: [],
        outcomes: { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 },
      };
    }
    const parameters = [];
    let sql = 'SELECT * FROM packaging';
    if (Array.isArray(packagingIds) && packagingIds.length) { parameters.push(packagingIds); sql += ' WHERE id = ANY($1::text[])'; }
    sql += ' ORDER BY id';
    const packages = await client.query(sql, parameters);
    // One query for every bill-of-materials line in scope, not one per packaging.
    //
    // The loop below already issues six statements per packaging and carries the extended deadline class for
    // exactly that reason; adding the bill of materials inside it would add two more per record, which on a
    // catalogue of a few thousand is the difference between a slow run and a run that hits the statement
    // timeout. The lines are fetched once here and indexed by packaging.
    //
    // The latest approved bill of materials per packaging, and only that one: an assessment must be decided
    // by the version currently in force, and summing lines across versions would produce a mass belonging to
    // no version at all.
    const lineResult = await client.query(
      `SELECT b.packaging_id, l.component_id, l.quantity_base, l.quantity_kind, c.mass_g,
              c.recycled_content_pct AS component_recycled_pct, m.is_plastic, m.recycled_content_pct AS material_recycled_pct
       FROM boms b
       JOIN bom_lines l ON l.tenant_id = b.tenant_id AND l.bom_id = b.id
       JOIN components c ON c.tenant_id = l.tenant_id AND c.id = l.component_id
       JOIN materials m ON m.tenant_id = c.tenant_id AND m.id = c.material_id
       WHERE b.status = 'approved'
         AND b.version = (SELECT max(v.version) FROM boms v WHERE v.tenant_id = b.tenant_id AND v.packaging_id = b.packaging_id AND v.status = 'approved')
         ${Array.isArray(packagingIds) && packagingIds.length ? 'AND b.packaging_id = ANY($1::text[])' : ''}`,
      Array.isArray(packagingIds) && packagingIds.length ? [packagingIds] : [],
    );
    const linesByPackaging = new Map();
    for (const line of lineResult.rows) {
      if (!linesByPackaging.has(line.packaging_id)) linesByPackaging.set(line.packaging_id, []);
      linesByPackaging.get(line.packaging_id).push({
        componentId: line.component_id,
        quantityBase: line.quantity_base === null ? null : Number(line.quantity_base),
        quantityKind: line.quantity_kind,
        componentMassG: line.mass_g === null ? null : Number(line.mass_g),
        isPlastic: line.is_plastic,
        recycledContentPct: line.component_recycled_pct === null ? null : Number(line.component_recycled_pct),
        materialRecycledContentPct: line.material_recycled_pct === null ? null : Number(line.material_recycled_pct),
      });
    }
    // The composition, in one query for the same reason as the lines above. A child's volume is joined here
    // rather than looked up per parent: the occupied volume is a sum over children, and fetching it inside
    // the packaging loop would add a query per record to a loop that already issues six.
    const compositionResult = await client.query(
      `SELECT c.parent_packaging_id, c.child_packaging_id, c.quantity, p.volume_cm3
       FROM packaging_composition c
       JOIN packaging p ON p.tenant_id = c.tenant_id AND p.id = c.child_packaging_id
       ${Array.isArray(packagingIds) && packagingIds.length ? 'WHERE c.parent_packaging_id = ANY($1::text[])' : ''}
       ORDER BY c.parent_packaging_id, c.child_packaging_id`,
      Array.isArray(packagingIds) && packagingIds.length ? [packagingIds] : [],
    );
    const childrenByPackaging = new Map();
    for (const child of compositionResult.rows) {
      if (!childrenByPackaging.has(child.parent_packaging_id)) childrenByPackaging.set(child.parent_packaging_id, []);
      childrenByPackaging.get(child.parent_packaging_id).push({
        childPackagingId: child.child_packaging_id,
        quantity: Number(child.quantity),
        volumeCm3: child.volume_cm3 === null ? null : Number(child.volume_cm3),
      });
    }
    // Accepted evidence for the whole tenant, in one read.
    //
    // This was a query per (packaging, rule): with five rules over a thousand packaging records that is
    // five thousand round trips inside one transaction, and it dominated the run — measured at 41 s for
    // that shape before this hoist. The winner per group is unchanged: `DISTINCT ON` still takes the
    // highest version, then the newest row, for each evidence type; the grouping simply names the
    // supplier and the rule instead of having them pinned by the parameters.
    const evidenceResult = await client.query(
      `SELECT DISTINCT ON (e.supplier_id, r.rule_id, r.rule_version, e.evidence_type)
              e.supplier_id, r.rule_id, r.rule_version,
              e.id, e.evidence_type, e.version, e.sha256, e.scan_status, e.review_status, e.expires_at
       FROM evidence_files e JOIN evidence_requirements r ON r.tenant_id=e.tenant_id AND r.id=e.requirement_id
       WHERE e.scan_status='clean' AND e.review_status='accepted'
       ORDER BY e.supplier_id, r.rule_id, r.rule_version, e.evidence_type, e.version DESC, e.created_at DESC`,
    );
    const evidenceKey = (supplierId, ruleId, ruleVersion) => [supplierId, ruleId, ruleVersion].join(String.fromCharCode(31));
    const evidenceBySupplierAndRule = new Map();
    for (const row of evidenceResult.rows) {
      const key = evidenceKey(row.supplier_id, row.rule_id, row.rule_version);
      if (!evidenceBySupplierAndRule.has(key)) evidenceBySupplierAndRule.set(key, []);
      evidenceBySupplierAndRule.get(key).push(row);
    }
    const responses = [];
    for (const item of packages.rows) {
      // Computed here rather than in the engine. `evaluateAssessment` compares and does not calculate, which
      // is what makes `input_snapshot` a complete record of what decided the outcome: a dossier can be
      // checked years later without re-running any arithmetic. So the balance arrives as a finished number.
      //
      // `massBalanceVarianceRatio` is null when the balance is indeterminate, never zero. Zero satisfies
      // `0 <= tolerance` and an unweighed packaging would be reported as balanced; null is what a rule's
      // `requiredInputs` reads as missing, which yields UNKNOWN and a gap naming the field.
      const balance = computeMassBalance({ declaredMassG: item.mass_g === null ? null : Number(item.mass_g), lines: linesByPackaging.get(item.id) || [] });
      const recycled = computeRecycledShare({ lines: linesByPackaging.get(item.id) || [] });
      const volume = computeVolumeRelation({
        volumeCm3: item.volume_cm3,
        contentVolumeCm3: item.content_volume_cm3,
        children: childrenByPackaging.get(item.id) || [],
      });
      // The four names of the 1.0 contract keep their spelling exactly, because a rule written against the
      // released product reads them and must keep working. Everything added afterwards follows a namespace:
      // a bare name is a property of the packaging being assessed, `bom.` and `composition.` are aggregates
      // over what it is made of and what it contains, and `derived.` is a computed indicator. Without that
      // separation the input degenerates into a bag of arbitrary keys, and a rule author cannot tell a
      // measured figure from a calculated one.
      //
      // There is deliberately no `layers.primary.*`. What is assessed is always one packaging record; its
      // relationships live in `packaging_composition`. A name implying that a transport packaging carries a
      // sales packaging's data as its own field would be untrue, and ambiguous whenever it contains several.
      const input = {
        packagingId:item.id,
        packagingType:item.packaging_type,
        country:item.country,
        recycledContentPct:item.recycled_content_pct === null ? null : Number(item.recycled_content_pct),
        packagingLevel: item.packaging_level ?? null,
        reusable: item.reusable ?? null,
        massGrams: balance.declaredMassG,
        volumeCm3: volume.volumeCm3,
        'bom.totalMassGrams': balance.computedMassG,
        'composition.childVolumeCm3': volume.childVolumeCm3,
        'composition.childCount': volume.childCount,
        'derived.massBalanceVarianceGrams': balance.varianceG,
        'derived.massBalanceVarianceRatio': balance.varianceRatio,
        'derived.occupiedVolumeCm3': volume.occupiedVolumeCm3,
        // Two ratios rather than one verdict: empty space is the regulatory quantity, containment above 1
        // means the children do not fit inside the parent and is a data error. One finding covering both
        // would not tell an operator which of the two they are looking at.
        'derived.emptySpaceRatio': volume.emptySpaceRatio,
        'derived.containmentRatio': volume.containmentRatio,
        recycledContentBasis: item.recycled_content_basis ?? null,
        contactSensitivity: item.contact_sensitivity ?? null,
        'bom.plasticMassGrams': recycled.plasticMassG,
        'bom.recycledPlasticMassGrams': recycled.recycledPlasticMassG,
        // Recomputed from the bill of materials, and deliberately kept beside the declared figure rather
        // than replacing it. The methodology for calculating this share is the subject of an implementing
        // act that does not exist, so neither number can be called the right one — what the pair supports
        // is a data-quality question: do the components agree with what was declared about them?
        'derived.recycledSharePlasticFromBom': recycled.recycledSharePlastic,
        // Two figures, as with the mass balance: the signed difference says which way the declaration leans
        // — too generous or too modest — and the absolute deviation is what a rule compares against a
        // tolerance. A rule written against the signed figure alone would pass a declaration that
        // understates by fifteen points, because -15 is less than any positive tolerance.
        'derived.recycledShareDeclaredMinusComputed': item.recycled_content_pct === null || recycled.recycledSharePlastic === null
          ? null
          : Number((Number(item.recycled_content_pct) - recycled.recycledSharePlastic).toFixed(6)),
        'derived.recycledShareDeviation': item.recycled_content_pct === null || recycled.recycledSharePlastic === null
          ? null
          : Number(Math.abs(Number(item.recycled_content_pct) - recycled.recycledSharePlastic).toFixed(6)),
      };
      for (const rule of rules) {
      const evidence = (evidenceBySupplierAndRule.get(evidenceKey(item.supplier_id, rule.id, rule.version)) || []).map((row) => ({
        id: row.id,
        type: row.evidence_type,
        version: row.version,
        sha256: row.sha256,
        status: row.review_status,
        scanStatus: row.scan_status,
        expiresAt: row.expires_at?.toISOString() || null,
        expired: Boolean(row.expires_at && row.expires_at <= at),
      }));
      const assessmentId = randomUUID();
      const result = evaluateAssessment({ assessmentId, rule, input, evidence, at });
      const prior = await client.query(`SELECT id FROM assessments WHERE packaging_id=$1 AND rule_id=$2 AND status='completed' ORDER BY evaluated_at DESC,id DESC LIMIT 1 FOR UPDATE`, [item.id,rule.id]);
      if (prior.rowCount) await client.query(`UPDATE assessments SET status='superseded' WHERE id=$1`, [prior.rows[0].id]);
      await client.query(
        `INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,supersedes_id,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10)`,
        [identity.tenantId,assessmentId,item.id,rule.id,rule.version,prior.rows[0]?.id || null,JSON.stringify(input),JSON.stringify(evidence),identity.actorId,at.toISOString()],
      );
      await client.query(
        `INSERT INTO assessment_results (tenant_id,id,assessment_id,outcome,explanation,missing_inputs,missing_evidence,evidence_ids) VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb)`,
        [identity.tenantId,randomUUID(),assessmentId,result.outcome,JSON.stringify(result.trace),JSON.stringify(result.missingInputs),JSON.stringify(result.missingEvidence),JSON.stringify(result.evidenceIds)],
      );
      await synchronizeGaps(client, identity, item.id, assessmentId, result, at.toISOString());
      await appendAudit(client, { tenantId: identity.tenantId, actorId: identity.actorId, action: 'assessment.completed', entityType: 'assessment', entityId: assessmentId, payload: { packagingId:item.id,ruleId:rule.id,ruleVersion:rule.version,outcome:result.outcome,evidenceIds:result.evidenceIds }, occurredAt:at.toISOString() });
      responses.push({ assessmentId, packagingId:item.id, outcome:result.outcome, ruleId:rule.id, ruleVersion:rule.version, supersedesId:prior.rows[0]?.id || null, evidenceIds:result.evidenceIds, trace:result.trace });
      }
    }
    // `ruleId` and `ruleVersion` at the top level are the 1.0 shape and are kept for the deployment that
    // has one rule, where they still have a single correct answer. With more than one rule in force they
    // are reported as null rather than as the first of several: a client reading them would otherwise be
    // told a run was decided under one rule when it was decided under all of them. `rules` carries the
    // full set, and every entry in `results` has always named its own rule.
    const single = rules.length === 1 ? rules[0] : null;
    return {
      status: ASSESSMENT_EVALUATED,
      // Always false. The engine compares recorded data with the rules a deployment loaded; it does not
      // decide legal compliance, and a client must be able to read that from the response itself.
      legalAssessment: false,
      ruleId: single?.id ?? null,
      ruleVersion: single?.version ?? null,
      rules: rules.map((rule) => ({ ruleId: rule.id, ruleVersion: rule.version, sourceReference: rule.sourceReference, legalBasis: rule.legalBasis ?? null })),
      results: responses,
      outcomes: Object.fromEntries(['PASS','FAIL','UNKNOWN','NOT_APPLICABLE'].map((outcome) => [outcome,responses.filter((item) => item.outcome === outcome).length])),
    };
  }, { deadline: 'extended' });
}

export async function assignGap(pool, identity, { gapId, ownerId, at = new Date() }) {
  if (!ownerId) throw serviceError('GAP_OWNER_REQUIRED', 'Gap owner is required.');
  return withTenantTransaction(pool, identity, async (client) => {
    // Every writer of `gaps` takes the review lock, not only the ones that create them.
    //
    // The first version of this fix put the lock in `runAssessments` and `freezeReviewSnapshot` and stopped
    // there. An advisory lock excludes only the parties that take
    // it: this function commits a gap status change without it, so a change landing after the
    // freeze's final check and before its commit was still invisible — the same window, reached by a
    // different route. Acquired before the row is read, and before the audit lock, so the order matches
    // every other holder and the pair cannot deadlock.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reviewSerializationKey(identity.tenantId)]);
    const selected = await client.query('SELECT * FROM gaps WHERE id=$1 FOR UPDATE', [gapId]);
    if (!selected.rowCount) throw serviceError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    const gap = selected.rows[0];
    const owner = await client.query('SELECT id FROM identities WHERE id=$1 AND active=true', [ownerId]);
    if (!owner.rowCount) throw serviceError('GAP_OWNER_INVALID', 'Gap owner is invalid.', 422);
    const history = [...(gap.history || []),{action:'assigned',actorId:identity.actorId,ownerId,at:at.toISOString()}];
    await client.query(`UPDATE gaps SET owner_id=$1,status='assigned',history=$2::jsonb,updated_at=$3 WHERE id=$4`, [ownerId,JSON.stringify(history),at.toISOString(),gapId]);
    await appendAudit(client, { tenantId:identity.tenantId,actorId:identity.actorId,action:'gap.assigned',entityType:'gap',entityId:gapId,payload:{ownerId},occurredAt:at.toISOString() });
    return { id:gapId,status:'assigned',ownerId };
  });
}

export async function remediateGap(pool, identity, { gapId, notes, evidenceIds = [], packagingPatch = {}, at = new Date() }) {
  return withTenantTransaction(pool, identity, async (client) => {
    // Every writer of `gaps` takes the review lock, not only the ones that create them.
    //
    // The first version of this fix put the lock in `runAssessments` and `freezeReviewSnapshot` and stopped
    // there. An advisory lock excludes only the parties that take
    // it: this function commits a gap status change without it, so a change landing after the
    // freeze's final check and before its commit was still invisible — the same window, reached by a
    // different route. Acquired before the row is read, and before the audit lock, so the order matches
    // every other holder and the pair cannot deadlock.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reviewSerializationKey(identity.tenantId)]);
    const selected = await client.query('SELECT * FROM gaps WHERE id=$1 FOR UPDATE', [gapId]);
    if (!selected.rowCount) throw serviceError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
    const gap = selected.rows[0];
    if (!gap.owner_id) throw serviceError('GAP_OWNER_REQUIRED', 'Assign the gap before remediation.', 409);
    if (evidenceIds.length) {
      const evidence = await client.query(`SELECT id FROM evidence_files WHERE id=ANY($1::uuid[]) AND scan_status='clean' AND review_status='accepted'`, [evidenceIds]);
      if (evidence.rowCount !== evidenceIds.length) throw serviceError('REMEDIATION_EVIDENCE_INVALID', 'Remediation evidence must be clean and accepted.', 422);
    }
    if (Object.hasOwn(packagingPatch,'recycledContentPct')) {
      const value = packagingPatch.recycledContentPct;
      if (!(Number(value) >= 0 && Number(value) <= 100)) throw serviceError('RECYCLED_CONTENT_INVALID', 'Recycled content must be between 0 and 100.', 422);
      await client.query('UPDATE packaging SET recycled_content_pct=$1,updated_at=$2 WHERE id=$3', [Number(value),at.toISOString(),gap.packaging_id]);
    }
    const mergedEvidence = [...new Set([...(gap.remediation_evidence_ids || []),...evidenceIds])].sort();
    const history = [...(gap.history || []),{action:'remediated',actorId:identity.actorId,notes:notes || null,evidenceIds:mergedEvidence,packagingPatch,at:at.toISOString()}];
    await client.query(`UPDATE gaps SET status='remediated',remediation_notes=$1,remediation_evidence_ids=$2::jsonb,history=$3::jsonb,updated_at=$4 WHERE id=$5`, [notes || null,JSON.stringify(mergedEvidence),JSON.stringify(history),at.toISOString(),gapId]);
    await appendAudit(client, { tenantId:identity.tenantId,actorId:identity.actorId,action:'gap.remediated',entityType:'gap',entityId:gapId,payload:{evidenceIds:mergedEvidence,packagingPatch},occurredAt:at.toISOString() });
    return { id:gapId,status:'remediated',packagingId:gap.packaging_id,evidenceIds:mergedEvidence };
  });
}

export function assessmentDomainGapPreview(result) { return createGaps(result); }

