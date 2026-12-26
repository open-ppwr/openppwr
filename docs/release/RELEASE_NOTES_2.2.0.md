# Release notes - 2.2.0

**Not published.** The changes of 2.2.0 are published as part of 2.3.0 (`RELEASE_NOTES_2.3.0.md`).

| | |
|---|---|
| Version | `2.2.0` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `129`, unchanged |
| API contract | `/v2` `2.1.0`, unchanged |
| Previous public release | `2.1.0` |
| Upgrade from | `2.1.0` and `2.0.0`; `1.4.0` is accepted by the check as well |

## Why this release exists

2.2.0 closes work that 2.1.0 left open: the upgrade of an installation with TLS written by hand, two exposures of a default installation,
empty registers in the demonstration and screens nobody had looked at. It adds no rule and no record. No result of this product says
that anything is compliant. Every rule stays a draft; no lawyer has reviewed the rules and no person has reviewed the Polish and German texts.

## Changed, and an operator may have to act

See `UPGRADE_NOTES_2.2.0.md`.

- **No browser origin is built in.** The API answers same-origin requests, which is what the shipped pages send, and the origins named in `OPENPPWR_CORS_ALLOWED_ORIGINS`. The earlier built-in list of the project's own hostnames is gone.
- **`/health/ready` is not public.** The web port answers it with 404 unless `OPENPPWR_WEB_PUBLIC_READINESS=true`. `/health` and `/health/live` answer as before. The container healthchecks ask each service directly and do not change. Requests that arrive while a readiness probe runs share its answer.

## Installer

- `openppwr-installer tls-adopt` moves TLS settings written by hand into `docker-compose.yml` to the overlay, so that `upgrade` can proceed. It keeps the file only when the configuration renders identically and the new release drops nothing.
- `upgrade` also names sidecars, the published TLS port and loopback listeners it would drop.
- `upgrade-check` accepts an installation of 2.1.0.
- `configure` keeps `OPENPPWR_CORS_ALLOWED_ORIGINS` and `OPENPPWR_WEB_PUBLIC_READINESS`.
- `bootstrap-acme` records the fictional register entries after the catalogue import and before the first assessment.

## Also

- The demonstration data has example entries for the registers of 2.1.0 (`scripts/acme/seed-registers.mjs`). The script reset of the demonstration clears the same tables as the reset of the web interface.
- A background run over some packagings reads only their finding history. In one measurement with 503 packagings and 107 000 history rows, the history reads of a run went from 78 s to 4.3 s and the run from 120 s to 41 s.
- nginx of the internal TLS overlay is `1.31.11`, image `alpine-slim`, pinned by digest. An overlay already on a host is not changed by an upgrade.
- The labels of Article 29(4)(b) name equipment and commodities as well as machinery.
- Long values in the tables of the registers break between words.

## Checked and not checked

- The register screens added in 2.1.0 and the form that records a stated infringement were opened in a browser in English, Polish and German, on a local installation with the demonstration data. This was a check by an AI agent, not a review of the wording by a person.
- The upgrade with TLS written by hand and its rollback were rehearsed on a test installation with demonstration data, not on a production installation.
- The full quality gate and the whole end-to-end suites were not run for this state.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
