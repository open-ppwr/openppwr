// SPDX-License-Identifier: Apache-2.0
//
// A frozen review against the rows it was made from (S20b-01).

import { createHash } from 'node:crypto';
import { stableStringify } from '../v1/index.mjs';

// The sections of a review that the application composes from the record of the freeze, and the fields that are not composed (stated by the freeze itself; the
// database checks them when the review is inserted, except the version of the generator).
export const REVIEW_SECTIONS = Object.freeze(['organization', 'subjectKinds', 'subjectNames', 'packaging', 'annexDocuments', 'assessments', 'rulesInForce', 'historicalRuleWarnings', 'rules', 'evidence', 'gaps', 'recordedInfringements', 'operatorRecords']);
const HEADER_FIELDS = new Set(['schemaVersion', 'generatorVersion', 'locale', 'frozenAt', 'generatedAt', 'auditVerification']);
export const elementDigest = (value) => createHash('sha256').update(stableStringify(value ?? null)).digest('hex');
// A list is compared as a multiset (order carries no statement), anything else as one value.
export const sectionDigest = (value) => (Array.isArray(value) ? elementDigest(value.map(elementDigest).sort()) : elementDigest(value));

const MAX_DIFFERENCES = 20;

// The frozen review against the rows it was made from. The tables are append-only for what a review quotes (a result is never changed, a rule version and an
// evidence file keep their digest), so every item of the review must exist unchanged; items recorded after the freeze may exist besides, and are not looked at.
// A review inserted or altered by someone who holds the key of a service, with a digest to match, differs here.
export function compareWithDatabase(snapshot, identities) {
  const differences = [];
  const note = (kind, id, why) => { if (differences.length < MAX_DIFFERENCES) differences.push({ kind, id: String(id), why }); };
  // The assessments, gaps, organisation and packaging data are compared by the database with the record it wrote at the freeze (migration 118): sets and content.
  for (const item of identities.basis ?? []) note(item.kind, item.id, item.why);
  // The whole review: every section equals what the application composes from the record of the freeze, and there is no field besides them.
  if (identities.sections) {
    for (const name of REVIEW_SECTIONS) if (sectionDigest(snapshot[name]) !== identities.sections[name]) note('section', name, 'differs from the record of the freeze');
    for (const name of Object.keys(snapshot)) if (!HEADER_FIELDS.has(name) && !REVIEW_SECTIONS.includes(name)) note('section', name, 'not a part of a review');
  }
  const results = new Map((identities.assessments ?? []).map((row) => [row[0], row]));
  for (const item of identities.assessments ? (snapshot.assessments ?? []) : []) {
    const row = results.get(item.id);
    if (!row) { note('assessment', item.id, 'not recorded'); continue; }
    const [, ruleId, ruleVersion, kind, subject, outcome] = row;
    if (item.ruleId !== ruleId || item.ruleVersion !== ruleVersion || item.outcome !== outcome || stableStringify(item.subject) !== stableStringify({ kind, ...subject })) note('assessment', item.id, 'differs');
  }
  const gaps = new Map((identities.gaps ?? []).map((row) => [row[0], row]));
  for (const item of identities.gaps ? (snapshot.gaps ?? []) : []) {
    const row = gaps.get(item.id);
    if (!row) { note('gap', item.id, 'not recorded'); continue; }
    const [, ruleId, ruleVersion, kind, subject] = row;
    if (item.ruleId !== ruleId || item.ruleVersion !== ruleVersion || stableStringify(item.subject) !== stableStringify({ kind, ...subject })) note('gap', item.id, 'differs');
  }
  const evidence = new Map((identities.evidence ?? []).map((row) => [row[0], row]));
  for (const item of snapshot.evidence ?? []) {
    const row = evidence.get(item.id);
    if (!row) note('evidence', item.id, 'not recorded');
    else if (row[1] !== item.sha256) note('evidence', item.id, 'differs');
  }
  const packaging = new Set(identities.packaging ?? []);
  for (const item of snapshot.packaging ?? []) if (!packaging.has(item.id)) note('packaging', item.id, 'not recorded');
  const rules = new Set((identities.rules ?? []).map((row) => `${row[0]}\u0000${row[1]}`));
  for (const item of snapshot.rules ?? []) if (!rules.has(`${item.rule_id}\u0000${item.version}`)) note('rule', `${item.rule_id} ${item.version}`, 'not recorded');
  return differences;
}

