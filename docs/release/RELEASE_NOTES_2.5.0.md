# Release notes - 2.5.0

**Published 2026-12-30.**

| | |
|---|---|
| Version | `2.5.0` |
| Licence | Apache-2.0 |
| Schema | migration `136` (136 is new) |
| API contract | `/v2` `2.1.0`, unchanged |
| Dossier schema | `2.3.0` for a review about an operator, otherwise as in 2.4.x |
| Upgrade from | `2.4.1`, `2.4.0`, `2.3.0`, `2.1.0` and `2.0.0`; `1.4.0` is accepted by the check as well |

## New

- **Dossier schema 2.3.0.** A review with a result, gap or stated infringement about an operator names that operator in the PDF instead of
  printing its identifier. The names are taken when the review is frozen (migration 136).

## Changed

- A verifier of 2.4.x or earlier refuses a `2.3.0` archive with `DOSSIER_SCHEMA_UNSUPPORTED`. Archives made before verify as before.

## Checked and not checked

- Unit and integration tests of the changed modules and the static gates.
- An upgrade with backup and rollback was not rehearsed.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
