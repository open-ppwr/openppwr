import { selectApplicableRules } from '@openppwr/rule-packages';
import { ruleSelectionCandidate } from './assessment-service.mjs';

// Readiness of a tenant for a frozen review, measured against the rules IN FORCE today.
//
// Until 1.3.0 the freeze compared the number of completed assessments with the number of packaging records.
// That is the right question for exactly one rule and the wrong one for any other number: with five rules in
// force a tenant that had assessed everything holds five results per packaging record, and the freeze refused
// for ever (measured on the demonstration data: 32 packaging records, 160 assessments). A rule that was
// withdrawn or replaced also kept its open gaps blocking the freeze, although nothing can be done about a
// result under a rule that no longer applies.
//
// The question asked here is the one the regulation-facing claim needs:
//   * every packaging record has a CURRENT assessment (status `completed`) for the exact version of every
//     rule that is in force today, chosen by the same `selectApplicableRules` the assessment run uses, so the
//     two cannot disagree about what "in force" means;
//   * none of those assessments is FAIL or UNKNOWN;
//   * no gap is open for a rule in force (a gap counts as open until it is closed, `remediated` included, as
//     before: a correction is not proof until the reassessment closes the gap).
//
// Results and gaps under rules that are no longer in force (withdrawn, replaced by a newer version, expired)
// do not block, and they do not disappear: they are carried into the snapshot labelled as historical, with a
// warning per rule that the dossier prints in the snapshot's language.
//
// When NO rule is in force the required set is the set of rule versions the tenant has current assessments
// for, all treated as blocking. A review that is "complete" against an empty set of rules would be silence
// read as compliance, which the 1.1.1 notice for an empty assessment run exists to prevent; a tenant whose
// every rule was withdrawn therefore keeps the behaviour it had, which is stricter than the new default.

export const READINESS_LIST_LIMIT = 20;

const BLOCKING_OUTCOMES = new Set(['FAIL', 'UNKNOWN']);
const pairKey = (ruleId, version) => `${ruleId}\u0000${version}`;

const day = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value ?? null);

export const HISTORICAL_REASONS = Object.freeze(['withdrawn', 'superseded', 'expired', 'not_yet_in_force', 'unknown_rule']);

// Why a rule version is not in force today. `withdrawn` wins over `superseded`: an operator withdrew it.
function historicalReason(row, inForceVersions, today) {
  if (!row) return 'unknown_rule';
  if (row.lifecycle_status === 'withdrawn') return 'withdrawn';
  if (inForceVersions.has(row.rule_id)) return 'superseded';
  if (day(row.effective_from) > today) return 'not_yet_in_force';
  return 'expired';
}

export async function reviewReadiness(client, { at = new Date() } = {}) {
  const today = at.toISOString().slice(0, 10);
  // Sequential on purpose: one client runs one statement at a time.
  const packagingRows = await client.query('SELECT id FROM packaging ORDER BY id');
  const ruleRows = await client.query('SELECT * FROM rule_versions');
  const assessmentRows = await client.query(`SELECT a.id,a.packaging_id,a.rule_id,a.rule_version,r.outcome
                  FROM assessments a JOIN assessment_results r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id
                  WHERE a.status='completed' ORDER BY a.packaging_id,a.rule_id,a.id`);
  const gapRows = await client.query('SELECT id,packaging_id,rule_id,rule_version,status FROM gaps ORDER BY id');
  // R2-02: a current assessment recorded before a change that reaches its packaging (any table that feeds an assessment, see
  // migration 085), or before a file of one of its suppliers expired, describes data that is no longer the data.
  const staleRows = await client.query(`SELECT a.packaging_id, a.rule_id, a.rule_version FROM assessments a
      WHERE a.status = 'completed' AND (
        EXISTS (SELECT 1 FROM assessment_input_changes c WHERE c.tenant_id = a.tenant_id AND c.packaging_id IN (a.packaging_id, '') AND c.changed_at > a.recorded_at)
        OR EXISTS (SELECT 1 FROM evidence_files f WHERE f.tenant_id = a.tenant_id AND f.expires_at > a.recorded_at AND f.expires_at <= $1
                    AND f.supplier_id IN (SELECT r.supplier_id FROM evidence_requirements r WHERE r.tenant_id = a.tenant_id AND r.packaging_id = a.packaging_id)))
      ORDER BY a.packaging_id, a.rule_id`, [at.toISOString()]);

  const inForce = selectApplicableRules(ruleRows.rows.map(ruleSelectionCandidate), { at })
    .map((candidate) => ({ ruleId: candidate.ruleId, version: candidate.version }));
  const inForceVersions = new Map(inForce.map((rule) => [rule.ruleId, rule.version]));
  const ruleByPair = new Map(ruleRows.rows.map((row) => [pairKey(row.rule_id, row.version), row]));

  // The required set. See the note above for the empty case.
  const noRulesInForce = inForce.length === 0;
  const required = noRulesInForce
    ? [...new Map(assessmentRows.rows.map((row) => [pairKey(row.rule_id, row.rule_version), { ruleId: row.rule_id, version: row.rule_version }])).values()]
        .sort((left, right) => (left.ruleId + left.version < right.ruleId + right.version ? -1 : 1))
    : inForce;
  const requiredKeys = new Set(required.map((rule) => pairKey(rule.ruleId, rule.version)));
  const requiredRuleIds = new Set(required.map((rule) => rule.ruleId));

  const currentByKey = new Map();
  for (const row of assessmentRows.rows) currentByKey.set(`${row.packaging_id}\u0000${pairKey(row.rule_id, row.rule_version)}`, row);

  const missing = [];
  for (const packaging of packagingRows.rows) {
    for (const rule of required) {
      if (!currentByKey.has(`${packaging.id}\u0000${pairKey(rule.ruleId, rule.version)}`)) missing.push({ packagingId: packaging.id, ruleId: rule.ruleId, ruleVersion: rule.version });
    }
  }
  const blockingOutcomes = assessmentRows.rows
    .filter((row) => requiredKeys.has(pairKey(row.rule_id, row.rule_version)) && BLOCKING_OUTCOMES.has(row.outcome))
    .map((row) => ({ packagingId: row.packaging_id, ruleId: row.rule_id, ruleVersion: row.rule_version, outcome: row.outcome }));
  const openGaps = gapRows.rows
    .filter((row) => row.status !== 'closed' && requiredRuleIds.has(row.rule_id))
    .map((row) => ({ id: row.id, packagingId: row.packaging_id, ruleId: row.rule_id, ruleVersion: row.rule_version, status: row.status }));

  // Packaging whose current result for a rule in force is stale, once each; the rule pair is not shown (the remedy is one run).
  const stale = [...new Set(staleRows.rows.filter((row) => requiredKeys.has(pairKey(row.rule_id, row.rule_version))).map((row) => row.packaging_id))]
    .map((packagingId) => ({ packagingId }));

  const standingOf = (ruleId, version) => {
    if (inForceVersions.get(ruleId) === version) return { standing: 'in_force', reason: null, supersededBy: null };
    const reason = historicalReason(ruleByPair.get(pairKey(ruleId, version)), inForceVersions, today);
    return { standing: 'historical', reason, supersededBy: reason === 'superseded' ? inForceVersions.get(ruleId) : null };
  };

  return {
    at: today,
    packagingCount: packagingRows.rowCount,
    inForce,
    noRulesInForce,
    required,
    expectedAssessments: packagingRows.rowCount * required.length,
    missing,
    blockingOutcomes,
    openGaps,
    stale,
    standingOf,
  };
}

// The refusal. Counts are exact; each list is cut at READINESS_LIST_LIMIT and says so, so that a tenant with
// thousands of missing pairs gets a readable answer and still knows how many there are.
export function readinessRefusal(readiness) {
  const cut = (items) => ({ count: items.length, items: items.slice(0, READINESS_LIST_LIMIT), truncated: items.length > READINESS_LIST_LIMIT });
  return {
    packagingCount: readiness.packagingCount,
    rulesInForce: readiness.inForce.map((rule) => ({ ruleId: rule.ruleId, version: rule.version })),
    noRulesInForce: readiness.noRulesInForce,
    expectedAssessments: readiness.expectedAssessments,
    missingAssessments: cut(readiness.missing),
    blockingOutcomes: cut(readiness.blockingOutcomes),
    openGaps: cut(readiness.openGaps),
    staleAssessments: cut(readiness.stale ?? []),
  };
}

// Which error the freeze raises, or null when the tenant is ready. Open gaps first, as before: the gap is the
// thing a person can act on, and the other conditions usually follow from it.
export function readinessError(readiness) {
  if (readiness.openGaps.length) return 'READY_FOR_REVIEW_BLOCKED';
  if (!readiness.packagingCount || readiness.missing.length || readiness.blockingOutcomes.length || !readiness.required.length) return 'READY_FOR_REVIEW_INCOMPLETE';
  if ((readiness.stale ?? []).length) return 'READY_FOR_REVIEW_STALE';
  return null;
}

const WARNING_TEXT = {
  en: {
    withdrawn: (r, v, a, g, o) => `Rule ${r} ${v} is withdrawn and no longer in force. Its ${a} result(s) and ${g} gap(s) (${o} still open) are kept for the record and are not part of the current review.`,
    superseded: (r, v, a, g, o, by) => `Rule ${r} ${v} has been replaced by version ${by}. Its ${a} result(s) and ${g} gap(s) (${o} still open) are kept for the record and are not part of the current review.`,
    expired: (r, v, a, g, o) => `Rule ${r} ${v} is no longer in force (its period of effect has ended). Its ${a} result(s) and ${g} gap(s) (${o} still open) are kept for the record and are not part of the current review.`,
    not_yet_in_force: (r, v, a, g, o) => `Rule ${r} ${v} is not yet in force. Its ${a} result(s) and ${g} gap(s) (${o} still open) are kept for the record and are not part of the current review.`,
    unknown_rule: (r, v, a, g, o) => `Rule ${r} ${v} is not held in this installation. Its ${a} result(s) and ${g} gap(s) (${o} still open) are kept for the record and are not part of the current review.`,
  },
  pl: {
    withdrawn: (r, v, a, g, o) => `Reguła ${r} ${v} jest wycofana i nie obowiązuje. Jej wyniki (${a}) i luki (${g}, w tym otwartych ${o}) są zachowane w zapisie i nie należą do bieżącego przeglądu.`,
    superseded: (r, v, a, g, o, by) => `Regułę ${r} ${v} zastąpiła wersja ${by}. Jej wyniki (${a}) i luki (${g}, w tym otwartych ${o}) są zachowane w zapisie i nie należą do bieżącego przeglądu.`,
    expired: (r, v, a, g, o) => `Reguła ${r} ${v} nie obowiązuje (okres jej obowiązywania zakończył się). Jej wyniki (${a}) i luki (${g}, w tym otwartych ${o}) są zachowane w zapisie i nie należą do bieżącego przeglądu.`,
    not_yet_in_force: (r, v, a, g, o) => `Reguła ${r} ${v} jeszcze nie obowiązuje. Jej wyniki (${a}) i luki (${g}, w tym otwartych ${o}) są zachowane w zapisie i nie należą do bieżącego przeglądu.`,
    unknown_rule: (r, v, a, g, o) => `Reguły ${r} ${v} nie ma w tej instalacji. Jej wyniki (${a}) i luki (${g}, w tym otwartych ${o}) są zachowane w zapisie i nie należą do bieżącego przeglądu.`,
  },
  de: {
    withdrawn: (r, v, a, g, o) => `Die Regel ${r} ${v} ist zurückgezogen und gilt nicht mehr. Ihre ${a} Ergebnis(se) und ${g} Lücke(n) (davon ${o} offen) bleiben zur Dokumentation erhalten und gehören nicht zur aktuellen Prüfung.`,
    superseded: (r, v, a, g, o, by) => `Die Regel ${r} ${v} wurde durch Version ${by} ersetzt. Ihre ${a} Ergebnis(se) und ${g} Lücke(n) (davon ${o} offen) bleiben zur Dokumentation erhalten und gehören nicht zur aktuellen Prüfung.`,
    expired: (r, v, a, g, o) => `Die Regel ${r} ${v} gilt nicht mehr (ihr Geltungszeitraum ist abgelaufen). Ihre ${a} Ergebnis(se) und ${g} Lücke(n) (davon ${o} offen) bleiben zur Dokumentation erhalten und gehören nicht zur aktuellen Prüfung.`,
    not_yet_in_force: (r, v, a, g, o) => `Die Regel ${r} ${v} gilt noch nicht. Ihre ${a} Ergebnis(se) und ${g} Lücke(n) (davon ${o} offen) bleiben zur Dokumentation erhalten und gehören nicht zur aktuellen Prüfung.`,
    unknown_rule: (r, v, a, g, o) => `Die Regel ${r} ${v} ist in dieser Installation nicht vorhanden. Ihre ${a} Ergebnis(se) und ${g} Lücke(n) (davon ${o} offen) bleiben zur Dokumentation erhalten und gehören nicht zur aktuellen Prüfung.`,
  },
};

// The labels and warnings that go into the snapshot. `assessments` and `gaps` are the snapshot's own arrays
// (camelCase `ruleId` and `ruleVersion` on assessments, snake_case on gap rows). The input arrays are not
// mutated; new objects are returned.
export function labelHistoricalRules({ readiness, assessments, gaps, locale }) {
  const texts = WARNING_TEXT[locale] || WARNING_TEXT.en;
  const label = (item, ruleId, version) => {
    const standing = readiness.standingOf(ruleId, version);
    return { ...item, ruleStanding: standing.standing, ruleStandingReason: standing.reason };
  };
  const labelledAssessments = assessments.map((item) => label(item, item.ruleId, item.ruleVersion));
  const labelledGaps = gaps.map((item) => label(item, item.rule_id, item.rule_version));

  const groups = new Map();
  const group = (ruleId, version) => {
    const key = pairKey(ruleId, version);
    if (!groups.has(key)) groups.set(key, { ruleId, ruleVersion: version, assessmentCount: 0, gapCount: 0, openGapCount: 0 });
    return groups.get(key);
  };
  for (const item of labelledAssessments) if (item.ruleStanding === 'historical') group(item.ruleId, item.ruleVersion).assessmentCount += 1;
  for (const item of labelledGaps) {
    if (item.ruleStanding !== 'historical') continue;
    const entry = group(item.rule_id, item.rule_version);
    entry.gapCount += 1;
    if (item.status !== 'closed') entry.openGapCount += 1;
  }
  const warnings = [...groups.values()]
    .sort((left, right) => (pairKey(left.ruleId, left.ruleVersion) < pairKey(right.ruleId, right.ruleVersion) ? -1 : 1))
    .map((entry) => {
      const standing = readiness.standingOf(entry.ruleId, entry.ruleVersion);
      const text = texts[standing.reason] || texts.unknown_rule;
      return {
        code: 'RULE_HISTORICAL',
        ruleId: entry.ruleId,
        ruleVersion: entry.ruleVersion,
        reason: standing.reason,
        supersededByVersion: standing.supersededBy,
        assessmentCount: entry.assessmentCount,
        gapCount: entry.gapCount,
        openGapCount: entry.openGapCount,
        message: text(entry.ruleId, entry.ruleVersion, entry.assessmentCount, entry.gapCount, entry.openGapCount, standing.supersededBy),
      };
    });
  return { assessments: labelledAssessments, gaps: labelledGaps, warnings };
}
