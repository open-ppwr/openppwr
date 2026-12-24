// Which (packaging, rule) pairs a background assessment run evaluates.
//
// A full run evaluates every pair. An incremental run evaluates a pair only when its stored result may differ from what a full run
// would produce now. Skipping a pair whose result has changed is the one error this module must not make, so the rules of the
// selection err towards "evaluate":
//
//   1. the pair has no current assessment;
//   2. the rule version in force differs from the version assessed;
//   3. the packaging, one of its child packagings, or the tenant as a whole changed after the assessment was recorded
//      (`assessment_input_changes`, with a safety margin for a transaction that committed after the chunk read its data);
//   4. the rule is date dependent: it reads an input computed from the evaluation date, or from the history of earlier results;
//   5. the rule came into force or went out of force between the recording and the evaluation date;
//   6. the rule asks for evidence and a file expired between the recording and the evaluation date.
//
// A second gate stands behind these six and can only add pairs: a pair the six leave out is still evaluated unless its stored
// assessment was made on exactly the input and the evidence the packaging has now (the whole input, as the review freeze
// compares it). The reason is the freeze: it recomputes every current assessment and compares the stored input of each, so a pair
// that was skipped while an input it never reads had moved would make the freeze refuse the whole review. The gate also makes the
// claim "the same results as a full run" hold by construction for anything the six conditions did not foresee.
//
// Date dependence is decided by a closed list of inputs that are plain data (`DATE_INDEPENDENT_INPUTS`); every other input, including
// every input added in the future, counts as date dependent until a person proves otherwise and adds it to the list. The unit test
// pins the list against the source that assembles the inputs, so an input that starts to read the date cannot stay on the list.

// Inputs that are a function of stored data alone: no evaluation date, no clock, no history of earlier results.
export const DATE_INDEPENDENT_INPUTS = Object.freeze([
  'packagingId', 'packagingType', 'country', 'markets', 'recycledContentPct', 'packagingLevel', 'reusable', 'massGrams', 'volumeCm3',
  'bom.totalMassGrams', 'composition.childVolumeCm3', 'composition.childCount',
  'derived.massBalanceVarianceGrams', 'derived.massBalanceVarianceRatio', 'derived.occupiedVolumeCm3', 'derived.emptySpaceRatio',
  'derived.containmentRatio', 'recycledContentBasis', 'contactSensitivity',
  'bom.plasticMassGrams', 'bom.recycledPlasticMassGrams', 'derived.recycledSharePlasticFromBom',
  'derived.recycledShareDeclaredMinusComputed', 'derived.recycledShareDeviation',
  'derived.declarationDatedAfterLatestRequiredChange', 'derived.recycledContentDutyApplies', 'derived.recycledContentCategory',
  'derived.contactSensitivePackaging', 'derived.distributorAuthorityRequestCount', 'derived.distributorAuthorityResponsesComplete',
  'derived.documentationRetentionObserved', 'derived.technicalDocumentationComplete', 'derived.euDeclarationSigned',
  'derived.reassessmentRequiredChangeCount', 'derived.reassessmentLinkedAfterChange',
  'substances.foodContact', 'claims.environmental.reviewed',
  'derived.environmentalClaimCount', 'derived.environmentalClaimsNotBeyondMinimumCount', 'derived.environmentalClaimsMissingScopeCount',
  'derived.environmentalClaimsStandingCount', 'derived.environmentalClaimsDeclaredNotBeyondMinimumCount',
  'derived.identificationElementDeclared',
]);
const INDEPENDENT = new Set(DATE_INDEPENDENT_INPUTS);

export const CHUNK_SIZE = 25;
// A change whose trigger stamped a time slightly before the recording of an assessment may still have been committed after the
// chunk read its data. Two minutes of margin turns that race into one extra evaluation instead of a missed one.
export const CHANGE_MARGIN_SECONDS = 120;

export function ruleInputNames(rule) {
  const names = new Set();
  for (const name of rule.requiredInputs || []) names.add(name);
  for (const condition of rule.applicability?.inputConditions || []) if (condition?.input) names.add(condition.input);
  for (const check of rule.checks || []) if (check?.input) names.add(check.input);
  return [...names].sort();
}

// True when the stored result of the rule may change with the passing of time or with the results of other rules.
export function ruleDependsOnDate(rule, independent = INDEPENDENT) {
  return ruleInputNames(rule).some((name) => !independent.has(name));
}

export function describeRules(rules, independent = INDEPENDENT) {
  return rules.map((rule) => ({
    rule_id: rule.id,
    version: rule.version,
    date_dependent: ruleDependsOnDate(rule, independent),
    has_evidence: (rule.requiredEvidence || []).length > 0,
    effective_from: rule.effectiveFrom,
    effective_to: rule.effectiveTo ?? null,
  }));
}

export function chunkKeys(keys, size = CHUNK_SIZE) {
  const sorted = [...keys].sort();
  const chunks = [];
  for (let index = 0; index < sorted.length; index += size) chunks.push(sorted.slice(index, index + size));
  return chunks;
}

// The pairs of the given packagings that an incremental run evaluates. Returns a Set of `${packagingId}\u0000${ruleId}`.
// `$1` packaging ids, `$2` described rules, `$3` the evaluation instant, `$4` the margin in seconds.
export const INCREMENTAL_PAIRS_SQL = `
SELECT p.id AS packaging_id, r.rule_id
  FROM packaging p
  CROSS JOIN jsonb_to_recordset($2::jsonb) AS r(rule_id text, version text, date_dependent boolean, has_evidence boolean, effective_from date, effective_to date)
  LEFT JOIN LATERAL (
    SELECT GREATEST(a.recorded_at, a.confirmed_at) AS recorded_at, a.rule_version FROM assessments a
     WHERE a.tenant_id = p.tenant_id AND a.subject_kind = 'packaging' AND a.packaging_id = p.id AND a.rule_id = r.rule_id AND a.status = 'completed'
     ORDER BY a.recorded_at DESC, a.id DESC LIMIT 1
  ) cur ON true
 WHERE p.id = ANY($1::text[])
   AND (
        cur.recorded_at IS NULL
     OR cur.rule_version <> r.version
     OR r.date_dependent
     OR EXISTS (
          SELECT 1 FROM assessment_input_changes c
           WHERE c.tenant_id = p.tenant_id
             AND (c.packaging_id = '' OR c.packaging_id = p.id
                  OR c.packaging_id IN (SELECT k.child_packaging_id FROM packaging_composition k WHERE k.tenant_id = p.tenant_id AND k.parent_packaging_id = p.id))
             AND c.changed_at > cur.recorded_at - make_interval(secs => $4::int))
     OR r.effective_from > (cur.recorded_at AT TIME ZONE 'UTC')::date
     OR (r.effective_to IS NOT NULL AND r.effective_to >= (cur.recorded_at AT TIME ZONE 'UTC')::date AND r.effective_to < ($3::timestamptz AT TIME ZONE 'UTC')::date)
     OR (r.has_evidence AND EXISTS (
          SELECT 1 FROM evidence_files f
           WHERE f.tenant_id = p.tenant_id AND f.expires_at > cur.recorded_at AND f.expires_at <= $3::timestamptz))
   )`;

// The subjects of the other kinds (a packaging on a market, a producer, a producer on a market, in a year) that an incremental run evaluates.
// A subject gathers the data of several packagings and its inputs are read from tables that no packaging key names, so a change recorded anywhere
// after its latest assessment puts it back on the list; only a subject nothing has changed for is left alone.
// `$1` [{kind, key}], `$2` described rules with their kind, `$3` the evaluation instant, `$4` the margin in seconds.
export const INCREMENTAL_SUBJECTS_SQL = `
SELECT DISTINCT t.kind, t.key
  FROM jsonb_to_recordset($1::jsonb) AS t(kind text, key text)
  JOIN jsonb_to_recordset($2::jsonb) AS r(rule_id text, version text, subject_kind text, date_dependent boolean, effective_from date, effective_to date) ON r.subject_kind = t.kind
  LEFT JOIN LATERAL (
    SELECT GREATEST(a.recorded_at, a.confirmed_at) AS recorded_at, a.rule_version FROM assessments a
     WHERE a.subject_kind = t.kind AND a.subject_key = t.key AND a.rule_id = r.rule_id AND a.status = 'completed'
     ORDER BY a.recorded_at DESC, a.id DESC LIMIT 1
  ) cur ON true
 WHERE cur.recorded_at IS NULL
    OR EXISTS (SELECT 1 FROM assessments x WHERE x.status = 'rejected' AND x.subject_kind = t.kind AND x.subject_key = t.key AND x.rule_id = r.rule_id AND x.recorded_at > cur.recorded_at)
    OR cur.rule_version <> r.version
    OR r.date_dependent
    OR EXISTS (SELECT 1 FROM assessment_input_changes c WHERE c.changed_at > cur.recorded_at - make_interval(secs => $4::int))
    OR r.effective_from > (cur.recorded_at AT TIME ZONE 'UTC')::date
    OR (r.effective_to IS NOT NULL AND r.effective_to >= (cur.recorded_at AT TIME ZONE 'UTC')::date AND r.effective_to < ($3::timestamptz AT TIME ZONE 'UTC')::date)`;

/** Returns a Map from a subject kind to the Set of keys to evaluate. `subjects` is [{ kind, key }]; `rules` carry `subjectKind`. */
export async function selectIncrementalSubjects(client, { subjects, rules, at, marginSeconds = CHANGE_MARGIN_SECONDS, sql = INCREMENTAL_SUBJECTS_SQL, independent = INDEPENDENT }) {
  const chosen = new Map();
  if (!subjects.length || !rules.length) return chosen;
  const described = describeRules(rules, independent).map((row, index) => ({ ...row, subject_kind: rules[index].subjectKind ?? 'packaging' }));
  const result = await client.query(sql, [JSON.stringify(subjects), JSON.stringify(described), at.toISOString(), marginSeconds]);
  for (const row of result.rows) {
    if (!chosen.has(row.kind)) chosen.set(row.kind, new Set());
    chosen.get(row.kind).add(row.key);
  }
  return chosen;
}

export const pairKey = (packagingId, ruleId) => `${packagingId}\u0000${ruleId}`;

// `sql` and `independent` are the seams the tests use to weaken the selection and prove that the comparison with a full run notices it;
// nothing in the product passes them.
export async function selectIncrementalPairs(client, { packagingIds, rules, at, marginSeconds = CHANGE_MARGIN_SECONDS, sql = INCREMENTAL_PAIRS_SQL, independent = INDEPENDENT }) {
  if (!packagingIds.length || !rules.length) return new Set();
  const result = await client.query(sql, [packagingIds, JSON.stringify(describeRules(rules, independent)), at.toISOString(), marginSeconds]);
  return new Set(result.rows.map((row) => pairKey(row.packaging_id, row.rule_id)));
}

// Counts of days that grow with the calendar and that no check reads; the review freeze leaves them out of its comparison
// (`CALENDAR_COUNTS` in dossier-service.mjs, pinned against this copy by the unit test), and so does the second gate.
export const CALENDAR_COUNT_INPUTS = Object.freeze([
  'derived.importerCorrectiveMeasureDaysSinceIdentified', 'derived.distributorCorrectiveMeasureDaysSinceIdentified',
]);

// The current assessments of one packaging whose rule version, whole input and evidence are exactly the ones given.
// `$1` packaging, `$2` [{rule_id, rule_version, evidence}], `$3` the calendar inputs left out, `$4` the input now.
export const SNAPSHOT_MATCH_SQL = `
SELECT t.rule_id
  FROM jsonb_to_recordset($2::jsonb) AS t(rule_id text, rule_version text, evidence jsonb)
  JOIN assessments a ON a.subject_kind = 'packaging' AND a.packaging_id = $1 AND a.rule_id = t.rule_id AND a.rule_version = t.rule_version AND a.status = 'completed'
 WHERE (a.input_snapshot - $3::text[]) = ($4::jsonb - $3::text[]) AND a.evidence_snapshot = t.evidence
   -- a pair with a rejected proposal newer than the assessment is computed again (migration 119: only a promoted proposal removes the mark)
   AND NOT EXISTS (SELECT 1 FROM assessments x WHERE x.status = 'rejected' AND x.subject_kind = a.subject_kind AND x.subject_key = a.subject_key AND x.rule_id = a.rule_id AND x.recorded_at > GREATEST(a.recorded_at, a.confirmed_at))`;

// The pair filter of one chunk of an incremental run (see `pairFilter` in assessment-service.mjs). The six conditions are decided in
// one query for the chunk, on the first packaging, inside the transaction that evaluates the chunk, after its lock is taken.
export function createIncrementalPairFilter({ client, packagingIds, at, marginSeconds = CHANGE_MARGIN_SECONDS, sql = INCREMENTAL_PAIRS_SQL, independent = INDEPENDENT, verifySnapshots = true }) {
  let selected = null;
  return async function incrementalPairFilter({ item, input, rules, evidenceFor }) {
    selected ??= await selectIncrementalPairs(client, { packagingIds, rules, at, marginSeconds, sql, independent });
    const evaluate = new Set(rules.filter((rule) => selected.has(pairKey(item.id, rule.id))).map((rule) => rule.id));
    const rest = rules.filter((rule) => !evaluate.has(rule.id));
    if (!verifySnapshots || rest.length === 0) return evaluate;
    const matched = await client.query(SNAPSHOT_MATCH_SQL, [
      item.id,
      JSON.stringify(rest.map((rule) => ({ rule_id: rule.id, rule_version: rule.version, evidence: evidenceFor(rule) }))),
      [...CALENDAR_COUNT_INPUTS],
      JSON.stringify(input),
    ]);
    const unchanged = new Set(matched.rows.map((row) => row.rule_id));
    for (const rule of rest) if (!unchanged.has(rule.id)) evaluate.add(rule.id);
    return evaluate;
  };
}

// The scope of a run, as sets. `null` means "no restriction".
export const scopeRuleIds = (scope) => (Array.isArray(scope?.ruleIds) && scope.ruleIds.length ? new Set(scope.ruleIds) : null);
export const scopePackagingIds = (scope) => (Array.isArray(scope?.packagingIds) && scope.packagingIds.length ? [...new Set(scope.packagingIds)].sort() : null);
