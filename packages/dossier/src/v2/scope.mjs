// SPDX-License-Identifier: Apache-2.0
//
// The explicit scope of a dossier of schema 2: what the dossier covers, derived from the snapshot and nothing else.
//
// The scope is written in two places, the manifest and the PDF, and recomputed by the verifier from `dossier.json`.
// A dossier that lost a result, a gap or a subject, or that was changed to cover another country or year, no longer
// matches its own scope. That is a consistency check inside the archive, not a proof of origin: whoever rewrites the
// JSON, the manifest and the scope together is only caught by a hash or a signature held outside the archive.

import { createHash } from 'node:crypto';
import { subjectFields, subjectKey } from './subjects.mjs';

const byText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const sortedUnique = (values) => [...new Set(values)].sort(byText);
// One pass: a count per value, keys in code unit order (the filter per value it replaces was quadratic in the number of values).
const tally = (values) => {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return Object.fromEntries([...counts.entries()].sort(([left], [right]) => byText(left, right)));
};
const array = (value) => (Array.isArray(value) ? value : []);
const standingOf = (item) => (item?.ruleStanding === 'historical' ? 'historical' : 'in_force');

export function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function buildScope(dossier) {
  const assessments = array(dossier.assessments);
  const gaps = array(dossier.gaps);
  const withSubject = [...assessments, ...gaps].filter((item) => subjectFields(item?.subject));
  const distinct = new Map();
  for (const item of withSubject) distinct.set(subjectKey(item.subject), item.subject);
  const subjects = [...distinct.entries()].sort(([left], [right]) => byText(left, right)).map(([, subject]) => structuredClone(subject));
  const kinds = sortedUnique(withSubject.map((item) => item.subject.kind));
  const rules = new Map();
  for (const item of assessments) rules.set(`${item.ruleId}\u001f${item.ruleVersion}\u001f${standingOf(item)}`, { ruleId: item.ruleId, version: item.ruleVersion, standing: standingOf(item) });
  const inForce = assessments.filter((item) => standingOf(item) === 'in_force');
  const effectOf = (item) => (item?.effect === 'binding' || item?.effect === 'informational' ? item.effect : 'unspecified');
  // The records of the operator, counted per register; the key exists only when there are records, so that a dossier without any has the scope it had.
  const records = array(dossier.operatorRecords);
  return {
    ...(records.length ? { operatorRecords: tally(records.map((item) => String(item?.register))) } : {}),
    assessmentCount: assessments.length,
    assessmentIdsSha256: sha256Hex(assessments.map((item) => String(item?.id)).join('\n')),
    countries: sortedUnique(subjects.map((subject) => subject.country).filter((value) => typeof value === 'string')),
    effects: { binding: 0, informational: 0, unspecified: 0, ...tally(inForce.map(effectOf)) },
    gapCount: gaps.length,
    gapIds: gaps.map((item) => String(item?.id)),
    gapStatuses: tally(gaps.map((item) => String(item?.status))),
    historicalAssessmentCount: assessments.length - inForce.length,
    outcomes: tally(inForce.map((item) => String(item?.outcome))),
    rules: [...rules.values()].sort((left, right) => byText(`${left.ruleId} ${left.version} ${left.standing}`, `${right.ruleId} ${right.version} ${right.standing}`)),
    subjectCounts: tally(subjects.map((subject) => subject.kind)),
    subjectKinds: kinds,
    subjects,
    years: [...new Set(subjects.map((subject) => subject.year).filter((value) => Number.isInteger(value)))].sort((left, right) => left - right),
  };
}
