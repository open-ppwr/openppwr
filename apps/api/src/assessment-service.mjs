import { linkNeedsRule } from './subject-inputs-operator.mjs';
import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { evaluateAssessment, subjectKey } from '@openppwr/assessment';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { COMPONENT_SUPPLIER_EVIDENCE_TYPES, reconcileEvidenceRequirements } from './evidence-requirements-service.mjs';
import { evaluateInputConditions, selectApplicableRules } from '@openppwr/rule-packages';
import { packagingLevelOf } from './packaging-level.mjs';
import { loadEprInputsForRun, loadPackagingEvidenceIds, loadMinimisationInputsForRun, loadReuseSystemInputsForRun, loadDocumentationInputsForRun, loadObligationRecordInputsForRun, loadReuseTargetInputsForRun } from './assessment-bulk-inputs.mjs';
import { computeEprRuleInputs } from '../../../packages/packaging-master/src/epr.mjs';
import { loadEprRegistrationInputsForRun } from './epr-registration-service.mjs';
import { loadPreparedActsInputsForRun } from './assessment-prepared-acts-inputs.mjs';
import { exemptionInputs } from './assessment-exemption-inputs.mjs';
import { COMPUTED_KINDS, NOT_APPLICABLE_REASONS, PACKAGING_KINDS, notApplicableByPackaging, notApplicableReasonFor, packagingMarketCountries, unassignedByPackaging } from './subject-sets.mjs';
import { loadMarketSubjectContext } from './subject-inputs-market.mjs';
import { loadSubjectUniverse, packagingMarketInput } from './subject-inputs.mjs';
import { loadSubjectFindings } from './subject-findings.mjs';
import { assignedResult, evaluateOperatorSubjects, notApplicableResult, unassignedResult } from './assessment-subject-evaluation.mjs';
import {
  computeDeclarationAfterChange, computeDocumentationWithExclusions, computeInnovativeNotification, computeDistributorResponses, computeOrderedMeasures, computeStatementInputs,
} from '../../../packages/packaging-master/src/statements.mjs';
import { loadDeclaredRecordInputsForRun } from './declared-records-inputs.mjs';
import {
  computeClaimMinimumComparison, computeEnvironmentalClaims, computeHeavyMetals, computeHeavyMetalsLimitEnforceable, computeHeavyMetalsDerogation, computeHeavyMetalsLimitSatisfied, computeIdentification,
  computeManufacturerDetails, computeMassBalance, computeRecycledShare, computeVolumeRelation, computePfas,
  computeAuthorisedRepresentative, computeAuthorityRequests, computeChangeReassessment, computeCorrectiveMeasures, computeDeemedManufacturer,
  computeDocumentationRetention, computeFailingFindings, computeOperatorVerifications, computeSupplierInformation,
  computeTechnicalDocumentationCompleteness, SUPPLIER_INFORMATION_EVIDENCE_TYPE,
  computeChainOfCustody, computeContactSensitivePackaging, computeSubstancesAssessment, computeSubstancesAssessmentContent, computeReuseConditions, computeRecycledContentCategory, computePlasticPresence,
  computeProhibitedFormats, SUPPLIER_WIDE_EVIDENCE_TYPES,
} from '@openppwr/packaging-domain';

// Rules that read the corrective-measure inputs. Their own earlier failures are not a finding the measure is a
// response to: a rule failing because no measure exists would otherwise "identify" the very finding it asks for.
const isCorrectiveMeasureInput = (name) => typeof name === 'string' && name.startsWith('derived.correctiveMeasure');
const onArticles5To12 = (rule) => /^Article (?:[5-9]|1[0-2])(?![0-9])/u.test(rule.legalBasis?.article ?? '');

function serviceError(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }

// One rule against one packaging, honouring `applicability.inputConditions`.
//
// The engine (`evaluateAssessment`) scopes by date, country and packaging type and knows nothing about
// conditions on an input, so they are resolved here, around it, with these rules:
//   * a condition that definitely does not hold gives NOT_APPLICABLE, with the failed conditions as the
//     trace (`passed: true`: the scoping decision itself is not a failure) and no evidence, no missing
//     input. NOT_APPLICABLE creates no gap, and the gap planning (`planGapChanges`) closes one that an earlier run opened;
//   * a condition that cannot be decided leaves the rule in scope and makes its input count as missing, so
//     the result is UNKNOWN with a gap naming the input - never NOT_APPLICABLE, because an obligation is not
//     taken off a packaging about which nothing is known (this includes a value that is present but of the wrong
//     type: not comparable is not "does not hold"). Validation requires the input to be declared in
//     `requiredInputs`; adding it again here protects a rule stored before that check existed;
//   * a rule the engine already scoped out (withdrawn, not yet or no longer in force, wrong country or type)
//     keeps the engine's reason.
export function evaluateRuleForPackaging({ assessmentId, rule, input = {}, evidence = [], at = new Date(), subject = null }) {
  const conditions = evaluateInputConditions(rule?.applicability, input);
  const guarded = conditions.unresolvedInputs.length
    ? { ...rule, requiredInputs: [...new Set([...rule.requiredInputs, ...conditions.unresolvedInputs])] }
    : rule;
  const result = evaluateAssessment({ assessmentId, rule: guarded, input, evidence, at, subject });
  if (result.outcome === 'NOT_APPLICABLE') return result;
  if (conditions.status === 'UNRESOLVED' && result.outcome !== 'UNKNOWN') {
    // The input is present but cannot be compared (a string where a boolean was expected). It is not missing,
    // so the engine went on to decide the checks; whether the rule applies is still not known, so the answer
    // is UNKNOWN, with a gap that names the input, and not a PASS or FAIL for a rule that may not apply.
    return {
      ...result,
      outcome: 'UNKNOWN',
      trace: conditions.conditions.filter((item) => item.state === 'UNRESOLVED').map((item) => ({
        code: 'applicability_condition_unresolved', conditionId: item.conditionId, field: item.input, passed: false,
      })),
      missingInputs: conditions.unresolvedInputs,
    };
  }
  if (conditions.status !== 'NOT_MET') return result;
  return {
    ...result,
    outcome: 'NOT_APPLICABLE',
    evidenceIds: [],
    trace: conditions.failed.map((item) => ({
      code: 'input_condition_not_met', conditionId: item.conditionId, field: item.input, operator: item.operator,
      expected: item.expected, actual: item.actual, passed: true,
    })),
    missingInputs: [],
    missingEvidence: [],
  };
}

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
    // What a verdict of the rule is about; a version stored before subject kinds existed is a rule about a packaging.
    subjectKind: row.subject_kind ?? 'packaging',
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

// The identifier of a gap of any subject. A gap of a packaging keeps the derivation of every earlier release, so that no identifier changes; a gap of another
// subject adds the kind and the key of the subject to the text, so that one cause of two subjects is two gaps.
export function gapIdentityOfSubject(tenantId, descriptor, ruleId, discriminator) {
  if (descriptor.kind === 'packaging') return gapIdentity(tenantId, descriptor.subject.packagingId, ruleId, discriminator);
  const hash = createHash('sha256').update(`${tenantId}:${descriptor.kind}:${descriptor.key}:${ruleId}:${discriminator}`).digest('hex').slice(0, 24).toUpperCase();
  return { id: `GAP-${hash}`, deduplicationKey: discriminator };
}

// What a result is about, from the item a writer is given: a packaging ({ id }), a packaging on a market ({ id, subjectKind, subject }) or a subject
// of another kind ({ subjectKind, subject }).
export function subjectDescriptorOf(item) {
  const kind = item.subjectKind ?? 'packaging';
  const subject = kind === 'packaging' ? { packagingId: item.id } : item.subject;
  return { kind, subject, key: subjectKey(kind, subject), packagingId: PACKAGING_KINDS.includes(kind) ? subject.packagingId : null };
}

// What a result does to the gaps of its rule, as rows to write. The decision is made against the gaps read once for the
// whole packaging (`existingByRule`), so a run reads and writes gaps per packaging, not per rule. Nothing here touches the
// database: the same inputs give the same rows as the per-result path did, in the same order (updates of failed checks, then
// closures, then creations are independent rows of a unique key, so the order carries no meaning beyond being stable).
function planGapChanges(identity, descriptor, assessmentId, result, existingRows, at) {
  const failed = new Map();
  for (const item of (result.trace || []).filter((entry) => entry.passed === false)) {
    const discriminator = item.checkId || item.field || item.evidenceType || item.code;
    failed.set(discriminator, item);
  }
  const byKey = new Map(existingRows.map((gap) => [gap.deduplication_key, gap]));
  const updates = [];
  const inserts = [];
  for (const [discriminator, trace] of failed) {
    const current = byKey.get(discriminator);
    const event = { action: ['closed', 'superseded'].includes(current?.status) ? 'reopened' : 'assessment_linked', actorId: identity.actorId, assessmentId, at };
    if (current) {
      const status = ['closed', 'remediated', 'superseded'].includes(current.status) ? 'reopened' : current.status;
      updates.push({ id: current.id, assessment_id: assessmentId, rule_version: result.ruleVersion, status, history: [...(current.history || []), event], updated_at: at });
    } else {
      const key = gapIdentityOfSubject(identity.tenantId, descriptor, result.ruleId, discriminator);
      inserts.push({ id: key.id, packaging_id: descriptor.packagingId, subject_kind: descriptor.kind, subject: descriptor.subject, rule_id: result.ruleId, rule_version: result.ruleVersion, deduplication_key: key.deduplicationKey, assessment_id: assessmentId, history: [{ action: 'created', actorId: identity.actorId, assessmentId, code: trace.checkId || trace.code, at }] });
    }
  }
  for (const gap of existingRows) {
    if (!failed.has(gap.deduplication_key) && gap.status !== 'closed') {
      updates.push({ id: gap.id, assessment_id: assessmentId, rule_version: null, status: 'closed', history: [...(gap.history || []), { action: 'closed_by_reassessment', actorId: identity.actorId, assessmentId, at }], updated_at: at });
    }
  }
  return { updates, inserts };
}

// The verifier holds no right to change a gap: the database changes it for the verifier, under the guards of the database.
export async function updateGapsThroughDatabase(client, descriptor, updates) {
  await client.query('SELECT update_openppwr_gaps($1::jsonb)', [JSON.stringify(updates)]);
}

async function applyGapUpdates(client, descriptor, updates) {
  await client.query(
    `UPDATE gaps g SET current_assessment_id = t.assessment_id, rule_version = coalesce(t.rule_version, g.rule_version), status = t.status, history = t.history, updated_at = t.updated_at
       FROM jsonb_to_recordset($1::jsonb) AS t(id text, assessment_id uuid, rule_version text, status text, history jsonb, updated_at timestamptz)
      WHERE g.id = t.id AND g.subject_kind = $2 AND g.subject_key = $3`,
    [JSON.stringify(updates), descriptor.kind, descriptor.key],
  );
}

// A result that an incremental run found unchanged and confirmed does not pass through the writer of new results, so a gap that was superseded while its subject
// was away (a market withdrawn, then entered again) would stay superseded under a result that still fails. This brings it back, from the confirmed assessment: only
// gaps in the status `superseded` whose check fails in that result, and nothing else. `entries` carry `assessmentId` (the confirmed one), `rule`, `result`.
export async function reopenSupersededGaps(client, identity, descriptor, entries, atIso, writeUpdates = applyGapUpdates) {
  const failing = entries.filter((entry) => (entry.result.trace || []).some((item) => item.passed === false));
  if (!failing.length) return 0;
  const existing = await client.query(
    "SELECT * FROM gaps WHERE subject_kind=$1 AND subject_key=$2 AND rule_id = ANY($3::text[]) AND status = 'superseded' ORDER BY rule_id, id FOR UPDATE",
    [descriptor.kind, descriptor.key, failing.map((entry) => entry.rule.id)]);
  if (!existing.rowCount) return 0;
  const byRule = new Map();
  for (const gap of existing.rows) {
    if (!byRule.has(gap.rule_id)) byRule.set(gap.rule_id, []);
    byRule.get(gap.rule_id).push(gap);
  }
  const updates = [];
  for (const entry of failing) {
    const planned = planGapChanges(identity, descriptor, entry.assessmentId, entry.result, byRule.get(entry.rule.id) || [], atIso);
    updates.push(...planned.updates.filter((update) => update.status === 'reopened'));
  }
  if (updates.length) await writeUpdates(client, descriptor, updates);
  return updates.length;
}

// The gaps and the audit events of results that are valid: one locked read of the gaps of the subject, the decisions in memory, one update and one insert
// statement, then one audit event for each assessment. `entries` carry `assessmentId`, `rule`, `result`. Written by the synchronous writer when it inserts a
// result and by the verifier when it promotes a proposal: the same rows either way.
export async function recordGapsAndAudit(client, identity, descriptor, item, entries, atIso, writeUpdates = applyGapUpdates) {
  const ruleIds = entries.map((entry) => entry.rule.id);
  // Gaps: one locked read for the packaging, the decisions in memory, one update and one insert statement.
  const existing = await client.query('SELECT * FROM gaps WHERE subject_kind=$1 AND subject_key=$2 AND rule_id = ANY($3::text[]) ORDER BY rule_id, id FOR UPDATE', [descriptor.kind, descriptor.key, ruleIds]);
  const existingByRule = new Map();
  for (const gap of existing.rows) {
    if (!existingByRule.has(gap.rule_id)) existingByRule.set(gap.rule_id, []);
    existingByRule.get(gap.rule_id).push(gap);
  }
  const updates = [];
  const inserts = [];
  for (const entry of entries) {
    const planned = planGapChanges(identity, descriptor, entry.assessmentId, entry.result, existingByRule.get(entry.rule.id) || [], atIso);
    updates.push(...planned.updates);
    inserts.push(...planned.inserts);
  }
  if (updates.length) await writeUpdates(client, descriptor, updates);
  if (inserts.length) {
    await client.query(
      `INSERT INTO gaps (tenant_id,id,packaging_id,subject_kind,subject,rule_id,rule_version,deduplication_key,current_assessment_id,status,history)
       SELECT $1::uuid, t.id, t.packaging_id, t.subject_kind, t.subject, t.rule_id, t.rule_version, t.deduplication_key, t.assessment_id, 'open', t.history
         FROM jsonb_to_recordset($2::jsonb) AS t(id text, packaging_id text, subject_kind text, subject jsonb, rule_id text, rule_version text, deduplication_key text, assessment_id uuid, history jsonb)`,
      [identity.tenantId, JSON.stringify(inserts)],
    );
  }
  // Audit: every event is appended by the database function, one call per event, in rule order, in one statement. The calls are
  // ordered by the ordinality of the input and the function is volatile, so each call reads the head the previous one wrote.
  await client.query(
    `SELECT a.event_id FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS e(value, ord)
       CROSS JOIN LATERAL append_openppwr_audit_event($1::text, 'assessment.completed', 'assessment', e.value->>'assessmentId', e.value->'event') AS a
      ORDER BY e.ord`,
    [client.openppwrActorCredential ?? null, JSON.stringify(entries.map((entry) => ({
      assessmentId: entry.assessmentId,
      event: descriptor.kind === 'packaging'
        ? { packagingId: item.id, ruleId: entry.rule.id, ruleVersion: entry.rule.version, outcome: entry.result.outcome, evidenceIds: entry.result.evidenceIds }
        : { subjectKind: descriptor.kind, subject: descriptor.subject, ruleId: entry.rule.id, ruleVersion: entry.rule.version, outcome: entry.result.outcome, evidenceIds: entry.result.evidenceIds },
    })))],
  );
}

// One packaging's results written together: the same rows as one statement set per result, in one statement per kind.
//
// A run of 200 packagings under the whole K1 package (88 rules) wrote 17 600 results, each with a lock read, an update, two
// inserts, a gap read and an audit call: about 100 000 round trips, 113 s measured, against 19 s for computing the same results
// without writing. The rows, the `supersedes_id` chain, the gap histories and the audit events are the ones the per-result path
// wrote; only the number of statements changed. Each statement carries the rules in rule order; the audit events go through the
// same database function as before (migrations 020 and 037), called once per event inside one statement, so every event is its own
// row, hash-linked to the one before it, and is checked by `verifyAuditChain` exactly as before.
//
// The inputs of the packaging are sent once and copied by the database into each row: the snapshot of a result is the input
// the packaging was assessed on, which is the same for every rule.
// `options.confirm` (an incremental run): a pair whose input, evidence, rule version and result are the very ones of the current assessment is not written again;
// the assessment records the instant it was found still true (`confirmed_at`, migration 112) and the count is reported through `options.onConfirmed`. Everything
// else, and every pair of a full or selection run, is written as before.
export async function persistPackagingResults(client, identity, item, inputJson, allEntries, at, runId = null, options = {}) {
  if (!allEntries.length) return new Map();
  const descriptor = subjectDescriptorOf(item);
  let entries = allEntries;
  const confirmedByRule = new Map();
  if (options.confirm) {
    const same = await client.query(
      `SELECT a.id, a.rule_id FROM assessments a
         JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
         JOIN jsonb_to_recordset($4::jsonb) AS e(rule_id text, rule_version text, evidence jsonb, outcome text, explanation jsonb, missing_inputs jsonb, missing_evidence jsonb, evidence_ids jsonb) ON e.rule_id = a.rule_id
        WHERE a.subject_kind = $1 AND a.subject_key = $2 AND a.status = 'completed' AND a.rule_version = e.rule_version AND a.input_snapshot = $3::jsonb AND a.evidence_snapshot = e.evidence
          AND r.outcome = e.outcome AND r.explanation = e.explanation AND r.missing_inputs = e.missing_inputs AND r.missing_evidence = e.missing_evidence AND r.evidence_ids = e.evidence_ids
        FOR UPDATE OF a`,
      [descriptor.kind, descriptor.key, inputJson, JSON.stringify(allEntries.map((entry) => ({
        rule_id: entry.rule.id, rule_version: entry.rule.version, evidence: entry.evidence, outcome: entry.result.outcome, explanation: entry.result.trace,
        missing_inputs: entry.result.missingInputs, missing_evidence: entry.result.missingEvidence, evidence_ids: entry.result.evidenceIds ?? entry.result.evidence,
      })))],
    );
    for (const row of same.rows) confirmedByRule.set(row.rule_id, row.id);
    if (confirmedByRule.size) {
      // The instant the pair was evaluated for (the basis of the run), not the instant it was written: a file that expired in between is then seen as after it.
      await client.query('UPDATE assessments SET confirmed_at = $2::timestamptz WHERE id = ANY($1::uuid[])', [[...confirmedByRule.values()], at.toISOString()]);
      options.onConfirmed?.(confirmedByRule.size);
      entries = allEntries.filter((entry) => !confirmedByRule.has(entry.rule.id));
      if (!entries.length) return confirmedByRule;
    }
  }
  const atIso = at.toISOString();
  const ruleIds = entries.map((entry) => entry.rule.id);
  // The latest completed run of each rule, locked as the per-result read did (`FOR UPDATE` cannot be combined with
  // `DISTINCT ON`, so the winners are chosen in the subquery and the rows locked outside it).
  const priorResult = await client.query(
    `SELECT a.id, a.rule_id FROM assessments a
      WHERE a.id IN (SELECT DISTINCT ON (rule_id) id FROM assessments WHERE subject_kind=$1 AND subject_key=$2 AND rule_id = ANY($3::text[]) AND status='completed' ORDER BY rule_id, evaluated_at DESC, id DESC)
      ORDER BY a.rule_id FOR UPDATE`,
    [descriptor.kind, descriptor.key, ruleIds],
  );
  const priorByRule = new Map(priorResult.rows.map((row) => [row.rule_id, row.id]));
  if (priorByRule.size) await client.query(`UPDATE assessments SET status='superseded' WHERE id = ANY($1::uuid[])`, [[...priorByRule.values()]]);
  await client.query(
    `INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,supersedes_id,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at,run_id,subject_kind,subject)
     SELECT $1::uuid, (e.value->>'id')::uuid, $2::text, e.value->>'rule_id', e.value->>'rule_version', (e.value->>'supersedes_id')::uuid, $3::jsonb, e.value->'evidence_snapshot', $4::uuid, $5::timestamptz, $7::uuid, $8::text, $9::jsonb
       FROM jsonb_array_elements($6::jsonb) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord`,
    [identity.tenantId, descriptor.packagingId, inputJson, identity.actorId, atIso, JSON.stringify(entries.map((entry) => ({
      id: entry.assessmentId, rule_id: entry.rule.id, rule_version: entry.rule.version, supersedes_id: priorByRule.get(entry.rule.id) || null, evidence_snapshot: entry.evidence,
    }))), runId, descriptor.kind, JSON.stringify(descriptor.subject)],
  );
  await client.query(
    `INSERT INTO assessment_results (tenant_id,id,assessment_id,outcome,explanation,missing_inputs,missing_evidence,evidence_ids)
     SELECT $1::uuid, (e.value->>'id')::uuid, (e.value->>'assessment_id')::uuid, e.value->>'outcome', e.value->'explanation', e.value->'missing_inputs', e.value->'missing_evidence', e.value->'evidence_ids'
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord`,
    [identity.tenantId, JSON.stringify(entries.map((entry) => ({
      id: randomUUID(), assessment_id: entry.assessmentId, outcome: entry.result.outcome, explanation: entry.result.trace, missing_inputs: entry.result.missingInputs, missing_evidence: entry.result.missingEvidence, evidence_ids: entry.result.evidenceIds,
    })))],
  );
  await recordGapsAndAudit(client, identity, descriptor, item, entries, atIso);
  for (const [ruleId, id] of confirmedByRule) priorByRule.set(ruleId, id);
  return priorByRule;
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
// The calendar day of a DATE column. The driver returns local midnight, so the local components are the day.
function dayOf(value) {
  if (value instanceof Date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

// Work that waits for the review lock waits with a database connection in hand. Without a bound, a dozen simultaneous runs and
// freezes of one tenant take the whole pool and every other request times out (review R2c-01). The bound is taken before a
// connection is: one unit works, two may wait, the next is told to come back. Gap decisions have places of their own, so a long
// run does not turn them away.
export const REVIEW_WORK_PER_TENANT = 3;
const reviewWork = new Map();
export async function withReviewSlot(identity, kind, operation) {
  const key = `${kind}:${identity.tenantId}`;
  const taken = reviewWork.get(key) ?? 0;
  if (taken >= REVIEW_WORK_PER_TENANT) {
    throw Object.assign(serviceError('REVIEW_WORK_BUSY', 'An assessment or a review of this tenant is still running; retry shortly.', 429), { retryAfterSeconds: 10 });
  }
  reviewWork.set(key, taken + 1);
  try { return await operation(); } finally {
    const left = (reviewWork.get(key) ?? 1) - 1;
    if (left <= 0) reviewWork.delete(key); else reviewWork.set(key, left);
  }
}

// The writer a background run uses: the statements of `persistPackagingResults`, plus the run that wrote each assessment, which is
// what lets a chunk repeated after a crash fail on the unique index instead of writing a pair twice.
export function persistPackagingResultsForRun(runId, options = {}) {
  return (client, identity, item, inputJson, entries, at) => persistPackagingResults(client, identity, item, inputJson, entries, at, runId, options);
}

// The rules in force at `at`, mapped as the evaluation reads them: every rule identifier once, the version that wins where two
// versions of one identifier are in force.
export async function loadRulesInForce(client, at) {
  const ruleResult = await client.query(`SELECT * FROM rule_versions WHERE lifecycle_status IN ('draft','approved') AND effective_from <= $1 AND (effective_to IS NULL OR effective_to >= $1)`, [at.toISOString().slice(0,10)]);
  return ruleResult.rowCount
    ? selectApplicableRules(ruleResult.rows.map(ruleSelectionCandidate), { at }).map((candidate) => mapRule(candidate.row))
    : [];
}

// `writer` replaces the statements that store one packaging's results. It exists so that a test can run the same evaluation through a
// reference writer and compare what each leaves in the database; no route passes it.
export async function runAssessments(pool, identity, { packagingIds = null, at = new Date(), writer = persistPackagingResults } = {}) {
  return withReviewSlot(identity, 'review', () => withTenantTransaction(pool, identity, (client) => evaluateTenant(client, identity, { packagingIds, at, persist: true, writer }), { deadline: 'extended' }));
}

// R2b-02: the freeze does not trust the time stamps of the change log alone. It recomputes every packaging x rule in force with the
// very function a run uses (below), at the date of the freeze, inside the freeze's transaction and under the same lock, WITHOUT
// writing anything, and compares the result with the assessment on record. Whatever changed since the run - a transaction that
// committed after it, an update from an earlier version, a parent packaging, time passing (a mandate, a file, a document delivered
// straight to a packaging), a rule that came into force - shows as a difference in the inputs or the outcome.
// `onResult` receives one result at a time and nothing is kept: the inputs of every rule for every packaging at once took 400 MB
// for 200 packagings with the whole K1 package (review R2c-02).
export async function recomputeAssessments(client, identity, { packagingIds = null, at = new Date(), onResult } = {}) {
  return evaluateTenant(client, identity, { packagingIds, at, persist: false, onResult });
}

// One chunk of a background run: the evaluation of `runAssessments`, inside the transaction the caller opened, for the packagings and
// rules the options name, and written under the run the `writer` carries.
export function evaluateAssessmentChunk(client, identity, options) {
  return evaluateTenant(client, identity, { ...options, persist: true });
}

// The one evaluation. `persist` false reads and computes only: no requirement is reconciled, no assessment, gap or audit event is written.
//
// Options of a background chunk (all default to the behaviour of a whole run):
//   ruleIds      evaluate only these rules. Every input is still assembled against the whole set in force, so a restricted run
//                reads exactly what a whole run reads (the corrective-measure inputs depend on which rules are in force).
//   pairFilter   async ({ item, input, rules, evidenceFor }) => Set of rule ids to evaluate for this packaging, or null for all.
//                The rules left out are neither evaluated nor written: their current assessment stays as it is.
//   onOutcome    receives { packagingId, ruleId, ruleVersion, outcome } for each result written, and the run keeps no list of them.
//   onSkipped    receives { packagingId, skipped } with the number of in-scope rules a pair filter left out.
//   subjectScope Map from a subject kind to the Set of subject keys to evaluate, for rules whose subject is not a packaging. Left out: every such
//                subject of a run over all packagings, and those that touch the packagings of a run over some. An empty Map: none.
//   reconcile    false: the requirements are not reconciled (the assessor has no right to write them; the verifier does it).
//   packagingLoop false: no packaging is read (a chunk made of subjects of other kinds only).
async function evaluateTenant(client, identity, { packagingIds = null, at = new Date(), persist = true, onResult = null, writer = persistPackagingResults, ruleIds = null, pairFilter = null, onOutcome = null, onSkipped = null, subjectScope, packagingLoop = true, reconcile = true } = {}) {
  {
    // Taken before any read, and in the same order as the freeze takes it, so the pair cannot deadlock:
    // both acquire this key first and the audit chain's key second.
    //
    // Without it the freeze's readiness check and its gap read saw two different committed states under
    // READ COMMITTED, and a gap created in between passed the check and then appeared inside the frozen
    // review — an artifact stating the review was complete while containing an open gap.
    if (persist) await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reviewSerializationKey(identity.tenantId)]);
    // Requirements first: a rule loaded after the packaging, or a new version of a rule, has asked for documents that no
    // requirement exists for, and the run below would answer UNKNOWN for ever. Idempotent; creates only what is missing.
    if (persist && reconcile) await reconcileEvidenceRequirements(client, { tenantId: identity.tenantId, at, packagingIds: Array.isArray(packagingIds) && packagingIds.length ? packagingIds : null });
    // Every rule in force, not the newest one.
    //
    // This read carried `LIMIT 1` until migration 040 gave the product a way to hold a second rule. The
    // limit was never a statement about the regulation — two obligations from two articles are two
    // obligations — it was a consequence of there being exactly one rule to read. Collision handling now
    // lives in `selectApplicableRules`: different rule identifiers all stay in force, and two versions of
    // the same identifier resolve to exactly one, deterministically, so two runs over the same data
    // cannot disagree.
    const rules = await loadRulesInForce(client, at);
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
    const packages = packagingLoop ? await client.query(sql, parameters) : { rows: [] };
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
      `SELECT b.packaging_id, l.component_id, c.supplier_id AS component_supplier_id, l.quantity_base, l.quantity_kind, c.mass_g,
              c.recycled_content_pct AS component_recycled_pct, m.is_plastic, m.polymer_code, m.recycled_content_pct AS material_recycled_pct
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
        supplierId: line.component_supplier_id ?? null,
        quantityBase: line.quantity_base === null ? null : Number(line.quantity_base),
        quantityKind: line.quantity_kind,
        componentMassG: line.mass_g === null ? null : Number(line.mass_g),
        isPlastic: line.is_plastic,
        polymerCode: line.polymer_code ?? null,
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
    // highest version, then the newest row, for each evidence type.
    //
    // The group names WHAT the file speaks for (review finding U3, 1.3.0). A file is bound to a requirement, and the
    // requirement to one packaging, so a file documents that packaging only — except for the types of
    // `SUPPLIER_WIDE_EVIDENCE_TYPES`, which are statements about the supplier and count for each of its packagings.
    // Before this, every type was grouped by supplier alone, so a test report accepted for packaging A satisfied the
    // requirement of packaging B of the same supplier.
    const evidenceResult = await client.query(
      `SELECT DISTINCT ON (scope_key, r.rule_id, r.rule_version, e.evidence_type)
              CASE WHEN e.evidence_type = ANY($1::text[]) THEN 'supplier' ELSE 'packaging' END AS scope_kind,
              CASE WHEN e.evidence_type = ANY($1::text[]) THEN e.supplier_id ELSE r.packaging_id END AS scope_key,
              e.supplier_id, r.packaging_id, r.rule_id, r.rule_version,
              e.id, e.evidence_type, e.version, e.sha256, e.scan_status, e.review_status, e.expires_at
       FROM evidence_files e JOIN evidence_requirements r ON r.tenant_id=e.tenant_id AND r.id=e.requirement_id
       WHERE e.scan_status='clean' AND e.review_status='accepted'
         AND r.status <> 'superseded'
       ORDER BY scope_key, r.rule_id, r.rule_version, e.evidence_type, e.version DESC, e.created_at DESC`,
      [SUPPLIER_WIDE_EVIDENCE_TYPES],
    );
    const evidenceKey = (scopeKind, scopeKey, ruleId, ruleVersion) => [scopeKind, scopeKey, ruleId, ruleVersion].join(String.fromCharCode(31));
    const evidenceByScopeAndRule = new Map();
    for (const row of evidenceResult.rows) {
      const key = evidenceKey(row.scope_kind, row.scope_key, row.rule_id, row.rule_version);
      if (!evidenceByScopeAndRule.has(key)) evidenceByScopeAndRule.set(key, []);
      evidenceByScopeAndRule.get(key).push(row);
    }
    // The source data behind the K1 inputs (substances, claims, identification, manufacturer), one query per
    // table for the whole run rather than one per packaging, for the same reason as the lines above. Row-level
    // security scopes every read to the tenant, exactly as it does for `packaging` itself.
    const scoped = Array.isArray(packagingIds) && packagingIds.length;
    const scopeArgs = scoped ? [packagingIds] : [];
    const groupBy = (rows, key = 'packaging_id') => {
      const grouped = new Map();
      for (const row of rows) {
        if (!grouped.has(row[key])) grouped.set(row[key], []);
        grouped.get(row[key]).push(row);
      }
      return grouped;
    };
    const metalsByPackaging = groupBy((await client.query(`SELECT * FROM packaging_heavy_metal_results ${scoped ? 'WHERE packaging_id = ANY($1::text[])' : ''} ORDER BY seq`, scopeArgs)).rows);
    const pfasByPackaging = groupBy((await client.query(`SELECT * FROM packaging_pfas_results ${scoped ? 'WHERE packaging_id = ANY($1::text[])' : ''} ORDER BY seq`, scopeArgs)).rows);
    // The current claims, not every claim ever recorded. A corrected claim and the correction that replaced it
    // would otherwise both be counted, and the Article 14 rules count claims - so one correction would read as
    // two findings against the operator, which is the opposite of what correcting a claim is for.
    const claimsByPackaging = groupBy((await client.query(`SELECT *, (extract(epoch from created_at) * 1000000)::bigint::text AS created_at_us FROM packaging_environmental_claims_current ${scoped ? 'WHERE packaging_id = ANY($1::text[])' : ''} ORDER BY created_at`, scopeArgs)).rows);
    // Corrections and withdrawals are read separately and only for their timing. A review attests to what was
    // claimed when it was made, so changing what is claimed - by restating it or by dropping it - makes that
    // attestation stale just as surely as adding a claim does. Reading only the current claims would miss both:
    // a correction's own row is current, but a withdrawal leaves nothing current to carry its timestamp at all.
    const claimChangesByPackaging = groupBy((await client.query(
      `SELECT c.packaging_id, w.withdrawn_at AS changed_at, (extract(epoch from w.withdrawn_at) * 1000000)::bigint::text AS changed_at_us
         FROM packaging_environmental_claim_withdrawals w
         JOIN packaging_environmental_claims c ON c.tenant_id = w.tenant_id AND c.id = w.claim_id
        ${scoped ? 'WHERE c.packaging_id = ANY($1::text[])' : ''}`,
      scopeArgs,
    )).rows);
    const reviewsByPackaging = groupBy((await client.query(`SELECT *, (extract(epoch from reviewed_at) * 1000000)::bigint::text AS reviewed_at_us FROM packaging_claims_reviews ${scoped ? 'WHERE packaging_id = ANY($1::text[])' : ''} ORDER BY reviewed_at`, scopeArgs)).rows);
    const identificationByPackaging = groupBy((await client.query(`SELECT * FROM packaging_identification ${scoped ? 'WHERE packaging_id = ANY($1::text[])' : ''} ORDER BY created_at, id`, scopeArgs)).rows);
    // Manufacturer links in force on the assessment date. A link with no end date is open-ended.
    //
    // The contact point joins through a view and LEFT, not INNER. Article 15(6) asks whether the address a
    // manufacturer publishes is a single point at which it can in fact be contacted, and nobody having
    // answered that is a different fact from the answer being no. An INNER join would drop those operators
    // from the result entirely and computeManufacturerDetails would see a link with no contact point at all,
    // which reads the same as a link that was never recorded. LEFT keeps the row and hands over null, which
    // the rule reports as UNKNOWN with the input named, so the operator is told what to go and establish.
    const manufacturerResult = await client.query(
      `SELECT l.packaging_id, l.manufacturer_details_location, o.legal_name, o.registered_trade_name, o.trademark,
              o.address_line, o.city, o.country_code, c.single_point_of_contact
       FROM packaging_operators l
       JOIN economic_operators o ON o.tenant_id = l.tenant_id AND o.id = l.operator_id
       LEFT JOIN economic_operator_contact_point_current c ON c.tenant_id = l.tenant_id AND c.operator_id = l.operator_id
       WHERE l.role = 'manufacturer' AND l.valid_from <= $${scoped ? 2 : 1}::date AND (l.valid_to IS NULL OR l.valid_to >= $${scoped ? 2 : 1}::date)
       ${scoped ? 'AND l.packaging_id = ANY($1::text[])' : ''}`,
      [...scopeArgs, at.toISOString().slice(0, 10)],
    );
    const manufacturersByPackaging = new Map();
    for (const row of manufacturerResult.rows) {
      if (!manufacturersByPackaging.has(row.packaging_id)) manufacturersByPackaging.set(row.packaging_id, []);
      manufacturersByPackaging.get(row.packaging_id).push({
        legalName: row.legal_name, registeredTradeName: row.registered_trade_name, trademark: row.trademark,
        addressLine: row.address_line, city: row.city, countryCode: row.country_code, detailsLocation: row.manufacturer_details_location,
        // Left as null when no contact point has been recorded. Never coerced to false: see the join above.
        singlePointOfContact: row.single_point_of_contact ?? null,
      });
    }
    // The inputs of Articles 15(2) to 21. One query per table for the whole run, as above; each reads a
    // `*_current` view where the table is append-only, so a corrected record and its correction are never both
    // counted. Nothing is computed here: the rows go to the pure functions of `@openppwr/packaging-domain`.
    const atDay = at.toISOString().slice(0, 10);
    const dateIndex = scoped ? 2 : 1;
    const inScope = (column) => (scoped ? `WHERE ${column} = ANY($1::text[])` : '');
    const latestDocumentationResult = await client.query(
      `SELECT DISTINCT ON (packaging_id) * FROM technical_documentation ${inScope('packaging_id')} ORDER BY packaging_id, version DESC`,
      scopeArgs,
    );
    const documentationByPackaging = new Map(latestDocumentationResult.rows.map((row) => [row.packaging_id, row]));
    const documentationIds = latestDocumentationResult.rows.map((row) => row.id);
    const byDocumentation = async (table) => (documentationIds.length
      ? groupBy((await client.query(`SELECT * FROM ${table} WHERE documentation_id = ANY($1::uuid[]) ORDER BY created_at, id`, [documentationIds])).rows, 'documentation_id')
      : new Map());
    const drawingsByDocumentation = await byDocumentation('technical_documentation_drawings');
    const standardsByDocumentation = await byDocumentation('technical_documentation_standards');
    const testReportsByDocumentation = await byDocumentation('technical_documentation_test_reports');
    const declarationsByPackaging = groupBy((await client.query(`SELECT * FROM eu_declarations_of_conformity ${inScope('packaging_id')} ORDER BY version`, scopeArgs)).rows);
    const declarationIds = [...declarationsByPackaging.values()].flat().map((row) => row.id);
    const signaturesByDeclaration = declarationIds.length
      ? groupBy((await client.query('SELECT *, (extract(epoch from created_at) * 1000000)::bigint::text AS created_at_us FROM eu_declaration_signatures WHERE declaration_id = ANY($1::uuid[]) ORDER BY created_at, id', [declarationIds])).rows, 'declaration_id')
      : new Map();
    const measuresByPackaging = groupBy((await client.query(`SELECT * FROM corrective_measures_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const notificationsByPackaging = groupBy((await client.query(`SELECT * FROM corrective_measure_notifications_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const requestsByPackaging = groupBy((await client.query(`SELECT * FROM authority_requests_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const requestResponsesByPackaging = groupBy((await client.query(`SELECT * FROM authority_request_responses_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    // The Member States the packaging is made available in (migration 056), withdrawn ones included: Article 15(8)
    // asks for the authority of the State where it was made available, and a later withdrawal does not undo that.
    const marketsByPackaging = groupBy((await client.query(`SELECT packaging_id, country_code, withdrawn_on FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    // Article 15(4): the change log (migration 055) and the assessment runs its rows link to as the re-assessment.
    // Only the date of a linked run is read; whether the run satisfies Article 38 is not something a row can show.
    const changesByPackaging = groupBy((await client.query(`SELECT * FROM packaging_change_log_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const linkedReassessmentIds = [...new Set([...changesByPackaging.values()].flat().map((row) => row.reassessment_assessment_id).filter(Boolean))];
    const reassessmentRuns = linkedReassessmentIds.length
      ? (await client.query('SELECT id, evaluated_at FROM assessments WHERE id = ANY($1::uuid[])', [linkedReassessmentIds])).rows
      : [];
    const verificationsByPackaging = groupBy((await client.query(`SELECT * FROM operator_verifications_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    // Every role link in force, not only the manufacturer's: Articles 17 to 21 read the importer, the distributor
    // and the authorised representative from the same table.
    const operatorLinkResult = await client.query(
      `SELECT l.packaging_id, l.operator_id, l.role, l.designation_basis, l.manufacturer_details_location, l.importer_details_location,
              o.legal_name, o.registered_trade_name, o.trademark, o.address_line, o.city, o.country_code
       FROM packaging_operators l
       JOIN economic_operators o ON o.tenant_id = l.tenant_id AND o.id = l.operator_id
       WHERE l.valid_from <= $${dateIndex}::date AND (l.valid_to IS NULL OR l.valid_to >= $${dateIndex}::date)
       ${scoped ? 'AND l.packaging_id = ANY($1::text[])' : ''}
       ORDER BY l.packaging_id, l.role, l.valid_from, l.id`,
      [...scopeArgs, atDay],
    );
    const operatorLinksByPackaging = groupBy(operatorLinkResult.rows);
    const mandates = (await client.query('SELECT * FROM authorised_representative_mandates ORDER BY valid_from, id')).rows;
    // The registers of migrations 057 to 061, each through its `*_current` view so a correction and the record it
    // replaces are never both counted. Rows are handed over in the camelCase shape the pure functions document.
    const factsByPackaging = groupBy((await client.query(`SELECT * FROM deemed_manufacturer_facts_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const microStatements = (await client.query('SELECT * FROM operator_micro_enterprise_statements_current ORDER BY seq')).rows.map((row) => ({
      id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, isMicroEnterprise: row.is_micro_enterprise,
      validFrom: row.valid_from, validTo: row.valid_to,
    }));
    const derogationFactsByPackaging = groupBy((await client.query(`SELECT * FROM heavy_metal_derogation_facts_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const exemptionFactsByPackaging = groupBy((await client.query(`SELECT * FROM exemption_facts_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    // Migrations 077 and 078: statements, Annex VII exclusions and the Article 6(10) notification, one read per table for the run.
    const statementsByPackaging = groupBy((await client.query(`SELECT * FROM packaging_statements_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const annexExclusionsByPackaging = groupBy((await client.query(`SELECT * FROM annex_vii_element_exclusions_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const innovativeByPackaging = groupBy((await client.query(`SELECT * FROM innovative_packaging_notifications_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    // Migrations 120 to 123: links of substance results to test reports, languages, authority decisions and the inventory of marks.
    const declaredRecordInputs = await loadDeclaredRecordInputsForRun(client, packages.rows, { at, linesByPackaging, statementsByPackaging });
    // The inputs of the EPR, re-use system and minimisation rules: one read per table for the whole run (the same calculations
    // the registers' own routes use; see `assessment-bulk-inputs.mjs`).
    const eprInputsByPackaging = await loadEprInputsForRun(client, identity.tenantId, scoped ? packagingIds : null, { at });
    const reuseSystemInputsByPackaging = await loadReuseSystemInputsForRun(client, identity.tenantId, packages.rows, { at });
    const minimisationInputsByPackaging = await loadMinimisationInputsForRun(client, identity.tenantId, packages.rows, { at });
    const documentationInputsByPackaging = await loadDocumentationInputsForRun(client, identity.tenantId, packages.rows, { at });
    const obligationRecordInputsByPackaging = await loadObligationRecordInputsForRun(client, identity.tenantId, packages.rows, { at });
    const reuseTargetInputsByPackaging = await loadReuseTargetInputsForRun(client, identity.tenantId, packages.rows, { at });
    // Article 44 registration records (migrations 090-092), compostability and recycled content per plant and year (093-095): one read per table.
    const eprRegistrationByPackaging = await loadEprRegistrationInputsForRun(client, identity.tenantId, packages.rows.map((row) => row.id), { at });
    const preparedActs = await loadPreparedActsInputsForRun(client, identity.tenantId, packages.rows, { at });
    const emptyEprInputs = { 'derived.eprAuthorisationChangeCount': 0, 'derived.eprAuthorisationChangesNotified': null, 'derived.eprRegistrationChangeCount': 0, 'derived.eprRegistrationChangesNotified': null, ...computeEprRuleInputs({ at }).inputs };
    const reuseConditionsByPackaging = groupBy((await client.query(`SELECT * FROM packaging_reuse_conditions_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const substanceAssessmentsByPackaging = groupBy((await client.query(`SELECT * FROM substances_of_concern_assessments_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const substanceItemsByPackaging = groupBy((await client.query(`SELECT * FROM substances_of_concern_assessment_items_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const substanceEvidenceIds = [...new Set([...substanceAssessmentsByPackaging.values()].flat().map((row) => row.evidence_id).filter(Boolean))];
    const substanceEvidence = substanceEvidenceIds.length
      ? (await client.query('SELECT id, evidence_type, review_status, scan_status, expires_at FROM evidence_files WHERE id = ANY($1::uuid[])', [substanceEvidenceIds])).rows.map((row) => ({
        id: row.id, type: row.evidence_type, status: row.review_status, scanStatus: row.scan_status, expiresAt: row.expires_at?.toISOString() ?? null,
      }))
      : [];
    const substanceEvidenceBound = await loadPackagingEvidenceIds(client, identity.tenantId, packages.rows.map((row) => row.id), { at, anyStatus: true });
    const formatClassificationsByPackaging = groupBy((await client.query(`SELECT * FROM packaging_format_classifications_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    const formatDerogationsByPackaging = groupBy((await client.query(`SELECT * FROM packaging_format_derogations_current ${inScope('packaging_id')} ORDER BY seq`, scopeArgs)).rows);
    // The supplier of an importer or distributor is whoever handed the packaging over; the country is that party's.
    const chainByPackaging = groupBy((await client.query(
      `SELECT c.packaging_id, c.from_operator_id, c.to_operator_id, c.transferred_on, c.reusability, c.retain_until, o.country_code AS from_country_code
       FROM packaging_chain_of_custody c
       JOIN economic_operators o ON o.tenant_id = c.tenant_id AND o.id = c.from_operator_id
       ${inScope('c.packaging_id')} ORDER BY c.transferred_on, c.id`,
      scopeArgs,
    )).rows);
    const supplierInformationEvidence = (await client.query(
      // A file under a requirement of a supplier that no longer supplies (status superseded, migration 076) is not evidence of today.
      `SELECT f.supplier_id, f.evidence_type, f.review_status, f.scan_status, f.expires_at FROM evidence_files f
         LEFT JOIN evidence_requirements r ON r.tenant_id = f.tenant_id AND r.id = f.requirement_id
        WHERE f.evidence_type = $1 AND (r.id IS NULL OR r.status <> 'superseded')`,
      [SUPPLIER_INFORMATION_EVIDENCE_TYPE],
    )).rows.map((row) => ({
      supplierId: row.supplier_id, type: row.evidence_type, status: row.review_status, scanStatus: row.scan_status, expiresAt: row.expires_at?.toISOString() ?? null,
    }));
    // (R2b-02) A recomputation leaves out the packaging's latest run - the assessments being checked, which that run never read as history,
    // whatever has become of their rule since - and keeps every earlier one, so that it sees what the run saw.
    // The history of results, for the date a finding began: a corrective measure is judged against the first
    // failure of the run that is still going on, not against the latest re-assessment of it.
    const resultHistoryByPackaging = groupBy((await client.query(
      `SELECT a.packaging_id, a.rule_id, a.evaluated_at, (extract(epoch from a.evaluated_at) * 1000000)::bigint::text AS evaluated_at_us, r.outcome, v.legal_basis->>'article' AS legal_article
       FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
       JOIN rule_versions v ON v.tenant_id = a.tenant_id AND v.rule_id = a.rule_id AND v.version = a.rule_version
       ${persist ? '' : `LEFT JOIN (SELECT tenant_id, packaging_id, max(evaluated_at) AS evaluated_at FROM assessments WHERE status = 'completed' AND subject_kind = 'packaging' GROUP BY tenant_id, packaging_id) latest
         ON latest.tenant_id = a.tenant_id AND latest.packaging_id = a.packaging_id`}
       WHERE a.subject_kind = 'packaging' AND a.status IN ('completed', 'superseded') AND a.evaluated_at <= $${dateIndex}::timestamptz ${scoped ? 'AND a.packaging_id = ANY($1::text[])' : ''}
         ${persist ? '' : "AND (a.status <> 'completed' OR a.evaluated_at IS DISTINCT FROM latest.evaluated_at)"}
       ORDER BY a.evaluated_at, a.id`,
      [...scopeArgs, at.toISOString()],
    )).rows);
    const correctiveMeasureRuleIds = rules.filter((rule) => (rule.requiredInputs || []).some(isCorrectiveMeasureInput)).map((rule) => rule.id);
    // Article 15(8), first sentence, names "Articles 5 to 12". Their packaging rules are judged once before the corrective-measure inputs are set, so that the
    // findings of this run count as well as the recorded ones and the first assessment already gives the final answer. A recomputation dates them as the run
    // it checks did: it has left that run out of the history above.
    const findingRules = correctiveMeasureRuleIds.length
      ? rules.filter((rule) => (rule.subjectKind ?? 'packaging') === 'packaging' && !correctiveMeasureRuleIds.includes(rule.id))
      : [];
    const checkedRunAt = new Map(persist ? [] : (await client.query(
      `SELECT packaging_id, max(evaluated_at) AS evaluated_at FROM assessments WHERE status = 'completed' AND subject_kind = 'packaging' AND evaluated_at <= $${dateIndex}::timestamptz ${scoped ? 'AND packaging_id = ANY($1::text[])' : ''} GROUP BY packaging_id`,
      [...scopeArgs, at.toISOString()],
    )).rows.map((row) => [row.packaging_id, row.evaluated_at]));
    const responses = [];
    // The rules by the kind of their subject. The packaging pass below judges the rules about a packaging as it always did; the rules about a
    // packaging on a market are judged once per market of the packaging; the rules about a producer are judged by their own pass after it; a rule of
    // a kind this release does not compute leaves every packaging UNKNOWN. A packaging that belongs to no subject of a kind its rule needs is not
    // left out: it gets a result about the packaging that names the missing link.
    const kindOfRule = (rule) => rule.subjectKind ?? 'packaging';
    const rulesInRun = ruleIds ? rules.filter((rule) => ruleIds.has(rule.id)) : rules;
    const packagingRules = rulesInRun.filter((rule) => kindOfRule(rule) === 'packaging');
    const marketRules = rulesInRun.filter((rule) => kindOfRule(rule) === 'packaging_market');
    // The inputs that exist only for a packaging on one market (format of the packaging, home composting, the re-use incentive of the country): read once for the run.
    // Article 15(8) from rule version 2.0.0: the failing results about a packaging on a market and about a plant in a year count as well.
    const readsSubjectFindings = rules.some((rule) => (rule.requiredInputs || []).includes('derived.correctiveMeasureRecordedForEveryFinding'));
    const marketFindingRules = readsSubjectFindings ? rules.filter((rule) => kindOfRule(rule) === 'packaging_market' && onArticles5To12(rule)) : [];
    const marketContext = (marketRules.length || marketFindingRules.length) && packages.rows.length
      ? await loadMarketSubjectContext(client, identity.tenantId, packages.rows.map((row) => ({ id: row.id, reusable: row.reusable ?? null })), { at })
      : null;
    const operatorRules = rulesInRun.filter((rule) => COMPUTED_KINDS.includes(kindOfRule(rule)));
    const unsupportedRules = [];
    const operatorKindsInRun = [...new Set(operatorRules.map(kindOfRule))];
    const universe = operatorKindsInRun.length ? await loadSubjectUniverse(client, identity.tenantId, operatorKindsInRun, { at }) : null;
    const unassignedOfOperator = new Map(); // packaging id -> [{ kind, country, missing }]
    const subjectFindings = readsSubjectFindings && packages.rows.length
      ? await loadSubjectFindings(client, identity.tenantId, {
        rules: rules.filter(onArticles5To12), universe, marketContext, at, persist, packagingIds: scoped ? packagingIds : null,
        evaluate: ({ rule, input: subjectInput, evidence, subject }) => evaluateRuleForPackaging({ assessmentId: randomUUID(), rule, input: subjectInput, evidence, at, subject }).outcome,
      })
      : null;
    if (universe) {
      for (const [packagingId, links] of unassignedByPackaging(operatorKindsInRun.map((kind) => universe.sets[kind]))) unassignedOfOperator.set(packagingId, links);
    }
    // The packagings whose latest result for a rule of another kind is the "belongs to no subject" one, or "does not apply" with a reason: when they come to belong
    // to a subject, that result is closed by one that says so, and does not stay as the current one (a dossier would show "does not apply" beside the subject's result).
    const nonPackagingRuleIds = [...marketRules, ...operatorRules, ...unsupportedRules].map((rule) => rule.id);
    // The packagings the rules of a kind do not apply to, with the reason, and the packagings that belong to a subject of the kind (a subject answers for them).
    const notApplicableOfOperator = universe ? notApplicableByPackaging(operatorKindsInRun.map((kind) => universe.sets[kind])) : new Map();
    const coveredByKind = new Map();
    if (universe) {
      for (const kind of operatorKindsInRun) {
        const entries = kind === 'plant_year' ? (universe.plant?.subjects?.values() ?? []) : (universe.operator?.[kind]?.values() ?? []);
        coveredByKind.set(kind, new Set([...entries].flatMap((found) => found.packagingIds ?? [])));
      }
    }
    const wasUnassigned = new Set();
    if (persist && nonPackagingRuleIds.length && packages.rows.length) {
      const prior = await client.query(
        `SELECT a.packaging_id, a.rule_id FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
          WHERE a.id IN (SELECT DISTINCT ON (packaging_id, rule_id) id FROM assessments WHERE subject_kind = 'packaging' AND status = 'completed' AND rule_id = ANY($1::text[]) AND packaging_id = ANY($2::text[]) ORDER BY packaging_id, rule_id, evaluated_at DESC, id DESC)
            AND ((r.outcome = 'UNKNOWN' AND r.explanation @> '[{"code":"subject_unassigned"}]'::jsonb)
              OR (r.outcome = 'NOT_APPLICABLE' AND r.explanation -> 0 ->> 'code' = ANY($3::text[])))`,
        [nonPackagingRuleIds, packages.rows.map((row) => row.id), [...NOT_APPLICABLE_REASONS]],
      );
      for (const row of prior.rows) wasUnassigned.add(`${row.packaging_id}\u001f${row.rule_id}`);
    }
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
        // Where the packaging is made available now; a rule applies when any of these is in its scope. A withdrawn
        // market is left out here and kept for Article 15(8) below. The main country is always part of the set.
        markets: [...new Set([
          ...(item.country ? [item.country] : []),
          ...(marketsByPackaging.get(item.id) || []).filter((row) => row.withdrawn_on === null).map((row) => row.country_code),
        ])].sort(),
        recycledContentPct:item.recycled_content_pct === null ? null : Number(item.recycled_content_pct),
        packagingLevel: packagingLevelOf(item).level,
        // Where the level comes from: recorded, or taken from a type that is one of the four levels (installations before the level existed).
        packagingLevelSource: packagingLevelOf(item).source,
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
        // B6: the figure Article 7(1) is compared with leaves out plastic parts below 5 % of the unit weight (Article 7(5)(b)).
        'derived.recycledSharePlasticFromBom': recycled.recycledSharePlasticExcludingMinorParts ?? null,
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
      // The K1 inputs. Each is null when its data does not exist and never 0 or false in that case: a rule's
      // `requiredInputs` reads null as missing (UNKNOWN plus a gap), while 0 satisfies `lte`/`lt` and false
      // satisfies nothing but is *present*. `heavyMetalsLimitEnforceable` is true or null by design and is never
      // false, because the engine would turn false into FAIL for a packaging that is merely inside the crystal
      // glass derogation. See docs/regulatory/K1_RULE_PACK.md, "Data the rules need".
      const foodContact = item.food_contact ?? null;
      const metals = computeHeavyMetals({
        componentIds: (linesByPackaging.get(item.id) || []).map((line) => line.componentId),
        results: metalsByPackaging.get(item.id) || [],
        at,
      });
      const pfas = computePfas({ foodContact, results: pfasByPackaging.get(item.id) || [], at });
      const claimFigures = computeEnvironmentalClaims({
        claims: claimsByPackaging.get(item.id) || [],
        reviews: reviewsByPackaging.get(item.id) || [],
        changes: claimChangesByPackaging.get(item.id) || [],
      });
      const identification = computeIdentification({ elements: identificationByPackaging.get(item.id) || [] });
      const manufacturer = computeManufacturerDetails({ links: manufacturersByPackaging.get(item.id) || [] });
      // Articles 15(2) to 21. The rows are mapped to the camelCase shape the pure functions document.
      const documentationRow = documentationByPackaging.get(item.id) ?? null;
      const documentation = documentationRow && {
        id: documentationRow.id, version: documentationRow.version, reusability: documentationRow.reusability,
        placedOnMarketOn: documentationRow.placed_on_market_on, retainUntil: documentationRow.retain_until ?? null,
        applicableRequirementsStatement: documentationRow.applicable_requirements_statement,
        riskAnalysisOfNonConformity: documentationRow.risk_analysis_of_non_conformity,
        generalDescription: documentationRow.general_description, intendedUse: documentationRow.intended_use,
        conceptualDesignDescription: documentationRow.conceptual_design_description,
        materialsOfComponentsDescription: documentationRow.materials_of_components_description,
        drawingsExplanations: documentationRow.drawings_explanations,
        standardsNotAppliedSolutionsDescription: documentationRow.standards_not_applied_solutions_description,
        assessmentsDescription: documentationRow.assessments_description,
        manufacturingControlDescription: documentationRow.manufacturing_control_description,
      };
      const declarationRows = declarationsByPackaging.get(item.id) || [];
      const technicalDocumentation = computeTechnicalDocumentationCompleteness({
        documentation,
        drawings: (drawingsByDocumentation.get(documentationRow?.id) || []).map((row) => ({ drawingKind: row.drawing_kind, reference: row.reference })),
        standards: (standardsByDocumentation.get(documentationRow?.id) || []).map((row) => ({ reference: row.reference })),
        testReports: (testReportsByDocumentation.get(documentationRow?.id) || []).map((row) => ({ reportReference: row.report_reference })),
        declarations: declarationRows.map((row) => ({ id: row.id, documentationId: row.documentation_id, version: row.version })),
        signatures: declarationRows.flatMap((row) => signaturesByDeclaration.get(row.id) || [])
          .map((row) => ({ declarationId: row.declaration_id, dateOfIssue: row.date_of_issue, signatoryName: row.signatory_name })),
      });
      const retention = computeDocumentationRetention({ documentation });
      // The register and the country recorded on the packaging together: a packaging imported after migration 056 has
      // no register row for its main country, and recording a second market must not make the first one disappear. A value that is not a two-letter code leaves the notification input null (see the function).
      const registeredMarkets = (marketsByPackaging.get(item.id) || []).map((row) => row.country_code);
      const country = typeof item.country === 'string' ? item.country.trim().toUpperCase() : null;
      const madeAvailableIn = [...new Set([...(country ? [country] : []), ...registeredMarkets])];
      const markets = madeAvailableIn.length ? madeAvailableIn : null;
      // The role in which an operator acted (migration 066): a measure or request with no role is read as the manufacturer's,
      // which is how every record made before the column existed was written; the other three roles have rules of their own.
      const roleOf = (row) => row.acting_role ?? 'manufacturer';
      const measureRowsOf = (role) => (measuresByPackaging.get(item.id) || []).filter((row) => roleOf(row) === role);
      const correctiveFor = (role, findings = null) => computeCorrectiveMeasures({
        measures: measureRowsOf(role).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, measureTakenOn: row.measure_taken_on, nonconformityIdentifiedOn: row.nonconformity_identified_on })),
        notifications: (notificationsByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, measureId: row.measure_id, supersedesId: row.supersedes_id, authorityMemberState: row.authority_member_state,
          informedOfNonCompliance: row.informed_of_non_compliance, informedOfMeasures: row.informed_of_measures,
        })),
        findings,
        markets,
        at,
      });
      const corrective = correctiveFor('manufacturer');
      const authorityRequestsFor = (role) => computeAuthorityRequests({
        requests: (requestsByPackaging.get(item.id) || []).filter((row) => roleOf(row) === role).map((row) => ({
          id: row.id, supersedesId: row.supersedes_id, receivedOn: row.received_on, responseDueOn: row.response_due_on, responsePeriodDays: row.response_period_days,
        })),
        responses: (requestResponsesByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, supersedesId: row.supersedes_id, requestId: row.request_id, respondedOn: row.responded_on, completeness: row.completeness,
        })),
        at,
      });
      const authorityRequests = authorityRequestsFor('manufacturer');
      const supplierInformation = computeSupplierInformation({
        componentSupplierIds: (linesByPackaging.get(item.id) || []).map((line) => line.supplierId),
        evidence: supplierInformationEvidence,
        at,
      });
      const operatorLinks = (operatorLinksByPackaging.get(item.id) || []).map((row) => ({
        operatorId: row.operator_id, role: row.role, designationBasis: row.designation_basis ?? null,
        // The link records no micro-enterprise status; the statements register (migration 057) does, and Article 21 reads that.
        isMicroEnterprise: null, countryCode: row.country_code ?? null, detailsLocation: (row.role === 'importer' ? row.importer_details_location : row.manufacturer_details_location) ?? null,
        legalName: row.legal_name, registeredTradeName: row.registered_trade_name, trademark: row.trademark,
        addressLine: row.address_line, city: row.city,
      }));
      const representative = computeAuthorisedRepresentative({
        operators: operatorLinks,
        mandates: mandates.map((row) => ({
          representedOperatorId: row.represented_operator_id, excludesReservedTasks: row.excludes_reserved_tasks,
          representativeOperatorId: row.representative_operator_id, writtenMandateReference: row.written_mandate_reference,
          validFrom: row.valid_from, validTo: row.valid_to, scope: row.scope,
        })),
        at,
      });
      const verifications = computeOperatorVerifications({
        operators: operatorLinks,
        verifications: (verificationsByPackaging.get(item.id) || []).map((row) => ({
          operatorId: row.operator_id, operatorRole: row.operator_role, verificationKind: row.verification_kind, verifiedOn: row.verified_on, outcome: row.outcome,
        })),
        placedOnMarketOn: documentationRow?.placed_on_market_on ?? null,
      });
      const changeReassessment = computeChangeReassessment({
        changes: (changesByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, supersedesId: row.supersedes_id, changedAt: row.changed_at, reassessmentRequired: row.reassessment_required,
          reassessmentAssessmentId: row.reassessment_assessment_id,
        })),
        assessments: reassessmentRuns.map((row) => ({ id: row.id, evaluatedAt: row.evaluated_at })),
      });
      const chain = (chainByPackaging.get(item.id) || []).map((row) => ({
        fromOperatorId: row.from_operator_id, toOperatorId: row.to_operator_id, transferredOn: row.transferred_on, fromCountryCode: row.from_country_code ?? null,
        reusability: row.reusability ?? null, retainUntil: row.retain_until ?? null,
      }));
      const deemed = computeDeemedManufacturer({
        operators: operatorLinks,
        chain,
        facts: (factsByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, triggerKind: row.trigger_kind, occurredOn: row.occurred_on,
          modificationCouldAffectCompliance: row.modification_could_affect_compliance ?? null,
        })),
        microStatements,
        at,
      });
      const custody = computeChainOfCustody({ transfers: chain, operators: operatorLinks, reusable: item.reusable ?? null, at });
      const substancesAssessment = computeSubstancesAssessment({
        assessments: (substanceAssessmentsByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, seq: Number(row.seq), supersedesId: row.supersedes_id, assessedOn: row.assessed_on, outcome: row.outcome,
          measuresDescription: row.measures_description,
          // A file of another packaging is no evidence here: it is read as no file named (UNKNOWN), not as a failed file.
          evidenceId: row.evidence_id && substanceEvidenceBound.get(item.id)?.has(row.evidence_id) ? row.evidence_id : null,
        })),
        items: (substanceItemsByPackaging.get(item.id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, assessmentId: row.assessment_id })),
        evidence: substanceEvidence,
        at,
      });
      const substancesAssessmentContent = computeSubstancesAssessmentContent({
        assessments: (substanceAssessmentsByPackaging.get(item.id) || []).map((row) => ({ id: row.id, seq: Number(row.seq), supersedesId: row.supersedes_id, assessedOn: row.assessed_on, outcome: row.outcome, measuresDescription: row.measures_description })),
        items: (substanceItemsByPackaging.get(item.id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, assessmentId: row.assessment_id })),
        at,
      });
      const reuseConditions = computeReuseConditions({
        conditions: (reuseConditionsByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, supersedesId: row.supersedes_id, conditionKind: row.condition_kind, conditionMet: row.condition_met, statedOn: row.stated_on,
        })),
        at,
      });
      // Article 7(1): the denominator of "less than 5 % of the total weight" is the packaging unit's mass, taken from the
      // bill of materials where it is complete and from the declared mass otherwise.
      const bomLines = linesByPackaging.get(item.id) || [];
      const recycledCategory = computeRecycledContentCategory({
        lines: bomLines,
        totalMassG: balance.computedMassG ?? balance.declaredMassG ?? null,
        singleUseBeverageBottle: item.single_use_beverage_bottle ?? null,
        contactSensitivity: item.contact_sensitivity ?? null,
      });
      const atDayForFormats = at.toISOString().slice(0, 10);
      const prohibitedFormats = computeProhibitedFormats({
        classifications: (formatClassificationsByPackaging.get(item.id) || [])
          .filter((row) => dayOf(row.stated_on) <= atDayForFormats)
          .map((row) => ({
            id: row.id, supersedesId: row.supersedes_id, formatClass: row.format_class,
            groupedForConveniencePurchase: row.grouped_for_convenience_purchase, groupedNecessaryForHandling: row.grouped_necessary_for_handling,
            unprocessedFreshFruitVegetables: row.unprocessed_fresh_fruit_vegetables, prepackedContentMassG: row.prepacked_content_mass_g,
            filledAndConsumedOnPremises: row.filled_and_consumed_on_premises, horecaEstablishmentHasDrinkingWater: row.horeca_establishment_has_drinking_water,
            individualPortionCondiment: row.individual_portion_condiment, providedWithTakeawayReadyFood: row.provided_with_takeaway_ready_food,
            medicalIndividualisedCareSetting: row.medical_individualised_care_setting,
            accommodationIndividualBookingOnly: row.accommodation_individual_booking_only, wallThicknessMicrons: row.wall_thickness_microns,
            requiredForHygiene: row.required_for_hygiene, looseFoodWastagePrevention: row.loose_food_wastage_prevention,
          })),
        derogations: (formatDerogationsByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, supersedesId: row.supersedes_id, countryCode: row.country_code, kind: row.derogation_kind, effect: row.derogation_effect,
          annexVRow: row.annex_v_row, inForceFrom: row.in_force_from, inForceTo: row.in_force_to, microEnterpriseOperatorId: row.micro_enterprise_operator_id,
          technicallyInfeasibleToAvoid: row.technically_infeasible_to_avoid,
          technicallyInfeasibleToAccessReuseInfrastructure: row.technically_infeasible_to_access_reuse_infrastructure,
        })),
        // Where it is placed on the market on the assessment day: the packaging's country and every registered market not
        // withdrawn by then. A market withdrawn later still counts, because on the day it was open.
        markets: [...new Set([
          ...(item.country ? [String(item.country).trim().toUpperCase()] : []),
          ...(marketsByPackaging.get(item.id) || [])
            .filter((row) => row.withdrawn_on === null || dayOf(row.withdrawn_on) >= atDayForFormats).map((row) => row.country_code),
        ])].sort(),
        reusable: item.reusable ?? null,
        plasticPresent: computePlasticPresence({ lines: bomLines }),
        microStatements,
        at,
      });
      const annexExclusions = computeDocumentationWithExclusions({
        base: technicalDocumentation,
        exclusions: (annexExclusionsByPackaging.get(item.id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, element: row.element, justification: row.justification, statedOn: row.stated_on })),
        at,
      });
      const innovative = computeInnovativeNotification({
        notifications: (innovativeByPackaging.get(item.id) || []).map((row) => ({
          id: row.id, supersedesId: row.supersedes_id, placedOnMarketOn: row.placed_on_market_on, notifiedOn: row.notified_on,
          timelineIncluded: row.timeline_included, statedOn: row.stated_on,
        })),
        at,
      });
      const orderedMeasureRows = (measuresByPackaging.get(item.id) || []).map((row) => ({
        id: row.id, supersedesId: row.supersedes_id, authorityOrderBasis: row.authority_order_basis ?? null,
        authorityDeadlineOn: row.authority_deadline_on, measureTakenOn: row.measure_taken_on,
      }));
      const ordered58 = computeOrderedMeasures({ measures: orderedMeasureRows, basis: 'article_58_non_compliance', at });
      const ordered60 = computeOrderedMeasures({ measures: orderedMeasureRows, basis: 'article_60_risk_although_compliant', at });
      const roleMeasures = { importer: correctiveFor('importer'), distributor: correctiveFor('distributor') };
      const distributorRequests = computeDistributorResponses({
        requests: (requestsByPackaging.get(item.id) || []).filter((row) => roleOf(row) === 'distributor').map((row) => ({ id: row.id, supersedesId: row.supersedes_id })),
        responses: (requestResponsesByPackaging.get(item.id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, requestId: row.request_id, completeness: row.completeness })),
      });
      const roleRequests = { importer: authorityRequestsFor('importer'), distributor: authorityRequestsFor('distributor'), representative: authorityRequestsFor('authorised_representative') };
      Object.assign(input, {
        ...computeStatementInputs({
          facts: (statementsByPackaging.get(item.id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, statementKind: row.statement_kind, statementValue: row.statement_value, statedOn: row.stated_on })),
          at,
        }),
        ...declaredRecordInputs.get(item.id),
        ...exemptionInputs(exemptionFactsByPackaging.get(item.id) || [], at),
        'derived.technicalDocumentationCompleteWithExclusions': annexExclusions.complete,
        'derived.technicalDocumentationExcludedElementCount': annexExclusions.excluded.length,
        'derived.innovativeNotificationCount': innovative.count,
        'derived.innovativeNotifiedBeforePlacing': innovative.notifiedBeforePlacing,
        'derived.innovativeTimelineIncluded': innovative.timelineIncluded,
        'derived.innovativeWithinFiveYearPeriod': innovative.withinPeriod,
        'derived.declarationDatedAfterLatestRequiredChange': computeDeclarationAfterChange({
          changes: (changesByPackaging.get(item.id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, changedAt: row.changed_at, reassessmentRequired: row.reassessment_required })),
          issuedOn: declarationRows.flatMap((row) => signaturesByDeclaration.get(row.id) || []).map((row) => row.date_of_issue),
        }),
        'derived.article58OrderedMeasureCount': ordered58.count,
        'derived.article58OrderedMeasuresInTime': ordered58.inTime,
        'derived.article60OrderedMeasureCount': ordered60.count,
        'derived.article60OrderedMeasuresInTime': ordered60.inTime,
        'derived.recycledContentDutyApplies': recycledCategory.category === null || recycledCategory.category === undefined ? null
          : ['contact_sensitive_pet', 'contact_sensitive_other_plastic', 'single_use_plastic_beverage_bottle', 'other_plastic'].includes(recycledCategory.category),
        'derived.importerCorrectiveMeasureCount': roleMeasures.importer.count,
        'derived.importerCorrectiveMeasureAuthoritiesInformed': roleMeasures.importer.informed,
        'derived.importerCorrectiveMeasureTaken': roleMeasures.importer.taken,
        // Articles 18(6) and 19(5): days since the oldest open non-conformity was identified. Shown to the reader, read by no check, no threshold.
        'derived.importerCorrectiveMeasureDaysSinceIdentified': roleMeasures.importer.daysSinceIdentified,
        'derived.distributorCorrectiveMeasureCount': roleMeasures.distributor.count,
        'derived.distributorCorrectiveMeasureAuthoritiesInformed': roleMeasures.distributor.informed,
        'derived.distributorCorrectiveMeasureTaken': roleMeasures.distributor.taken,
        'derived.distributorCorrectiveMeasureDaysSinceIdentified': roleMeasures.distributor.daysSinceIdentified,
        'derived.importerAuthorityRequestCount': roleRequests.importer.count,
        'derived.importerAuthorityRequestsAnsweredInTime': roleRequests.importer.inTime,
        'derived.importerAuthorityResponsesComplete': roleRequests.importer.complete,
        'derived.importerAuthorityRequestsAnsweredByNextWorkingDay': roleRequests.importer.inTimeByNextWorkingDay,
        'derived.importerAuthorityResponsesCompleteByNextWorkingDay': roleRequests.importer.completeByNextWorkingDay,
        'derived.representativeAuthorityRequestCount': roleRequests.representative.count,
        'derived.representativeAuthorityRequestsAnsweredInTime': roleRequests.representative.inTime,
        'derived.representativeAuthorityResponsesComplete': roleRequests.representative.complete,
        'derived.representativeAuthorityRequestsAnsweredByNextWorkingDay': roleRequests.representative.inTimeByNextWorkingDay,
        'derived.representativeAuthorityResponsesCompleteByNextWorkingDay': roleRequests.representative.completeByNextWorkingDay,
        // Article 19(6) sets no period for a distributor: only the completeness of the answer is read, never the 10 days.
        'derived.distributorAuthorityRequestCount': distributorRequests.count,
        // Article 19(6) sets no period: no answer, late or partial, is a failure; the input is true or null (computeDistributorResponses).
        'derived.distributorAuthorityResponsesComplete': distributorRequests.complete,
      });
      // A recorded trigger decides whether a duty applies at all (Article 4(4) showing, Article 5(5)(c) request, Article 19(3) doubt): no statement
      // means no trigger (the rule is NOT_APPLICABLE), not an unknown one, so these three read true only when stated true.
      for (const trigger of ['derived.shownAtTradeFairStated', 'derived.fluorineProofRequestedStated', 'derived.distributorDoubtsConformityStated', 'derived.importerDoubtsConformityStated', 'derived.depositSystemPackagingStated', 'derived.depositSystemArt501Stated', 'derived.manufacturerActsContraryStated']) input[trigger] = input[trigger] === true;
      Object.assign(input, {
        'derived.documentationRetentionObserved': retention.observed,
        'derived.technicalDocumentationComplete': technicalDocumentation.complete,
        'derived.euDeclarationSigned': technicalDocumentation.signed,
        'derived.correctiveMeasureRecordedForFinding': null,
        'derived.correctiveMeasureAuthoritiesInformed': corrective.informed,
        'derived.correctiveMeasureCount': corrective.count,
        // The count of findings, not of measures. A rule about corrective measures only arises where something is
        // failing, so this is what its applicability condition reads: 0 means the duty did not arise (a real
        // answer), null means there is no assessment history to judge it by (not an answer). Without it a
        // packaging with nothing failing reports UNKNOWN, which reads as a gap where there is none.
        'derived.failingFindingCount': null,
        'derived.authorityRequestCount': authorityRequests.count,
        'derived.authorityRequestsAnsweredInTime': authorityRequests.inTime,
        'derived.authorityResponsesComplete': authorityRequests.complete,
        'derived.authorityRequestsAnsweredByNextWorkingDay': authorityRequests.inTimeByNextWorkingDay,
        'derived.authorityResponsesCompleteByNextWorkingDay': authorityRequests.completeByNextWorkingDay,
        'derived.reassessmentRequiredChangeCount': changeReassessment.count,
        'derived.reassessmentLinkedAfterChange': changeReassessment.linked,
        'derived.supplierInformationProvided': supplierInformation,
        'derived.authorisedRepresentativeDesignated': representative.designated,
        'derived.authorisedRepresentativeMandateCurrent': representative.mandateCurrent,
        'derived.authorisedRepresentativeMandateScopeLawful': representative.scopeLawful,
        'derived.importerDesignated': verifications.importerDesignated,
        'derived.importerVerificationsRecorded': verifications.importerVerificationsRecorded,
        'derived.importerDetailsComplete': verifications.importerDetailsComplete,
        'derived.distributorDesignated': verifications.distributorDesignated,
        'derived.distributorVerificationsRecorded': verifications.distributorVerificationsRecorded,
        'derived.deemedManufacturerTrigger': deemed.trigger,
        'derived.deemedManufacturerObligationsAssigned': deemed.assigned,
        'derived.deemedManufacturerFactCount': deemed.factCount,
        'derived.chainOfCustodyRecorded': custody.recorded,
        'derived.chainOfCustodyRetentionObserved': custody.retentionObserved,
        'derived.chainOfCustodyRetentionOfSupplierInformationObserved': custody.retentionOfSupplierInformationObserved,
        'derived.substancesAssessmentRecorded': substancesAssessment,
        'derived.substancesAssessmentContentComplete': substancesAssessmentContent,
        'derived.reusableConditionsComplete': reuseConditions.allMet,
        'derived.recycledContentCategory': recycledCategory.category,
        'derived.contactSensitivePackaging': computeContactSensitivePackaging({ foodContact: item.food_contact ?? null, contactSensitivity: item.contact_sensitivity ?? null }),
        'derived.prohibitedFormatUnexemptedMarketCount': prohibitedFormats.unexemptedMarketCount,
        // Named, so that the snapshot and the explanation say WHICH States are uncovered, not only how many.
        'derived.prohibitedFormatUnexemptedMarkets': prohibitedFormats.unexemptedMarkets,
      });
      // A doubt (Article 18(2), 19(3)) is recorded but no importer or distributor is linked: the duty is not known to be absent, the operator is
      // missing. Reading "designated" as false would make the rule NOT_APPLICABLE and the recorded doubt would vanish; read it as unknown instead
      // (UNKNOWN with a gap that names the missing operator).
      for (const [doubt, designated] of [["derived.importerDoubtsConformityStated", "derived.importerDesignated"], ["derived.distributorDoubtsConformityStated", "derived.distributorDesignated"]]) {
        if (input[doubt] === true && input[designated] === false) input[designated] = null;
      }
      Object.assign(input, eprInputsByPackaging.get(item.id) ?? emptyEprInputs, reuseSystemInputsByPackaging.get(item.id), minimisationInputsByPackaging.get(item.id), documentationInputsByPackaging.get(item.id), obligationRecordInputsByPackaging.get(item.id), reuseTargetInputsByPackaging.get(item.id));
      Object.assign(input, eprRegistrationByPackaging.get(item.id)?.inputs ?? {}, preparedActs.compostabilityInputs(item.id), preparedActs.recycledContentInputs(item.id, recycledCategory.category));
      Object.assign(input, {
        'substances.foodContact': foodContact,
        'derived.heavyMetalsSumMgPerKg': metals.sumMgPerKg,
        'derived.heavyMetalsLimitEnforceable': computeHeavyMetalsLimitEnforceable({
          crystalGlass: item.crystal_glass ?? null,
          conditionsMet: item.crystal_glass_conditions_met ?? null,
          manufacturedOn: item.crystal_glass_manufactured_on ?? null,
          at,
        }),
        'derived.heavyMetalsSumExceedsLimit': metals.exceedsLimit ?? null,
        'derived.heavyMetalsLimitSatisfied': computeHeavyMetalsLimitSatisfied({
          sumMgPerKg: metals.sumMgPerKg, exceedsLimit: metals.exceedsLimit ?? null,
          crystalEnforceable: computeHeavyMetalsLimitEnforceable({
            crystalGlass: item.crystal_glass ?? null, conditionsMet: item.crystal_glass_conditions_met ?? null,
            manufacturedOn: item.crystal_glass_manufactured_on ?? null, at,
          }),
          derogation: computeHeavyMetalsDerogation({
            facts: (derogationFactsByPackaging.get(item.id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, factKind: row.fact_kind, factValue: row.fact_value, statedOn: row.stated_on })),
            sumMgPerKg: metals.sumMgPerKg, at,
          }),
        }),
        'derived.pfasSingleMaxPpb': pfas.singleMaxPpb,
        'derived.pfasTargetedSumPpb': pfas.targetedSumPpb,
        'derived.pfasTotalPpm': pfas.totalPpm,
        'derived.totalFluorinePpm': pfas.totalFluorinePpm ?? null,
        'claims.environmental.reviewed': claimFigures.reviewed,
        'derived.environmentalClaimCount': claimFigures.claimCount,
        'derived.environmentalClaimsNotBeyondMinimumCount': claimFigures.notBeyondMinimumCount,
        'derived.environmentalClaimsMissingScopeCount': claimFigures.missingScopeCount,
        'derived.environmentalClaimsStandingCount': claimFigures.standingClaimCount,
        'derived.environmentalClaimsDeclaredNotBeyondMinimumCount': claimFigures.declaredNotBeyondMinimumCount,
        'derived.identificationElementDeclared': identification.declared,
        'derived.manufacturerDetailsComplete': manufacturer.complete,
      });
      // Article 14(a): the property each standing claim is about, compared with the minimum from what was just assembled.
      const claimMinimums = computeClaimMinimumComparison({
        claims: claimsByPackaging.get(item.id) || [],
        at,
        record: {
          heavyMetals: { sumMgPerKg: metals.sumMgPerKg, limitSatisfied: input['derived.heavyMetalsLimitSatisfied'] },
          pfas: { foodContact, singleMaxPpb: pfas.singleMaxPpb, targetedSumPpb: pfas.targetedSumPpb, totalPpm: pfas.totalPpm },
          recycledContent: {
            category: recycledCategory.category,
            reached71: input['derived.recycledContentActDateReached71'], average71: input['derived.recycledContentPlantYearAverageLowest'],
            reached72: input['derived.recycledContentActDateReached72'], average72: input['derived.recycledContentPlantYearAverageLowest72'],
          },
          compostability: { formatApplies: input['derived.art91FormatApplies'], homeRequiredMarketCount: input['derived.homeCompostingRequiredMarketCount'] },
        },
      });
      Object.assign(input, {
        'derived.environmentalClaimsComparableCount': claimMinimums.comparableCount,
        'derived.environmentalClaimsRecordNotBeyondMinimumCount': claimMinimums.notBeyondCount,
      });
      // One result is handed on (to `onResult` or to the response) the same way whether it was written or only computed. A run
      // that writes collects the results of the packaging and writes them together once every rule has been evaluated.
      const pending = [];
      const emit = async (entry, priorId, target = null) => {
        const { assessmentId, rule, evidence, result } = entry;
        const about = target ? { subjectKind: target.kind, subject: target.subject } : {};
        const seen = target?.input ?? input;
        if (onOutcome) {
          await onOutcome({ packagingId: item.id, ...about, ruleId: rule.id, ruleVersion: rule.version, outcome: result.outcome });
          return;
        }
        if (onResult) {
          await onResult({ packagingId: item.id, ...about, ruleId: rule.id, ruleVersion: rule.version, outcome: result.outcome,
            recomputed: { input: JSON.parse(JSON.stringify(seen)), evidence: JSON.parse(JSON.stringify(evidence)), missingInputs: result.missingInputs, missingEvidence: result.missingEvidence } });
          return;
        }
        responses.push({ ...(persist ? {} : { recomputed: { input: JSON.parse(JSON.stringify(seen)), evidence: JSON.parse(JSON.stringify(evidence)), missingInputs: result.missingInputs, missingEvidence: result.missingEvidence } }), assessmentId, packagingId:item.id, ...about, outcome:result.outcome, ruleId:rule.id, ruleVersion:rule.version, supersedesId:priorId || null, evidenceIds:result.evidenceIds, trace:result.trace });
      };
      // The evidence of one rule for this packaging, as the engine reads it and as the assessment stores it.
      const evidenceFor = (rule) => [
        ...(evidenceByScopeAndRule.get(evidenceKey('packaging', item.id, rule.id, rule.version)) || []),
        ...(evidenceByScopeAndRule.get(evidenceKey('supplier', item.supplier_id, rule.id, rule.version)) || []),
        // Article 16: the files of the suppliers of the components are evidence for the packaging too. The rule's derived input
        // still demands one from EACH of them; this only keeps the engine's own presence check from asking the packaging's
        // supplier for a file when every component comes from somebody else (review finding U2).
        ...(rule.requiredEvidence.some((type) => COMPONENT_SUPPLIER_EVIDENCE_TYPES.includes(type))
          ? [...new Set((linesByPackaging.get(item.id) || []).map((line) => line.supplierId).filter((id) => id && id !== item.supplier_id))]
            .flatMap((supplierId) => (evidenceByScopeAndRule.get(evidenceKey('supplier', supplierId, rule.id, rule.version)) || []).filter((row) => COMPONENT_SUPPLIER_EVIDENCE_TYPES.includes(row.evidence_type)))
          : []),
      ].map((row) => ({
        id: row.id,
        type: row.evidence_type,
        version: row.version,
        sha256: row.sha256,
        status: row.review_status,
        scanStatus: row.scan_status,
        expiresAt: row.expires_at?.toISOString() || null,
        expired: Boolean(row.expires_at && row.expires_at <= at),
      }));
      // The findings of Article 15(8): the recorded results and what the rules of Articles 5 to 12 say now, whether or not this run writes them.
      const judgedAt = checkedRunAt.get(item.id) ?? at;
      const packagingResults = [
          ...(resultHistoryByPackaging.get(item.id) || []).map((row) => ({ ruleId: row.rule_id, outcome: row.outcome, evaluatedAt: row.evaluated_at, evaluatedAtUs: row.evaluated_at_us, legalArticle: row.legal_article })),
          ...findingRules.map((rule) => ({
            ruleId: rule.id,
            outcome: evaluateRuleForPackaging({ assessmentId: randomUUID(), rule, input, evidence: evidenceFor(rule), at }).outcome,
            evaluatedAt: judgedAt,
            evaluatedAtUs: String(BigInt(judgedAt.getTime()) * 1000n),
            legalArticle: rule.legalBasis?.article ?? null,
          })),
      ];
      const failingFindings = computeFailingFindings({
        results: packagingResults,
        excludeRuleIds: correctiveMeasureRuleIds,
        // Article 15(8): "the applicable requirements laid down in or pursuant to Articles 5 to 12".
        articles: { from: 5, to: 12 },
      });
      input['derived.failingFindingCount'] = Array.isArray(failingFindings) ? failingFindings.length : null;
      input['derived.correctiveMeasureRecordedForFinding'] = correctiveFor('manufacturer', failingFindings).recorded;
      // The same duty over every subject the packaging belongs to: its markets and the plants that made it. Computed from what the
      // rules say now, so that the result does not depend on which of those results this run, or an earlier one, has written.
      const everyFinding = subjectFindings ? computeFailingFindings({
        results: [...packagingResults, ...subjectFindings.resultsFor({ packagingId: item.id, input, judgedAt, evidence: evidenceFor })],
        excludeRuleIds: correctiveMeasureRuleIds,
        articles: { from: 5, to: 12 },
      }) : null;
      input['derived.failingFindingCountAllSubjects'] = Array.isArray(everyFinding) ? new Set(everyFinding.map((finding) => finding.ruleId)).size : null;
      input['derived.correctiveMeasureRecordedForEveryFinding'] = correctiveFor('manufacturer', everyFinding).recorded;
      // Which rules this packaging is evaluated against. A pair filter may leave rules out (an incremental run); `ruleIds` narrows
      // the set the run is about. Neither changes what the inputs above were assembled from.
      const inScope = packagingRules;
      const chosen = pairFilter ? await pairFilter({ item, input, rules: inScope, evidenceFor }) : null;
      const toEvaluate = chosen ? inScope.filter((rule) => chosen.has(rule.id)) : inScope;
      if (onSkipped) await onSkipped({ packagingId: item.id, skipped: inScope.length - toEvaluate.length });
      for (const rule of toEvaluate) {
      const evidence = evidenceFor(rule);
      const assessmentId = randomUUID();
      const result = evaluateRuleForPackaging({ assessmentId, rule, input, evidence, at });
      const entry = { assessmentId, rule, evidence, result };
      if (persist) { pending.push(entry); continue; }
      await emit(entry, null);
      }
      // A packaging that belongs to no subject of a kind its rule needs: UNKNOWN about the packaging, naming the missing link. One that came to belong
      // to one gets the result that closes the earlier answer.
      const marketCountries = packagingMarketCountries(input);
      // A packaging recorded on markets and withdrawn from every one of them is not a packaging without a market.
      const leftAllMarkets = !marketCountries.length && (marketsByPackaging.get(item.id) || []).length > 0;
      const unassignedFor = (rule) => {
        const kind = kindOfRule(rule);
        if (kind === 'packaging_market') return marketCountries.length || leftAllMarkets ? [] : [{ country: null, missing: 'market' }];
        return (unassignedOfOperator.get(item.id) ?? []).filter((link) => link.kind === kind && linkNeedsRule(link, rule.ruleId ?? rule.id)).map(({ country, missing }) => ({ country, missing }));
      };
      // Why the rules of a kind do not apply to this packaging, when no subject answers for it and no link is missing: the reason is written, never silence.
      const notApplicableReason = (rule) => {
        const kind = kindOfRule(rule);
        return notApplicableReasonFor({
          kind, ruleId: rule.ruleId ?? rule.id, leftAllMarkets, covered: Boolean(coveredByKind.get(kind)?.has(item.id)),
          links: (unassignedOfOperator.get(item.id) ?? []).filter((link) => link.kind === kind),
          named: (notApplicableOfOperator.get(item.id) ?? []).filter((entry) => entry.kind === kind),
        });
      };
      const aboutPackaging = { kind: 'packaging', subject: { packagingId: item.id } };
      for (const rule of [...marketRules, ...operatorRules, ...unsupportedRules]) {
        const missing = unassignedFor(rule);
        const assessmentId = randomUUID();
        let result = null;
        if (missing.length) result = unassignedResult({ assessmentId, rule, input, missing, at });
        else {
          const reason = notApplicableReason(rule);
          if (reason) result = notApplicableResult({ assessmentId, rule, input, reason, at });
          else if (wasUnassigned.has(`${item.id}\u001f${rule.id}`)) result = assignedResult({ assessmentId, rule, input, at });
        }
        if (!result) continue;
        const entry = { assessmentId, rule, evidence: [], result };
        if (persist) { pending.push(entry); continue; }
        await emit(entry, null);
      }
      if (persist) {
        const priorByRule = await writer(client, identity, item, JSON.stringify(input), pending, at);
        for (const entry of pending) await emit(entry, priorByRule.get(entry.rule.id));
      }
      // The rules about a packaging on a market: one result for each market the packaging is made available in, from the inputs of that market.
      if (marketRules.length && marketCountries.length) {
        for (const country of marketCountries) {
          const subject = { packagingId: item.id, country };
          const marketInput = { ...packagingMarketInput(input, subject), ...(marketContext ? marketContext.inputsFor(item.id, country).inputs : {}) };
          const target = { kind: 'packaging_market', subject, input: marketInput };
          const marketPending = [];
          for (const rule of marketRules) {
            const evidence = evidenceFor(rule);
            const assessmentId = randomUUID();
            const entry = { assessmentId, rule, evidence, result: evaluateRuleForPackaging({ assessmentId, rule, input: marketInput, evidence, at, subject }) };
            if (persist) marketPending.push(entry); else await emit(entry, null, target);
          }
          if (persist && marketPending.length) {
            const priorByRule = await writer(client, identity, { id: item.id, subjectKind: 'packaging_market', subject }, JSON.stringify(marketInput), marketPending, at);
            for (const entry of marketPending) await emit(entry, priorByRule.get(entry.rule.id), target);
          }
        }
      }
    }
    // The rules about a producer: each subject is judged once, from the inputs computed for it, whatever the number of its packagings.
    if (universe && operatorRules.length) {
      const wanted = subjectScope === undefined
        ? (Array.isArray(packagingIds) && packagingIds.length
          ? new Map(operatorKindsInRun.map((kind) => [kind, new Set([...(kind === 'plant_year' ? (universe.plant?.subjects.entries() ?? []) : (universe.operator?.[kind]?.entries() ?? []))].filter(([, found]) => found.packagingIds.some((id) => packagingIds.includes(id))).map(([key]) => key))]))
          : null)
        : subjectScope;
      await evaluateOperatorSubjects({
        client, identity, rules: operatorRules, universe, at, persist, writer, scope: wanted,
        evaluate: ({ assessmentId, rule, input: subjectInput, evidence, at: when, subject }) => evaluateRuleForPackaging({ assessmentId, rule, input: subjectInput, evidence, at: when, subject }),
        emit: async ({ kind, subject, entry, priorId, input: subjectInput }) => {
          const { assessmentId, rule, result } = entry;
          const about = { subjectKind: kind, subject };
          if (onOutcome) { await onOutcome({ packagingId: null, ...about, ruleId: rule.id, ruleVersion: rule.version, outcome: result.outcome }); return; }
          const recomputed = { input: JSON.parse(JSON.stringify(subjectInput)), evidence: [], missingInputs: result.missingInputs, missingEvidence: result.missingEvidence };
          if (onResult) { await onResult({ packagingId: null, ...about, ruleId: rule.id, ruleVersion: rule.version, outcome: result.outcome, recomputed }); return; }
          responses.push({ ...(persist ? {} : { recomputed }), assessmentId, packagingId: null, ...about, outcome: result.outcome, ruleId: rule.id, ruleVersion: rule.version, supersedesId: priorId || null, evidenceIds: result.evidenceIds, trace: result.trace });
        },
      });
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
  }
}

export async function assignGap(pool, identity, { gapId, ownerId, at = new Date() }) {
  if (!ownerId) throw serviceError('GAP_OWNER_REQUIRED', 'Gap owner is required.');
  return withReviewSlot(identity, 'gap', () => withTenantTransaction(pool, identity, async (client) => {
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
  }));
}

export async function remediateGap(pool, identity, { gapId, notes, evidenceIds = [], packagingPatch = {}, at = new Date() }) {
  return withReviewSlot(identity, 'gap', () => withTenantTransaction(pool, identity, async (client) => {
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
    // A gap about a producer has no packaging to hold evidence or to patch.
    if (gap.packaging_id === null && (evidenceIds.length || Object.keys(packagingPatch).length)) throw serviceError('REMEDIATION_SUBJECT_UNSUPPORTED', 'A gap about a producer takes notes only: it has no packaging to hold evidence or a correction.', 422);
    if (evidenceIds.length) {
      const evidence = await client.query(`SELECT f.id FROM evidence_files f JOIN evidence_requirements r ON r.tenant_id = f.tenant_id AND r.id = f.requirement_id WHERE f.id=ANY($1::uuid[]) AND f.scan_status='clean' AND f.review_status='accepted' AND r.packaging_id = $2`, [evidenceIds, gap.packaging_id]);
      if (evidence.rowCount !== new Set(evidenceIds).size) throw serviceError('REMEDIATION_EVIDENCE_INVALID', 'Remediation evidence must be clean, accepted and belong to the packaging of the gap.', 422);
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
  }));
}

