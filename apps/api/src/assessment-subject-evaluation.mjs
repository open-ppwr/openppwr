// SPDX-License-Identifier: Apache-2.0
//
// The evaluation of the rules whose subject is not a packaging: operator, operator_market and operator_market_year.
//
// A packaging is assessed by the loop of `assessment-service.mjs`, which assembles about three hundred inputs for each one. A subject of a producer kind
// has its inputs ready (`subject-inputs-operator.mjs` computed them for every subject at once), so its evaluation is the plain one: the rules of its kind
// against the inputs of the subject, with no file as evidence (a rule about a producer asks for none), written under the subject.
//
// This file does not import the assessment service: the function that evaluates one rule and the writer that stores the results are passed in, so that
// the service can call it and the tests can drive it without a database.

import { randomUUID } from 'node:crypto';
import { COMPUTED_KINDS } from './subject-sets.mjs';
import { operatorSubjectEntry } from './subject-inputs.mjs';

/** The trace code of a result about a packaging that belongs to no subject of the kind its rule is about. */
export const SUBJECT_UNASSIGNED = 'subject_unassigned';

/**
 * A packaging that belongs to no subject of the kind a rule is about is not judged to be in order and is not left out: the result is about the packaging
 * and is UNKNOWN, and it names each link that is missing (`missingInputs`), with the country for the links that are per market.
 * `missing` is a list of { country, missing }.
 */
export function unassignedResult({ assessmentId, rule, input, missing, at }) {
  const names = [...new Set(missing.map((item) => item.missing))].sort();
  return {
    id: assessmentId,
    outcome: 'UNKNOWN',
    ruleId: rule.id,
    ruleVersion: rule.version,
    inputSnapshot: structuredClone(input),
    evidenceIds: [],
    trace: missing
      .map((item) => ({ code: SUBJECT_UNASSIGNED, field: item.missing, subjectKind: rule.subjectKind, ...(item.country ? { country: item.country } : {}), passed: false }))
      .sort((left, right) => (`${left.field}${left.country ?? ''}` < `${right.field}${right.country ?? ''}` ? -1 : 1)),
    missingInputs: names,
    missingEvidence: [],
    evaluatedAt: new Date(at).toISOString(),
  };
}

/**
 * The result about a packaging that a rule of another kind does not apply to, with the reason: NOT_APPLICABLE and no gap. It is written instead of silence, so that
 * a reader can tell "does not apply" from "was not assessed". The reasons: market_outside_union, market_withdrawn, not_a_first_market, no_plastic, exempt,
 * no_full_year_due. A result that closes an earlier "belongs to no subject" UNKNOWN carries the reason too.
 */
export function notApplicableResult({ assessmentId, rule, input, reason, at }) {
  return {
    id: assessmentId,
    outcome: 'NOT_APPLICABLE',
    ruleId: rule.id,
    ruleVersion: rule.version,
    inputSnapshot: structuredClone(input),
    evidenceIds: [],
    trace: [{ code: reason, subjectKind: rule.subjectKind, passed: true }],
    missingInputs: [],
    missingEvidence: [],
    evaluatedAt: new Date(at).toISOString(),
  };
}

/** The result that closes an earlier "unassigned" UNKNOWN once the packaging belongs to a subject: not applicable, with the reason, and no gap. */
export function assignedResult({ assessmentId, rule, input, at }) {
  return {
    id: assessmentId,
    outcome: 'NOT_APPLICABLE',
    ruleId: rule.id,
    ruleVersion: rule.version,
    inputSnapshot: structuredClone(input),
    evidenceIds: [],
    trace: [{ code: 'subject_assigned', subjectKind: rule.subjectKind, passed: true }],
    missingInputs: [],
    missingEvidence: [],
    evaluatedAt: new Date(at).toISOString(),
  };
}

/**
 * Evaluates the rules of the producer kinds for the subjects of `universe` and hands each result on.
 *
 *   rules       the rules in scope of the run (all kinds; the ones of the producer kinds are used)
 *   universe    what `loadSubjectUniverse` returned
 *   scope       null for every subject, or a Map from kind to the Set of subject keys to evaluate
 *   persist     true: results are written with `writer(client, identity, item, inputJson, entries, at)` and handed on with the id they superseded
 *   evaluate    ({ assessmentId, rule, input, evidence, at, subject }) => result (the service's evaluation of one rule)
 *   emit        async ({ kind, subject, entry, priorId, input }) called once per result
 *   pairFilter  optional async ({ kind, subject, key, input, rules }) => Set of rule ids to evaluate, or null for all
 *   onSkipped   optional async ({ kind, subject, skipped })
 * Returns the number of subjects evaluated.
 */
export async function evaluateOperatorSubjects({ client, identity, rules, universe, at, persist, writer, evaluate, emit, scope = null, pairFilter = null, onSkipped = null }) {
  let evaluatedSubjects = 0;
  for (const kind of COMPUTED_KINDS) {
    const kindRules = rules.filter((rule) => rule.subjectKind === kind);
    if (!kindRules.length) continue;
    const wanted = scope ? (scope.get(kind) ?? null) : null;
    if (scope && !wanted) continue;
    for (const item of universe.sets[kind]?.subjects ?? []) {
      if (wanted && !wanted.has(item.key)) continue;
      const loaded = operatorSubjectEntry(universe, kind, item.key);
      if (!loaded) continue;
      const input = loaded.inputs;
      const chosen = pairFilter ? await pairFilter({ kind, subject: item.subject, key: item.key, input, rules: kindRules }) : null;
      const toEvaluate = chosen ? kindRules.filter((rule) => chosen.has(rule.id)) : kindRules;
      if (onSkipped) await onSkipped({ kind, subject: item.subject, skipped: kindRules.length - toEvaluate.length });
      if (!toEvaluate.length) continue;
      const pending = toEvaluate.map((rule) => {
        const assessmentId = randomUUID();
        return { assessmentId, rule, evidence: [], result: evaluate({ assessmentId, rule, input, evidence: [], at, subject: item.subject }) };
      });
      let priorByRule = new Map();
      if (persist) priorByRule = await writer(client, identity, { subjectKind: kind, subject: item.subject }, JSON.stringify(input), pending, at);
      for (const entry of pending) await emit({ kind, subject: item.subject, entry, priorId: priorByRule.get(entry.rule.id) ?? null, input });
      evaluatedSubjects += 1;
    }
  }
  return evaluatedSubjects;
}
