# Release notes - 2.3.0

**Published 2026-12-25.** 2.2.0 was not published; its changes are part of this release.

| | |
|---|---|
| Version | `2.3.0` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `134` (130 to 134 are new) |
| API contract | `/v2` `2.1.0`, with routes and import kinds added; nothing removed |
| Dossier schema | `2.1.0` for a review with operator records, `2.0.0` otherwise |
| Previous public release | `2.1.0` |
| Upgrade from | `2.1.0` and `2.0.0`; `1.4.0` is accepted by the check as well |

## Why this release exists

2.3.0 records facts the Regulation names without a delegated or implementing act, and brings the registers into the review dossier and into
CSV. It adds no rule. No result of this product says that anything is compliant. Every rule stays a draft; no lawyer has reviewed the rules
and no person has reviewed the Polish and German texts.

## New

- **Four registers** (migrations 130 to 132), append-only: components that can separate under mechanical stress (Article 6(9)), labels and
  data carriers of a packaging (Article 12), exempted sales areas (Article 29(11)). No rule reads them, no figure is compared with a limit and
  no exemption is decided.
- **CSV import and exchange export** for the registers of migrations 120 to 132, as `register:<key>`.
- **Operator records in the frozen review, the dossier and the working report** (migrations 133 and 134): the entries in force of 16 registers
  appear as statements of the operator, separate from the results. A review frozen before the upgrade holds none.
- **Personal data.** The names, addresses and contacts of the draft producer particulars and the contact point of a pool are not included, only
  the names of the filled fields. Free text is included as recorded.
- The demonstration data has example entries for the four new registers.

## Changed, and an operator may have to act

See `UPGRADE_NOTES_2.3.0.md`.

- **Dossier schema 2.1.0.** A review that holds operator records is written in it. A verifier of 2.1.0 or earlier refuses such an archive with
  `DOSSIER_SCHEMA_UNSUPPORTED`. Whoever checks your dossiers needs the verifier of 2.3.0 or later. Archives of 1.0.0 and 2.0.0 verify as before.
- **The content security policy** of the web tier is `connect-src 'self'`; the earlier entry `https://api.openppwr.eu` is gone. A front end of
  your own that relied on it needs its own policy.
- No browser origin is built in and `/health/ready` is not public. These changes were prepared as 2.2.0, which was not published
  (`RELEASE_NOTES_2.2.0.md`).

## Checked and not checked

- Unit and integration tests of the changed modules and the version gates were run. The full quality gate and the end-to-end suites were not run for this state.
- The new register screens and the dossier with operator records were not looked at in a browser by a person.
- The check before the upgrade from a 2.1.0 schema, the application of migrations 130 to 134 to it and the check after them are covered by a test on a
  test database. An upgrade with backup and rollback was not rehearsed for 2.3.0.
- The verifier of the unpublished 2.2.0 state was run against a dossier of schema 2.1.0 and refused it by name; it accepted a dossier of schema 2.0.0.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
