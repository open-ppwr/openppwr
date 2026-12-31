# Release notes - 2.5.2

**Published 2026-12-31.**

| | |
|---|---|
| Version | `2.5.2` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `136` (no new migration) |
| API contract | `/v2` `2.1.0`, unchanged |
| Dossier schema | unchanged |
| Previous public release | `2.5.1` |
| Upgrade from | `2.5.1`, `2.5.0`, `2.4.1`, `2.4.0`, `2.3.0`, `2.1.0` and `2.0.0`; `1.4.0` is accepted by the check as well |

## Security

- The four TLS sidecars of the internal TLS overlay run as nginx's own user (uid 101) with no added capability. Before, their master process
  ran as root with `CHOWN`, `SETUID` and `SETGID`. An installation that does not use the overlay is not affected.

## Changed, and an operator may have to act

- The overlay on your host is not overwritten by an upgrade. To change an existing installation follow `UPGRADE_NOTES_2.5.2.md`. A new copy of
  the overlay needs private keys that uid 101 can read.

## Checked and not checked

- The shipped nginx configurations were started as uid 101 without capabilities; the same change runs on two installations.
- The integration suite, the static gates and the public CI. An upgrade with backup and rollback was not rehearsed.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
