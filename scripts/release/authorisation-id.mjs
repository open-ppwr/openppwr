// SPDX-License-Identifier: Apache-2.0
//
// An authorisation recorded in a release manifest must name a decision that exists.
//
// `--authorisation=<ID>` used to accept any string, so a manifest could claim `publicationAuthorised: true`
// on the strength of a typo. The identifier must be a `D-` decision, must head an entry in the owner-decision
// register, and that entry's heading must concern a publication (it contains "publikacj" or "publication"), so a risk
// acceptance or an unrelated decision cannot authorise a release.

export const AUTHORISATION_SHAPE = /^(?:OD|D|AR)-[0-9A-Za-z][0-9A-Za-z-]*$/u;

export function authorisationProblem(identifier, registerText) {
  if (!identifier) return 'no decision identifier was given';
  if (!AUTHORISATION_SHAPE.test(identifier)) return `"${identifier}" does not have the shape of a decision identifier (OD-…, D-… or AR-…)`;
  const escaped = identifier.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  if (!new RegExp(String.raw`^#{2,4}\s+${escaped}(?![0-9A-Za-z-])`, 'mu').test(registerText)) {
    return `"${identifier}" is not an entry in the owner-decision register`;
  }
  if (!/^D-/u.test(identifier)) return `"${identifier}" is not a D- decision; only a D- publication decision can authorise a release`;
  const heading = new RegExp(String.raw`^#{2,4}\s+${escaped}(?![0-9A-Za-z-])(.*)$`, 'mu').exec(registerText);
  if (!/publikacj|publication/iu.test(heading?.[1] ?? '')) return `"${identifier}" is not a publication decision (its register heading does not name a publication)`;
  return null;
}
