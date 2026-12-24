import { selectApplicableRules } from '@openppwr/rule-packages';
import { ruleSelectionCandidate } from './assessment-service.mjs';
import { loadSubjectUniverse } from './subject-inputs.mjs';
import { linkNeedsRule } from './subject-inputs-operator.mjs';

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
// A rule has a subject (a packaging, a packaging on a market, a producer, a producer on a market, in a year). The set a rule needs is the set of
// subjects of its kind that exist in the data, and every one of them needs a current non-blocking assessment: one producer with an open gap
// blocks the review, whatever the number of its packagings. A packaging that belongs to no subject of the kind (no market, no producer linked) is
// not skipped: it is expected to hold the UNKNOWN result about the packaging that names the missing link, which blocks until the link is recorded.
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

const pairKey = (ruleId, version) => `${ruleId}\u0000${version}`;
const subjectPairKey = (kind, key, ruleId, version) => `${kind}\u0000${key}\u0000${pairKey(ruleId, version)}`;
const aboutSubject = (kind, subject) => (kind === 'packaging' ? {} : { subjectKind: kind, subject });

const day = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : value ?? null);

// Why a rule version is not in force today. `withdrawn` wins over `superseded`: an operator withdrew it.
function historicalReason(row, inForceVersions, today) {
  if (!row) return 'unknown_rule';
  if (row.lifecycle_status === 'withdrawn') return 'withdrawn';
  if (inForceVersions.has(row.rule_id)) return 'superseded';
  if (day(row.effective_from) > today) return 'not_yet_in_force';
  return 'expired';
}

// Whether a rule version is in force on `today`, and if not why. `inForce` is [{ ruleId, version }], `rows` the rule versions.
export function standingResolver(inForce, rows, today) {
  const inForceVersions = new Map(inForce.map((rule) => [rule.ruleId, rule.version]));
  const ruleByPair = new Map(rows.map((row) => [pairKey(row.rule_id, row.version), row]));
  return (ruleId, version) => {
    if (inForceVersions.get(ruleId) === version) return { standing: 'in_force', reason: null, supersededBy: null };
    const reason = historicalReason(ruleByPair.get(pairKey(ruleId, version)), inForceVersions, today);
    return { standing: 'historical', reason, supersededBy: reason === 'superseded' ? inForceVersions.get(ruleId) : null };
  };
}

export async function reviewReadiness(client, { at = new Date() } = {}) {
  const today = at.toISOString().slice(0, 10);
  // Sequential on purpose: one client runs one statement at a time.
  const packagingRows = await client.query('SELECT id FROM packaging ORDER BY id');
  const ruleRows = await client.query('SELECT * FROM rule_versions');
  const assessmentRows = await client.query(`SELECT subject_kind,subject_key,rule_id,rule_version FROM assessments WHERE status='completed' ORDER BY subject_kind,subject_key,rule_id,id`);
  // What blocks (a FAIL or UNKNOWN, an open gap, a result older than the data or with a rejected proposal against it) is decided by one function of the
  // database, which also refuses the insert of a review snapshot (migration 119).
  const blockers = (await client.query(
    `SELECT kind,id,packaging_id,subject_kind,subject,rule_id,rule_version,detail FROM openppwr_review_blockers(openppwr_current_tenant(), $1::timestamptz)
      ORDER BY kind, CASE WHEN kind = 'gap' THEN id END, subject_kind, subject_key, rule_id, id`, [at.toISOString()])).rows;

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
  const kindOfPair = new Map(required.map((rule) => [pairKey(rule.ruleId, rule.version), ruleByPair.get(pairKey(rule.ruleId, rule.version))?.subject_kind ?? 'packaging']));

  // What exists to be judged, for the kinds the required rules are about (other than a packaging, whose set is the packaging records).
  const otherKinds = [...new Set(kindOfPair.values())].filter((kind) => kind !== 'packaging');
  const tenantId = (await client.query("SELECT current_setting('openppwr.tenant_id', true) AS tenant_id")).rows[0]?.tenant_id ?? null;
  const universe = otherKinds.length ? await loadSubjectUniverse(client, tenantId, otherKinds, { at }) : null;
  // The subjects each required rule expects a current result for: { kind, key, subject, packagingId }.
  const expectedOf = new Map();
  for (const rule of required) {
    const kind = kindOfPair.get(pairKey(rule.ruleId, rule.version));
    if (kind === 'packaging') {
      expectedOf.set(pairKey(rule.ruleId, rule.version), packagingRows.rows.map((row) => ({ kind: 'packaging', key: row.id, subject: { packagingId: row.id }, packagingId: row.id })));
      continue;
    }
    const set = universe.sets[kind];
    const own = set.subjects.map((item) => ({ kind, key: item.key, subject: item.subject, packagingId: item.subject.packagingId ?? null }));
    // A packaging the rule is not about on the market it has no producer on (`notFor`) is not waited for: the assessment writes no result for it.
    const unassigned = [...new Set(set.unassigned.filter((item) => linkNeedsRule(item, rule.ruleId)).map((item) => item.packagingId))].sort()
      .map((packagingId) => ({ kind: 'packaging', key: packagingId, subject: { packagingId }, packagingId }));
    expectedOf.set(pairKey(rule.ruleId, rule.version), [...own, ...unassigned]);
  }

  const currentByKey = new Map();
  for (const row of assessmentRows.rows) currentByKey.set(subjectPairKey(row.subject_kind, row.subject_key, row.rule_id, row.rule_version), row);

  const missing = [];
  let expectedAssessments = 0;
  for (const rule of required) {
    const expected = expectedOf.get(pairKey(rule.ruleId, rule.version));
    expectedAssessments += expected.length;
    for (const item of expected) {
      if (!currentByKey.has(subjectPairKey(item.kind, item.key, rule.ruleId, rule.version))) {
        missing.push({ packagingId: item.packagingId, ...aboutSubject(item.kind, item.subject), ruleId: rule.ruleId, ruleVersion: rule.version });
      }
    }
  }
  const of = (kind) => blockers.filter((row) => row.kind === kind);
  const blockingOutcomes = of('outcome')
    .map((row) => ({ packagingId: row.packaging_id, ...aboutSubject(row.subject_kind, row.subject), ruleId: row.rule_id, ruleVersion: row.rule_version, outcome: row.detail }));
  const openGaps = of('gap')
    .map((row) => ({ id: row.id, packagingId: row.packaging_id, ...aboutSubject(row.subject_kind, row.subject), ruleId: row.rule_id, ruleVersion: row.rule_version, status: row.detail }));

  // Subjects with a result that is out of date, once each; the rule pair is not shown (the remedy is one run).
  const staleSubjects = new Map();
  for (const row of of('stale')) {
    if (row.packaging_id !== null) staleSubjects.set(row.packaging_id, { packagingId: row.packaging_id });
    else staleSubjects.set(`${row.subject_kind}\u0000${JSON.stringify(row.subject)}`, { packagingId: null, subjectKind: row.subject_kind, subject: row.subject });
  }
  const stale = [...staleSubjects.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1)).map(([, value]) => value);

  const standingOf = standingResolver(inForce, ruleRows.rows, today);

  // A run that ended with pairs it could not bring up to date (the data changed under it) leaves older results in force: the review is not ready until the pairs it left are assessed.
  // A later run clears it when it is a full run of the whole tenant, or when its scope names every packaging the incomplete run listed (and none of another kind).
  const incomplete = (await client.query(`SELECT id, finished_at, verification_counts FROM assessment_runs WHERE status = 'incomplete' ORDER BY finished_at DESC, id DESC LIMIT 1`)).rows[0];
  let incompleteRun = null;
  if (incomplete) {
    const stale = incomplete.verification_counts?.staleSubjects ?? [];
    const later = (await client.query(`SELECT scope FROM assessment_runs WHERE status = 'succeeded' AND finished_at > $1 ORDER BY finished_at`, [incomplete.finished_at])).rows;
    const listedAll = stale.length > 0 && stale.length >= Number(incomplete.verification_counts?.stalePairs ?? 0) && stale.every((entry) => entry.kind === 'packaging' && entry.packagingId);
    const clears = later.some((run) => {
      const scope = run.scope ?? {};
      if (Object.keys(scope).length === 0) return true;
      if (!listedAll || (scope.subjects ?? []).length || !Array.isArray(scope.packagingIds) || scope.ruleIds?.length) return false;
      return stale.every((entry) => scope.packagingIds.includes(entry.packagingId));
    });
    if (!clears) incompleteRun = { runId: incomplete.id, stalePairs: Number(incomplete.verification_counts?.stalePairs ?? 0), subjects: stale.slice(0, READINESS_LIST_LIMIT) };
  }

  // A rule about a producer or a plant needs a run that has computed its subjects as they are now (the database requires it of a frozen review). When nothing else
  // says so already, the pairs of the rule are named as missing.
  if (!missing.length && !stale.length) {
    for (const row of of('run')) missing.push({ packagingId: null, ruleId: row.rule_id, ruleVersion: row.rule_version });
  }

  return {
    at: today,
    incompleteRun,
    packagingCount: packagingRows.rowCount,
    inForce,
    noRulesInForce,
    required,
    expectedAssessments,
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
    incompleteRun: readiness.incompleteRun ?? null,
  };
}

// Which error the freeze raises, or null when the tenant is ready. Open gaps first, as before: the gap is the
// thing a person can act on, and the other conditions usually follow from it.
export function readinessError(readiness) {
  if (readiness.openGaps.length) return 'READY_FOR_REVIEW_BLOCKED';
  if (readiness.incompleteRun) return 'READY_FOR_REVIEW_INCOMPLETE';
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
    if (!['closed', 'superseded'].includes(item.status)) entry.openGapCount += 1;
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
