// SPDX-License-Identifier: Apache-2.0
//
// Article 15(8): "not in conformity with one or more of the applicable requirements laid down in or pursuant to Articles 5 to 12".
// Some of these requirements are judged about another subject than the packaging: the packaging on one market, or a manufacturing
// plant in a calendar year (Article 7). This reads, for one packaging, the rows the failing streaks are computed from: what each such
// rule says now about each subject the packaging belongs to, and the recorded results of those subjects, which only date a finding.

import { loadSubjectUniverse, packagingMarketCountries, packagingMarketInput } from './subject-inputs.mjs';
import { plantSubjectKey } from './subject-inputs-plant.mjs';

const POINT_INPUT = /^subject\.recycledContentAverage7[12]([A-D])$/u;

// The packagings of a plant and year that a shortfall of one rule is about. The minimum is "per packaging type and format", so only
// the groups of the category that are below it, with the packagings whose group is not recorded; where the shortfall is certain
// although no group alone is below it, every packaging of the category.
export function packagingsOfPlantFinding(rule, entry) {
  const point = (rule.requiredInputs || []).map((name) => POINT_INPUT.exec(name)?.[1]).find(Boolean);
  if (!point) return entry.packagingIds;
  const minimum = rule.checks?.[0]?.value;
  const groups = (entry.groups || []).filter((group) => group.categoryPoint === point.toLowerCase());
  const below = groups.filter((group) => (group.averageFloorValue ?? group.averageValue) < minimum);
  const named = below.length ? groups.filter((group) => below.includes(group) || group.annexIICategory === null) : groups;
  return named.flatMap((group) => group.packagingIds);
}

const row = (rule, subjectKey, outcome, judgedAt) => ({
  ruleId: rule.id, subjectKey, outcome, evaluatedAt: judgedAt, evaluatedAtUs: String(BigInt(judgedAt.getTime()) * 1000n), legalArticle: rule.legalBasis?.article ?? null,
});

// A restricted read looks every result up by its assessment (LATERAL with OFFSET 0 keeps the planner from turning it into a scan of
// every result of the tenant, which is what it chooses for the few thousand assessments of a chunk).
const historySql = (restriction, restricted) => `SELECT a.subject_kind, a.subject, a.rule_id, a.evaluated_at, (extract(epoch from a.evaluated_at) * 1000000)::bigint::text AS evaluated_at_us, r.outcome,
       v.legal_basis->>'article' AS legal_article
  FROM assessments a
  ${restricted ? 'CROSS JOIN LATERAL (SELECT x.outcome FROM assessment_results x WHERE x.tenant_id = a.tenant_id AND x.assessment_id = a.id OFFSET 0) r' : 'JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id'}
  JOIN rule_versions v ON v.tenant_id = a.tenant_id AND v.rule_id = a.rule_id AND v.version = a.rule_version
 WHERE a.status IN ('completed', 'superseded') AND a.evaluated_at <= $1::timestamptz${restriction}
 ORDER BY a.evaluated_at, a.id`;

// A run over some packagings (one chunk of a background run) reads only the history it can use: the markets of those packagings
// and the plants and years they have a failing finding about. Without the restriction every chunk read the history of the whole
// tenant again. A run over all packagings reads everything. The two kinds are grouped apart, so each is ordered on its own.
async function readSubjectHistory(client, { at, packagingIds, failingByPackaging }) {
  const until = at.toISOString();
  const plantKeys = packagingIds && [...new Set(packagingIds.flatMap((id) => (failingByPackaging.get(id) ?? []).map((found) => found.key)))];
  const read = async (kind, column, values) => (await client.query(
    historySql(` AND a.subject_kind = '${kind}'${values ? ` AND a.${column} = ANY($2::text[])` : ''}`, Boolean(values)),
    values ? [until, values] : [until],
  )).rows;
  const market = await read('packaging_market', 'packaging_id', packagingIds);
  const plant = plantKeys && !plantKeys.length ? [] : await read('plant_year', 'subject_key', plantKeys);
  return [...market, ...plant];
}

/**
 * @param rules    the rules in force on Articles 5 to 12, of every kind
 * @param evaluate ({ rule, input, evidence, subject }) => outcome
 * @returns { resultsFor({ packagingId, input, judgedAt, evidence }) } where `evidence` gives the evidence of one rule for the packaging
 */
export async function loadSubjectFindings(client, tenantId, { rules, universe = null, marketContext = null, at, persist, packagingIds = null, evaluate }) {
  const marketRules = rules.filter((rule) => rule.subjectKind === 'packaging_market');
  const plantRules = rules.filter((rule) => rule.subjectKind === 'plant_year');
  const plant = plantRules.length ? (universe?.plant ?? (await loadSubjectUniverse(client, tenantId, ['plant_year'], { at })).plant) : null;
  const failingByPackaging = new Map();
  for (const [key, entry] of plant?.subjects ?? []) {
    for (const rule of plantRules) {
      if (evaluate({ rule, input: entry.inputs, evidence: [], subject: entry.subject }) !== 'FAIL') continue;
      for (const packagingId of new Set(packagingsOfPlantFinding(rule, entry))) {
        if (!failingByPackaging.has(packagingId)) failingByPackaging.set(packagingId, []);
        failingByPackaging.get(packagingId).push({ rule, key });
      }
    }
  }
  const history = await readSubjectHistory(client, { at, packagingIds, failingByPackaging });
  const marketHistory = new Map();
  const plantHistory = new Map();
  for (const past of history) {
    const record = { ruleId: past.rule_id, outcome: past.outcome, evaluatedAt: past.evaluated_at, evaluatedAtUs: past.evaluated_at_us, legalArticle: past.legal_article };
    if (past.subject_kind === 'packaging_market') {
      const { packagingId, country } = past.subject;
      if (!marketHistory.has(packagingId)) marketHistory.set(packagingId, []);
      marketHistory.get(packagingId).push({ ...record, subjectKey: `market:${country}` });
    } else {
      const key = plantSubjectKey(past.subject);
      if (!plantHistory.has(key)) plantHistory.set(key, []);
      plantHistory.get(key).push({ ...record, subjectKey: `plant:${key}` });
    }
  }
  return {
    resultsFor({ packagingId, input, judgedAt, evidence }) {
      // A recomputation reads only what lies before the run it checks, as the history of the packaging itself does.
      const before = (records) => (persist ? records : records.filter((record) => record.evaluatedAt < judgedAt));
      const results = [...before(marketHistory.get(packagingId) ?? [])];
      for (const country of packagingMarketCountries(input)) {
        const subject = { packagingId, country };
        const marketInput = { ...packagingMarketInput(input, subject), ...(marketContext ? marketContext.inputsFor(packagingId, country).inputs : {}) };
        for (const rule of marketRules) results.push(row(rule, `market:${country}`, evaluate({ rule, input: marketInput, evidence: evidence(rule), subject }), judgedAt));
      }
      // A plant finding counts while the record still places the packaging in that plant and year.
      for (const { rule, key } of failingByPackaging.get(packagingId) ?? []) {
        results.push(...before((plantHistory.get(key) ?? []).filter((record) => record.ruleId === rule.id)), row(rule, `plant:${key}`, 'FAIL', judgedAt));
      }
      return results;
    },
  };
}
