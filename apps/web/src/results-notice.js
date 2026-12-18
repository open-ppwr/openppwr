// SPDX-License-Identifier: Apache-2.0
//
// What the permanent notice on the assessment and dossier screens says about the rules in force.
//
// Pure, so it can be asserted without a browser. `items` is the `items` array of `GET /v1/rules`.
//
// "Authoritative" means one thing here: the rule version has lifecycle status `approved`. Everything else
// in force — `draft`, which is what every rule shipped in this repository is — is shown as demonstration.
// The product cannot know whether an approval was deserved; it can only refuse to call a draft authoritative.

export function summarizeRules(items) {
  if (!Array.isArray(items)) return null;
  const inForce = items.filter((rule) => rule.inForce === true);
  const authoritative = inForce.filter((rule) => rule.lifecycleStatus === 'approved').length;
  return { inForce: inForce.length, authoritative, demonstration: inForce.length - authoritative };
}
