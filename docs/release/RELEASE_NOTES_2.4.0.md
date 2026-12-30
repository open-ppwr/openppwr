# Release notes - 2.4.0

**Published 2026-12-30.** Known defect: it cannot be installed over 2.3.0; use 2.4.1.

| | |
|---|---|
| Version | `2.4.0` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `135` (135 is new) |
| API contract | `/v2` `2.1.0`, one optional field added; nothing removed |
| Dossier schema | `2.2.0` for a review with operator records, `2.0.0` otherwise |
| Previous public release | `2.3.0` |
| Upgrade from | `2.3.0`, `2.1.0` and `2.0.0`; `1.4.0` is accepted by the check as well |

## Why this release exists

2.4.0 makes the operator records of a dossier and of the result screens readable. It adds no rule. No result of this product says that
anything is compliant. Every rule stays a draft; no lawyer has reviewed the rules and no person has reviewed the Polish and German texts.

## New

- **Dossier schema 2.2.0.** The PDF names each field of an operator record, and names the operator, supplier, packaging or component an entry
  points at, instead of printing `field=value` with identifiers. Results and gaps name the packaging. The names are taken when the review is
  frozen (migration 135); the records themselves are unchanged. An entry of `dossier.json` and of the working report may carry `references`.
- **Result screens.** The screens that show what the rules read name every field and code in English, Polish and German.

## Changed, and an operator may have to act

See `UPGRADE_NOTES_2.4.0.md`.

- A verifier of 2.3.x or earlier refuses a `2.2.0` archive with `DOSSIER_SCHEMA_UNSUPPORTED`. Whoever checks your dossiers needs the verifier of
  2.4.0 or later. Archives of 1.0.0, 2.0.0 and 2.1.0 verify as before.

## Maintenance

- Dependencies: `vite` 7.3.8 or later; `npm audit` reported no finding on the day of the release.
- The integration test files and the stages of the quality gate run side by side; the 1000-packaging measurement is no longer part of the gate
  (`OPENPPWR_MEASURE_PACKAGINGS=1000` runs it).

## Checked and not checked

- Unit and integration tests of the changed modules and the static gates were run before publication; the public CI runs the full quality gate.
  The end-to-end suites against a deployment were not run for this state.
- An upgrade with backup and rollback was not rehearsed for 2.4.0.
- The words of schema 2.2.0 in Polish and German have not been reviewed by a person.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
