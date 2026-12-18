# Community Demonstration Rule Pack

Status: engineering draft; `REQUIRES HUMAN REGULATORY REVIEW`. It supports readiness workflow demonstrations and does not guarantee or certify legal compliance.

## Status since 1.1.1: no rule is installed by bootstrap

**`OPENPPWR-DEMO-RC` was retired in 1.1.1 and is no longer installed.** A new deployment has no rule in force; an assessment run then answers with the status `NO_RULES_IN_FORCE` and states that it is not a legal assessment. Migration 044 withdraws the rule on existing deployments while it is still exactly what bootstrap wrote (a rule an operator changed or approved is left alone); the previous state is recorded in `rule_bootstrap_retirements` and `docs/release/rollback/044_restore_bootstrap_rule.sql` reverses it.

Why: the rule applied one 30 % threshold to sales, grouped and reusable packaging from 2025-01-01. Article 7(1) of Regulation (EU) 2025/40 applies minimum recycled content to the plastic parts of packaging, with thresholds of 30 / 10 / 30 / 35 % depending on the kind of packaging, from 1 January 2030 or three years after the implementing act of Article 7(8), whichever is later. The rule's recorded publication date, 2025-02-28, was also wrong: the Regulation was published in the Official Journal on 22 January 2025. The rule had no basis in the Regulation and must not be used to judge real packaging.

Regulatory content now arrives only as a rule package that an operator loads on purpose. The package shipped in `docs/examples/demonstration-rule-package.json` is a demonstration of the mechanism: every rule names its article and carries the marker "requires legal review". Maintained regulatory content is a separate offering (`docs/architecture/OPEN_CORE_BOUNDARY.md`).

## `OPENPPWR-DEMO-RC` version `1.0.0` (historical, up to 1.1.0)

- Source reference: Regulation (EU) 2025/40 demonstration subset; non-authoritative.
- Publication date recorded by runtime: 2025-02-28.
- Effective range: from 2025-01-01; no end date in the demonstration version.
- Lifecycle: `draft`.
- Reviewer status: `requires_human_regulatory_review`.
- Required input: `recycledContentPct`.
- Required evidence: `RECYCLED_CONTENT_DECLARATION` from the exact requirement linked to this rule version.
- Applicability: sales, grouped and reusable packaging; demonstration geography is not restricted.
- Evaluation: known value at least 30 produces `PASS`; known lower value produces `FAIL`; missing input/evidence produces `UNKNOWN`; out-of-scope packaging produces `NOT_APPLICABLE`.
- Explanation key: `assessment.recycled_content.minimum`.

## Traceability

Each assessment stores the rule ID/version FK, immutable input snapshot, selected evidence IDs/versions/checksums, decision trace, evaluation identity and time. Rule versions used by assessments are not updated in place. Regression evidence lives in assessment unit tests and the PostgreSQL API integration journey.

