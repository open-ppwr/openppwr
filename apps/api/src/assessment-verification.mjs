// The two writers of a background run: the assessor PROPOSES results, the verifier computes them again and PROMOTES the ones that agree.
//
//   persistProposalsForRun   the writer of the assessor. It inserts assessments of the status `proposed` and their results, nothing else: no gap, no requirement,
//                            no audit event, no change to an assessment that exists. A pair that an incremental run finds identical to the assessment in force is left
//                            out (there is nothing to propose); it is the verifier that decides that it is unchanged.
//   verifyingWriter          the writer of the verifier. The verifier runs the same evaluation of the same chunk from the data in the database and hands every
//                            subject here. For each pair it decides, against what the assessor proposed and what is in force:
//                              proposal identical to the computed result       promote it (`proposed -> completed`, the assessment in force becomes `superseded`)
//                              no proposal, computed result identical to the one in force   confirm the one in force (no new row)
//                              anything else (a proposal that differs, a pair nobody proposed whose result is new)   VERIFICATION_MISMATCH: the chunk is rolled back
//                            and the gaps and audit events of what was promoted are written by the same code the synchronous writer uses.
import { randomUUID } from 'node:crypto';
import { recordGapsAndAudit, reopenSupersededGaps, subjectDescriptorOf, updateGapsThroughDatabase } from './assessment-service.mjs';

export const VERIFICATION_MISMATCH = 'VERIFICATION_MISMATCH';
export const CHUNK_STALE = 'CHUNK_STALE';

export function verificationMismatch(details) {
  return Object.assign(new Error('The proposals of the assessor differ from the verifier\'s own computation.'), { code: VERIFICATION_MISMATCH, details });
}

const computedRows = (entries) => entries.map((entry) => ({
  rule_id: entry.rule.id, rule_version: entry.rule.version, evidence: entry.evidence, outcome: entry.result.outcome, explanation: entry.result.trace,
  missing_inputs: entry.result.missingInputs, missing_evidence: entry.result.missingEvidence, evidence_ids: entry.result.evidenceIds ?? entry.result.evidence,
}));

const COMPUTED_COLUMNS = 'e(rule_id text, rule_version text, evidence jsonb, outcome text, explanation jsonb, missing_inputs jsonb, missing_evidence jsonb, evidence_ids jsonb)';

// The pairs of a subject whose computed result is the very one of the assessment in force: same rule version, input, evidence and result.
const IDENTICAL_TO_CURRENT_SQL = `
SELECT e.rule_id, a.id
  FROM jsonb_to_recordset($4::jsonb) AS ${COMPUTED_COLUMNS}
  JOIN assessments a ON a.subject_kind = $1 AND a.subject_key = $2 AND a.rule_id = e.rule_id AND a.rule_version = e.rule_version AND a.status = 'completed'
  JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
 WHERE a.input_snapshot = $3::jsonb AND a.evidence_snapshot = e.evidence
   AND NOT EXISTS (SELECT 1 FROM assessments x WHERE x.status = 'rejected' AND x.subject_kind = a.subject_kind AND x.subject_key = a.subject_key AND x.rule_id = a.rule_id AND x.recorded_at > GREATEST(a.recorded_at, a.confirmed_at))
   AND r.outcome = e.outcome AND r.explanation = e.explanation AND r.missing_inputs = e.missing_inputs AND r.missing_evidence = e.missing_evidence AND r.evidence_ids = e.evidence_ids`;

// `unchangedIds` collects the assessments found identical: the run records them, and only those can be confirmed.
export function persistProposalsForRun(runId, { skipUnchanged = false, onUnchanged = null, unchangedIds = null } = {}) {
  return async (client, identity, item, inputJson, allEntries, at) => {
    if (!allEntries.length) return new Map();
    const descriptor = subjectDescriptorOf(item);
    let entries = allEntries;
    if (skipUnchanged) {
      const same = await client.query(IDENTICAL_TO_CURRENT_SQL, [descriptor.kind, descriptor.key, inputJson, JSON.stringify(computedRows(allEntries))]);
      if (same.rowCount) {
        const unchanged = new Set(same.rows.map((row) => row.rule_id));
        onUnchanged?.(unchanged.size);
        for (const row of same.rows) unchangedIds?.push(row.id);
        entries = allEntries.filter((entry) => !unchanged.has(entry.rule.id));
        if (!entries.length) return new Map();
      }
    }
    await client.query(
      `INSERT INTO assessments (tenant_id,id,packaging_id,rule_id,rule_version,supersedes_id,input_snapshot,evidence_snapshot,evaluated_by,evaluated_at,run_id,subject_kind,subject,status)
       SELECT $1::uuid, (e.value->>'id')::uuid, $2::text, e.value->>'rule_id', e.value->>'rule_version', NULL, $3::jsonb, e.value->'evidence_snapshot', $4::uuid, $5::timestamptz, $7::uuid, $8::text, $9::jsonb, 'proposed'
         FROM jsonb_array_elements($6::jsonb) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord`,
      [identity.tenantId, descriptor.packagingId, inputJson, identity.actorId, at.toISOString(), JSON.stringify(entries.map((entry) => ({
        id: entry.assessmentId, rule_id: entry.rule.id, rule_version: entry.rule.version, evidence_snapshot: entry.evidence,
      }))), runId, descriptor.kind, JSON.stringify(descriptor.subject)],
    );
    await client.query(
      `INSERT INTO assessment_results (tenant_id,id,assessment_id,outcome,explanation,missing_inputs,missing_evidence,evidence_ids)
       SELECT $1::uuid, (e.value->>'id')::uuid, (e.value->>'assessment_id')::uuid, e.value->>'outcome', e.value->'explanation', e.value->'missing_inputs', e.value->'missing_evidence', e.value->'evidence_ids'
         FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord`,
      [identity.tenantId, JSON.stringify(entries.map((entry) => ({
        id: randomUUID(), assessment_id: entry.assessmentId, outcome: entry.result.outcome, explanation: entry.result.trace, missing_inputs: entry.result.missingInputs,
        missing_evidence: entry.result.missingEvidence, evidence_ids: entry.result.evidenceIds,
      })))],
    );
    return new Map();
  };
}

// What is on record for each computed pair of one subject: the proposal of the run (and whether it equals the computed result) and the assessment in force
// (and whether it does).
const COMPARE_SQL = `
SELECT e.rule_id, e.rule_version, p.id AS proposal_id,
       (p.id IS NOT NULL AND p.input_snapshot = $3::jsonb AND p.evidence_snapshot = e.evidence) AS proposal_input_same,
       (p.id IS NOT NULL AND pr.outcome = e.outcome AND pr.explanation = e.explanation
        AND pr.missing_inputs = e.missing_inputs AND pr.missing_evidence = e.missing_evidence AND pr.evidence_ids = e.evidence_ids) AS proposal_result_same,
       (cur.id IS NOT NULL AND cur.rule_version = e.rule_version AND cur.input_snapshot = $3::jsonb AND cur.evidence_snapshot = e.evidence) AS current_input_same,
       (cur.id IS NOT NULL AND cur.rule_version = e.rule_version AND cur.input_snapshot = $3::jsonb AND cur.evidence_snapshot = e.evidence AND cr.outcome = e.outcome
        AND cr.explanation = e.explanation AND cr.missing_inputs = e.missing_inputs AND cr.missing_evidence = e.missing_evidence AND cr.evidence_ids = e.evidence_ids) AS current_same,
       cur.id AS current_id
  FROM jsonb_to_recordset($4::jsonb) AS ${COMPUTED_COLUMNS}
  LEFT JOIN assessments p ON p.run_id = $5::uuid AND p.status = 'proposed' AND p.subject_kind = $1 AND p.subject_key = $2 AND p.rule_id = e.rule_id AND p.rule_version = e.rule_version
  LEFT JOIN assessment_results pr ON pr.tenant_id = p.tenant_id AND pr.assessment_id = p.id
  LEFT JOIN LATERAL (
    SELECT a.tenant_id, a.id, a.rule_version, a.input_snapshot, a.evidence_snapshot FROM assessments a
     WHERE a.subject_kind = $1 AND a.subject_key = $2 AND a.rule_id = e.rule_id AND a.status = 'completed'
     ORDER BY a.evaluated_at DESC, a.id DESC LIMIT 1) cur ON true
  LEFT JOIN assessment_results cr ON cr.tenant_id = cur.tenant_id AND cr.assessment_id = cur.id
 ORDER BY e.rule_id`;

// The comparison is made for each subject, the promotion once for the chunk (`flush`): a statement per subject was the larger part of the cost of a verification.
export function verifyingWriter(runId, { counts }) {
  const promoted = [];
  const comparedProposals = [];
  let identityOfChunk = null;
  const writer = async (client, identity, item, inputJson, entries, at) => {
    if (!entries.length) return new Map();
    identityOfChunk = identity;
    const descriptor = subjectDescriptorOf(item);
    const compared = await client.query(COMPARE_SQL, [descriptor.kind, descriptor.key, inputJson, JSON.stringify(computedRows(entries)), runId]);
    const byRule = new Map(compared.rows.map((row) => [row.rule_id, row]));
    const promote = [];
    const confirm = [];
    const confirmedEntries = [];
    for (const entry of entries) {
      const row = byRule.get(entry.rule.id);
      if (row?.proposal_id) comparedProposals.push(row.proposal_id);
      // The input is the verifier's own. Another input than the proposal's: the data changed (or the assessor says so): nothing is promoted, the chunk is computed again.
      if (row?.proposal_id && !row.proposal_input_same) { writer.stale += 1; writer.staleSubjects.push({ kind: descriptor.kind, packagingId: descriptor.packagingId, subject: descriptor.subject }); continue; }
      if (row?.proposal_id && row.proposal_result_same) { promote.push({ entry, id: row.proposal_id }); continue; }
      if (row?.proposal_id) throw verificationMismatch({ reason: 'PROPOSAL_DIFFERS', subjectKind: descriptor.kind, subject: descriptor.subject, ruleId: entry.rule.id, ruleVersion: entry.rule.version, computed: entry.result.outcome });
      if (row?.current_same) { confirm.push(row.current_id); confirmedEntries.push({ ...entry, assessmentId: row.current_id }); continue; }
      if (!row?.current_input_same) { writer.stale += 1; writer.staleSubjects.push({ kind: descriptor.kind, packagingId: descriptor.packagingId, subject: descriptor.subject }); continue; }
      throw verificationMismatch({ reason: 'PROPOSAL_MISSING', subjectKind: descriptor.kind, subject: descriptor.subject, ruleId: entry.rule.id, ruleVersion: entry.rule.version, computed: entry.result.outcome });
    }
    if (confirm.length) {
      // The database sets the instant (the basis of the run) and refuses what it must not confirm: a pair with a standing rejection stays out of date.
      const confirmed = (await client.query('SELECT confirm_openppwr_assessments($1::uuid, $2::uuid[]) AS n', [runId, confirm])).rows[0].n;
      counts.confirmed = (counts.confirmed ?? 0) + confirmed;
      const reopened = await reopenSupersededGaps(client, identity, descriptor, confirmedEntries, at.toISOString(), updateGapsThroughDatabase);
      if (reopened) counts.reopened = (counts.reopened ?? 0) + reopened;
    }
    if (promote.length) promoted.push({ descriptor, item, at: at.toISOString(), promote });
    return new Map();
  };
  // After the whole chunk was compared without a difference: every proposal of the chunk is promoted in one statement, then the gaps and the events are written.
  writer.stale = 0;
  writer.staleSubjects = [];
  writer.comparedProposals = comparedProposals;
  writer.flush = async (client) => {
    if (!promoted.length) return;
    const decisions = promoted.flatMap(({ promote }) => promote.map(({ id }) => ({ id, decision: 'completed' })));
    await client.query('SELECT promote_openppwr_assessment_proposals($1::uuid, $2::jsonb)', [runId, JSON.stringify(decisions)]);
    counts.promoted = (counts.promoted ?? 0) + decisions.length;
    for (const { descriptor, item, at, promote } of promoted) {
      await recordGapsAndAudit(client, identityOfChunk, descriptor, item, promote.map(({ entry, id }) => ({ ...entry, assessmentId: id })), at, updateGapsThroughDatabase);
    }
  };
  return writer;
}
