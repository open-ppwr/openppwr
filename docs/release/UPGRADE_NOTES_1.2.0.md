# Upgrade notes — 1.2.0

For an operator moving an existing self-hosted deployment from 1.1.1 to 1.2.0. Read `RELEASE_NOTES_1.2.0.md` first.

## The short version

- **The schema moves from `044` to `063`.** The migrations add tables, nullable columns and constraints. They delete no data.
- **The migration role must be a superuser or have `BYPASSRLS`.** Migrations `056` and `058` copy facts across tenants and stop otherwise,
  as `039` already did. The Compose stack and the installer satisfy this; an installation with its own migration role has to check it.
- **Check your country codes first.** Migration `056` copies the country of each packaging into the new market register and stops, listing up
  to 20 records, when a value is not two capital letters. Nothing is changed when it stops.

      SELECT tenant_id, id, country FROM packaging WHERE country !~ '^[A-Z]{2}$';

## What happens to your data

- Each packaging gets one market row with its present country. The country itself stays as the main market.
- Existing custody entries take their reusability from the packaging where it was stated; otherwise it stays "not stated".
- Every other new field starts as "not stated". No value is assumed, so a rule that needs it answers `UNKNOWN`.
- Results, gaps and dossiers of earlier assessments are not altered.

## Rules

Loading the K1 package is your decision. Five of its rules are version 2.0.0, and evidence is bound to the rule version it was accepted
against: if you already loaded an earlier build of the package, those rules ask for evidence again. The earlier evidence stays.

## Before you start

- Take the backup first (`openppwr-installer backup`). Rollback is restore-based, as for every release.
- An API client that sends query parameters in bracket form is answered as before; no client change is needed for Express 5.

## Undo

Restore the database and evidence snapshot taken before the upgrade and start the `1.1.1` image. There are no down-migrations.

## Verify

- `GET /v1/version` reports `1.2.0` and migration level `063`.
- Audit chain verification passes (`/v1/audit/verify`).
- The register screen opens for a signed-in user and shows one market for a packaging that existed before the upgrade.
