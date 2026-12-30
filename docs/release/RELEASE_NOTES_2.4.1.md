# Release notes - 2.4.1

**Published 2026-12-30.**

| | |
|---|---|
| Version | `2.4.1` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `135` (no new migration) |
| API contract | `/v2` `2.1.0`, unchanged |
| Dossier schema | unchanged: `2.2.0` for a review with operator records, `2.0.0` otherwise |
| Previous public release | `2.4.0` |
| Upgrade from | `2.4.0`, `2.3.0`, `2.1.0` and `2.0.0`; `1.4.0` is accepted by the check as well |

## Why this release exists

2.4.0 cannot be installed over 2.3.0: its upgrade check does not know the schema of 2.3.0 and reports blocker `B1`. Nothing is changed when it
does, and no data is affected. 2.4.1 fixes the check. **From 2.3.0, upgrade to 2.4.1, not to 2.4.0.** Everything else is as in 2.4.0; read
`RELEASE_NOTES_2.4.0.md` for what is new since 2.3.0.

## Checked and not checked

- The upgrade check is tested from a schema of 2.3.0 and of 2.4.0 on a test database, and was run read-only against two installations of 2.3.0.
- An upgrade with backup and rollback was not rehearsed for 2.4.1.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
