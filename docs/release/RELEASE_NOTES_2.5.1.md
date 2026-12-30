# Release notes - 2.5.1

**Published 2026-12-30.**

| | |
|---|---|
| Version | `2.5.1` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `136` (no new migration) |
| API contract | `/v2` `2.1.0`, unchanged |
| Dossier schema | unchanged |
| Previous public release | `2.5.0` |
| Upgrade from | `2.5.0`, `2.4.1`, `2.4.0`, `2.3.0`, `2.1.0` and `2.0.0`; `1.4.0` is accepted by the check as well |

## Fixed

- The tables of rules and rule packages showed `yes` and state codes in English on Polish and German screens.
- A test of the bulk export no longer depends on how fast the machine is. The product is unchanged in this point.

## Checked and not checked

- The integration suite, the static gates and the public CI. The end-to-end suites against a deployment were not run for this state.
- An upgrade with backup and rollback was not rehearsed.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
