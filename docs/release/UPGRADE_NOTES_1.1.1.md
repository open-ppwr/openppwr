# Upgrade notes — 1.1.1

For an operator moving an existing self-hosted deployment from 1.0.0 or 1.1.0 to 1.1.1. Read `RELEASE_NOTES_1.1.1.md` first.

## The short version

- **The schema moves to `044`.** From 1.0.0 that is migrations `040`-`044`; from 1.1.0 it is `044` only.
- `044` adds one table (`rule_bootstrap_retirements`) and may set one column value (`rule_versions.lifecycle_status = 'withdrawn'`) on
  the bootstrap rule, **only if that rule is unchanged since bootstrap**. It deletes nothing and changes no other table.
- **Behaviour change.** `POST /v1/assessments/run` answered `409 RULE_VERSION_NOT_FOUND` when no rule was in force. It now answers `200`
  with `status: "NO_RULES_IN_FORCE"`, `legalAssessment: false`, `notice.code: "assessment.no_rules_in_force"`, empty `results` and zero
  outcome counts. A client that used the `409` as its "load a rule first" signal must check `status` instead. Normal runs answer `201`
  as before and add `status: "EVALUATED"` and `legalAssessment: false`.

## What happens to your rules

| Rule state before the upgrade | After |
| --- | --- |
| `OPENPPWR-DEMO-RC@1.0.0`, draft, exactly as bootstrap wrote it | withdrawn; previous state in `rule_bootstrap_retirements`; audit event `rule.retired_by_migration` |
| the same rule with any field edited | not touched |
| the same rule approved by a person | not touched |
| the same rule already withdrawn | not touched |
| rules from a rule package | not touched |

**Consequence:** if your deployment relied on the bootstrap rule, assessments answer `NO_RULES_IN_FORCE` after the upgrade until you load a
rule package. That is intended: the withdrawn rule had no basis in the Regulation. Historical assessments, gaps and dossiers are kept as they were.
A demonstration environment needs its demonstration package loaded explicitly: after the upgrade, the public demonstration (`openppwr.eu`) loads
`docs/examples/demonstration-rule-package.json` as the tenant administrator (`POST /v1/rule-packages`, or the rule-package import in the web application).
The rules are demonstration rules, not approved and not authoritative; the guided ACME walkthrough and the end-to-end scripts then work, with the figures of the
demonstration package (not the 20/1/1/10 of the retired rule).

## Work already decided under the withdrawn rule (measured)

Measured on a deployment upgraded from a state where assessments, gaps and a remediated tenant existed under the bootstrap rule
(`apps/api/test/upgrade-from-1-0-0.integration.test.mjs`):

- A new assessment run, and a gap reassessment, answer `200 NO_RULES_IN_FORCE` and write nothing. Assessments, results, gaps and audit
  events recorded earlier are unchanged.
- **Open gaps stay open.** Closing a gap needs a reassessment, and a reassessment needs a rule. A frozen review is refused with
  `409 READY_FOR_REVIEW_BLOCKED` for as long as any gap is open. Load a rule package and run an assessment to continue.
- **A tenant whose gaps were all closed before the upgrade can still freeze a review and generate a dossier.** Readiness looks at gaps and
  outcomes, not at whether a rule is in force today. The dossier lists the rule it was decided under with `lifecycleStatus: withdrawn`, so the
  dossier states the status of the rule, but it carries no separate warning. Treat such a dossier as the record of a past assessment under
  a rule without basis in the Regulation, not as current evidence; assess again under a loaded rule package before relying on one.

## Before you start

- Take the backup first (`openppwr-installer backup`). Rollback is restore-based, as for every release.
- Check which rules you have: `GET /v1/rules` (item `inForce`, `lifecycleStatus`).

## Undo

The preferred way back is the backup restore. To restore only the withdrawn rule while staying on 1.1.1, run
`docs/release/rollback/044_restore_bootstrap_rule.sql` as the schema owner: it sets the rule back to its previous status where it is still
withdrawn, writes `rule.restored_by_rollback` audit events and is safe to run twice. The migration table entry stays.

## Verify

- `GET /v1/version` reports `1.1.1` and migration level `044`.
- Audit chain verification passes (`/v1/audit/verify`).
- `GET /v1/rules` shows the rules you expect, and the workbench shows the notice on the assessment screen.
