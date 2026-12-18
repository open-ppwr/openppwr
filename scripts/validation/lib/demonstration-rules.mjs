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
// 22/0/0/10) and the "remediate to 40 %" journey belong to the retired 30 % rule; they are asserted only
// when that rule set is the one in force. With the demonstration package the scripts assert structure only
// (status, `legalAssessment: false`, one explained result per outcome) and say so in their report.

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEGACY_RULE_ID = 'OPENPPWR-DEMO-RC';
const packagePath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../docs/examples/demonstration-rule-package.json');

export async function readDemonstrationPackage() {
  return JSON.parse(await readFile(packagePath, 'utf8'));
}

// `list()` resolves to the `items` of `GET /v1/rules`; `load(document)` resolves to the HTTP status of
// `POST /v1/rule-packages`. Both are injected so the caller keeps its own transport and credentials.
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
  const legacy = ruleIds.length === 1 && ruleIds[0] === LEGACY_RULE_ID;
  return { ruleIds, legacy, profile: legacy ? 'legacy-30-percent-rule' : 'rule-set-structural' };
}
