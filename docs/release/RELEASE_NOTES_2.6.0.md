# Release notes - 2.6.0

| | |
|---|---|
| Version | `2.6.0` |
| Licence | Apache-2.0 |
| Schema | migration `137` (137 is new) |
| API contract | `/v2` `2.1.0`; the signature of a rule package may name further algorithms; nothing removed |
| Dossier schema | `2.4.0` for every review frozen from this release on |
| Upgrade from | `2.5.2` and every earlier published release from `2.0.0`; `1.4.0` is accepted by the check as well |

## Changed, and an operator may have to act

- **Dossier schema 2.4.0.** The PDF writes subjects, outcomes and gap states as words. A verifier of 2.5.x or earlier refuses a `2.4.0` archive
  with `DOSSIER_SCHEMA_UNSUPPORTED`. Archives made before verify as before, byte for byte.

## New

- Rule packages may be signed with ECDSA P-384 or P-521 or with ML-DSA-65 or ML-DSA-87; Ed25519 packages still verify.
- The dossier signature library takes the same algorithms and no longer signs with an Ed25519 key. It is not connected to any path of the
  product: dossiers are generated unsigned, as before.
- `OPENPPWR_TRUSTED_PROXIES` names the proxies whose `X-Forwarded-For` the API believes. Without it nothing changes.

## Checked and not checked

- The integration suite, the static and unit stages and the public CI. The end-to-end suites against a deployment were not run for this state.
- The words of the PDF in Polish and German have not been reviewed by a person.
- An upgrade with backup and rollback was not rehearsed.

## Known limits

See `docs/release/KNOWN_LIMITATIONS.md`.
