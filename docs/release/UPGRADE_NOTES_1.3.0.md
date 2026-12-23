# Upgrade notes — 1.3.0

For an operator moving an existing self-hosted deployment from 1.2.0 to 1.3.0. Read `RELEASE_NOTES_1.3.0.md` first.

## The short version

- **The schema moves from `063` to `089`.** The migrations delete no data.
- **Run the assessment once after the upgrade.** A review can be frozen only on results calculated from the present data.
- **Some results will change.** That is the purpose of this release. Compare before you act on a result of the K1 package from 1.2.0.

## Evidence recorded with 1.2.0

Records stay as they are. If a record cites a file that is not scanned clean, not accepted, expired, replaced or belongs to another packaging,
the file no longer counts as evidence in an assessment, and the result becomes `UNKNOWN`. Record a correction that cites the right file.

## Rules

The K1 package is version `2026.12.13`. Rule versions shipped with 1.2.0 are unchanged; corrected rules have new versions. Evidence is bound to
the rule version it was accepted against, so a corrected rule asks for its evidence again. The earlier evidence stays.

## Supplier accounts (optional)

The routes answer 404 until `OPENPPWR_SUPPLIER_ACCESS_DATABASE_URL` is set. It uses a database role of its own, `openppwr_supplier_access`,
which holds three functions and no table. See `docs/deployment/SELF_HOSTED_INSTALL.md`.

## Demonstration data

The ACME sample carries new fields. A demonstration installed with 1.2.0 needs a reset, or an update of the packaging through the master data
screen, before the four demonstration rules lead to a dossier.

## Before you start and undo

Take the backup first (`openppwr-installer backup`). Undo is a restore of that backup with the `1.2.0` image. There are no down-migrations.

## Verify

- `GET /v1/version` reports `1.3.0` and migration level `089`.
- Audit chain verification passes (`/v1/audit/verify`).
- After an assessment, freeze a review: the answer is a dossier or a list of what is missing.
