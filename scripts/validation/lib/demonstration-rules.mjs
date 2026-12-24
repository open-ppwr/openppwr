// SPDX-License-Identifier: Apache-2.0
//
// The deployed end-to-end scripts need a rule in force before they assess anything.
//
// Since 1.1.1 a new deployment holds no rule, so `POST /v1/assessments/run` answers 200 `NO_RULES_IN_FORCE` and
// there are no evidence requirements to upload against. The scripts therefore load the shipped demonstration
// package first. Loading is idempotent: a deployment that already has rules in force is left alone, and
// the same package loaded twice is a no-op on the server.
//
// What the scripts may assert afterwards depends on the rule set. The published ACME figures (20/1/1/10 and
// 22/0/0/10) belong to the guide rule (`OPENPPWR-DEMO-GUIDE`, format 2, the recycled share worked out from the bill of
// materials; or, on an installation upgraded from 1.4.0, the retired `OPENPPWR-DEMO-RC`); they are asserted only when
// that rule alone is in force. With any other rule set the scripts assert structure only (status,
// `legalAssessment: false`, one explained result per outcome) and say so in their report.
// The guide package is what a deployed script loads on a fresh installation (`readGuidePackage`); the four-rule
// package (`readDemonstrationPackage`) is the structural profile.

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEGACY_RULE_ID = 'OPENPPWR-DEMO-RC';
export const GUIDE_RULE_ID = 'OPENPPWR-DEMO-GUIDE';
const examples = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/examples');

// The four demonstration rules in format 2 (the structural profile).
export async function readDemonstrationPackage() {
  return JSON.parse(await readFile(resolve(examples, 'demonstration-rule-package-2.json'), 'utf8'));
}

// The one rule of the guided demonstration in format 2: 20 / 1 / 1 / 10, then 22 / 0 / 0 / 10 on the whole sample.
export async function readGuidePackage() {
  return JSON.parse(await readFile(resolve(examples, 'demonstration-guide-rule-package.json'), 'utf8'));
}

// `list()` resolves to the `items` of `GET /v2/rules`; `load(document)` resolves to the HTTP status of
// `POST /v2/rule-packages`. Both are injected so the caller keeps its own transport and credentials.
export async function ensureRulesInForce({ list, load, document }) {
  const inForce = (items) => items.filter((rule) => rule.inForce);
  let items = await list();
  if (inForce(items).length === 0) {
    const status = await load(document ?? (await readDemonstrationPackage()));
    if (status !== 200 && status !== 201) throw new Error(`loading the demonstration rule package answered ${status}; the end-to-end run needs a rule in force`);
    items = await list();
    if (inForce(items).length === 0) throw new Error('the demonstration rule package was accepted but no rule is in force');
  }
  const ruleIds = [...new Set(inForce(items).map((rule) => rule.ruleId))].sort();
  const guide = ruleIds.length === 1 && ruleIds[0] === GUIDE_RULE_ID;
  const retired = ruleIds.length === 1 && ruleIds[0] === LEGACY_RULE_ID;
  // `legacy` is the name the scripts use for "the published figures apply": true for the guide rule and for the retired rule alone.
  const legacy = guide || retired;
  return { ruleIds, legacy, guide, profile: guide ? 'guide-rule' : (retired ? 'legacy-30-percent-rule' : 'rule-set-structural') };
}
