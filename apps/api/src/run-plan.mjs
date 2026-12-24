// The plan of an assessment run: which subjects the run covers (as chunks of keys) and how many pairs that is. Computed from the database, the basis instant and the scope of the
// run, so that the assessor (which plans) and the verifier (which computes the plan again on its own and compares it with the chunks that exist) agree on one definition.
import { chunkKeys, scopePackagingIds, scopeRuleIds } from './assessment-run-selection.mjs';
import { COMPUTED_KINDS, chunkKeyOf } from './subject-sets.mjs';
import { loadPackagingsWithMarkets, loadSubjectUniverse, operatorSubjectEntry } from './subject-inputs.mjs';

export async function computeRunPlan(client, { tenantId, run, loadRules, chunkSize }) {
  const restrictedRules = scopeRuleIds(run.scope);
  const inForce = await loadRules(client, new Date(run.basis_at));
  const rules = inForce.filter((rule) => !restrictedRules || restrictedRules.has(rule.id));
  const wanted = scopePackagingIds(run.scope);
  // A run limited to subjects of other kinds (the re-assessment of a gap about a producer) reads no packaging.
  const onlySubjects = !wanted && Array.isArray(run.scope?.subjects) && run.scope.subjects.length > 0;
  const limitedSubjects = new Map();
  for (const { kind, key } of (run.scope?.subjects ?? [])) { if (!limitedSubjects.has(kind)) limitedSubjects.set(kind, new Set()); limitedSubjects.get(kind).add(key); }
  const found = onlySubjects ? { rows: [] } : await client.query(wanted ? 'SELECT id FROM packaging WHERE id = ANY($1::text[]) AND created_at <= $2::timestamptz ORDER BY id' : 'SELECT id FROM packaging WHERE created_at <= $1::timestamptz ORDER BY id', wanted ? [wanted, run.requested_at] : [run.requested_at]);
  // A packaging recorded after the run was requested belongs to the next run: an import while a run is computed does not change what this run covers.
  // The request instant decides this, not the basis instant: the basis says on which day rules and evidence are judged, not which records exist.
  const ids = found.rows.map((row) => row.id);
  const idSet = new Set(ids);
  // The subjects of the kinds other than a packaging follow the packagings in the chunks, each under a key that carries its kind. A producer, a
  // producer on a market and a producer on a market in a year exist whatever packagings a run is limited to, so a run over some packagings
  // takes those that touch them.
  const operatorKinds = [...new Set(rules.map((rule) => rule.subjectKind ?? 'packaging').filter((kind) => COMPUTED_KINDS.includes(kind)))];
  const kindsInUse = [...new Set(rules.map((rule) => rule.subjectKind ?? 'packaging'))];
  const packagingsWithMarkets = kindsInUse.some((kind) => kind === 'packaging_market') ? (await loadPackagingsWithMarkets(client, tenantId)).filter((row) => idSet.has(row.id)) : [];
  const universe = operatorKinds.length ? await loadSubjectUniverse(client, tenantId, operatorKinds, { at: new Date(run.basis_at) }) : null;
  const subjectKeys = [];
  let subjectPairs = 0;
  for (const kind of operatorKinds) {
    const kindRules = rules.filter((rule) => (rule.subjectKind ?? 'packaging') === kind).length;
    const chosen = universe.sets[kind].subjects.filter((item) => (onlySubjects ? limitedSubjects.get(kind)?.has(item.key) === true : (!wanted || operatorSubjectEntry(universe, kind, item.key).packagingIds.some((id) => wanted.includes(id)))));
    for (const item of chosen) subjectKeys.push(chunkKeyOf(kind, item.subject));
    subjectPairs += chosen.length * kindRules;
  }
  const countOf = (kind) => rules.filter((rule) => (rule.subjectKind ?? 'packaging') === kind).length;
  let pairs = ids.length * countOf('packaging');
  pairs += packagingsWithMarkets.reduce((sum, row) => sum + Math.max(1, row.markets.filter((market) => /^[A-Z]{2}$/u.test(market)).length), 0) * countOf('packaging_market');
  pairs += subjectPairs;
  if (universe) {
    const unassigned = new Set();
    if (!onlySubjects) for (const kind of operatorKinds) for (const item of universe.sets[kind].unassigned) if (!wanted || wanted.includes(item.packagingId)) unassigned.add(`${kind}\u001f${item.packagingId}`);
    for (const entry of unassigned) pairs += countOf(entry.slice(0, entry.indexOf('\u001f')));
  }
  pairs += ids.length * countOf('plant_year');
  const chunks = rules.length === 0 ? [] : [...chunkKeys(ids, chunkSize), ...chunkKeys(subjectKeys, chunkSize)];
  return { inForce: inForce.length, rules: rules.length, packagings: ids.length, subjects: subjectKeys.length, pairs, chunks };
}
