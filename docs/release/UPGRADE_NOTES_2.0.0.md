# Upgrade notes - 2.0.0

For an operator moving an existing self-hosted deployment from 1.4.0 to 2.0.0. Read `RELEASE_NOTES_2.0.0.md` first.

## The short version

- **The path is 1.4.0 to 2.0.0 in one step.** An installation older than 1.4.0 is refused, with the instruction to upgrade to 1.4.0 first.
- **1.x receives no fixes from 2.0.0**, security fixes included; only 2.x does (`SECURITY.md`). Staying on 1.4.0 means staying without fixes.
- **The `/v1` API is gone.** Move your scripts and connectors to `/v2` before you upgrade; `docs/api/V1_TO_V2.md` names the replacement of every route.
- **The schema moves from `097` to `119`.** The migrations add tables, columns and database functions and delete no data.
- **Three new database passwords** are generated for you: one for the staff accounts, one for the new `assessor` service and one for the new `verifier` service.
- **Two new services, `assessor` and `verifier`.** A background assessment is valid only after the verifier has computed it again; without either service a requested run does not complete.
- **After the upgrade:** load the K1 rule package in format 2, create named accounts, run an assessment.
- **Undo** is `openppwr-installer rollback`: it restores the backup the upgrade took.

## Step by step

Work from the release tree of 2.0.0, not from the installed copy of the installer.

1. **List your own callers of `/v1`.** Scripts, connectors and scheduled jobs leave no trace in 1.4.0, so the check cannot see them (I7). Change them to `/v2` using the table of replacements.
2. **Look at the backup key.** `upgrade` takes an encrypted backup; `rollback` needs `OPENPPWR_BACKUP_PRIVATE_KEY` to read it. Keep the key off the host, as in the chapter on backups in `docs/deployment/BACKUP_RESTORE_UPGRADE.md`.
3. **Run the check alone** (next chapter). Remove what a blocker names. Read the notices.
4. **Run the upgrade:**

   ```sh
   cd openppwr-2.0.0
   sudo ./scripts/installer/openppwr-installer upgrade IMAGE
   ```

   The command runs the check again, takes the backup, saves the environment file and the compose file of 1.4.0 for a rollback, adds the three
   new passwords to the environment file if it lacks them, applies the migrations, checks the audit chain and the dossier artifact hashes again, and starts every service, the `assessor` and the `verifier` among them.
5. **Verify** (chapter "After the upgrade").

## New passwords and the new services

Three database roles exist from 2.0.0 that 1.4.0 does not have. Each has a password of its own in the environment file (`0600`); each must differ from every other password there.

| Variable | Role | What the role can do | If it is empty |
|---|---|---|---|
| `OPENPPWR_STAFF_ACCESS_DATABASE_PASSWORD` | `openppwr_staff_access` | Execute three functions that create, block and renew a named staff account, and nothing else | The role is retired and `/v2/accounts` answers 404 |
| `OPENPPWR_ASSESSOR_DATABASE_PASSWORD` | `openppwr_assessor` | Claim and work through queued assessment and freeze runs | The role is retired and a requested run stays queued |
| `OPENPPWR_VERIFIER_DATABASE_PASSWORD` | `openppwr_verifier` | Recompute every chunk the assessor proposed and confirm it; a password of its own, never the assessor's | The role is retired and no proposed result is confirmed, so no run completes |

The installer writes all three on a new installation and, on an upgrade, adds a missing one with a generated value. If you keep the environment file under
other management, add the three lines before you start; `openppwr.env.example` shows them.

The `assessor` service is part of the compose file of 2.0.0. It runs the same image with the command `apps/api/src/assessor.mjs` as user `65532`,
joins the `data` network only (the one the database is on), publishes no port, has no evidence volume, drops every capability, has a read-only
root file system and `no-new-privileges`, and is limited to 1 GB of memory and 1.5 CPUs. It waits for a healthy `api`, answers a health check on its own
loopback and gets 60 seconds to stop. If you wrote your own compose file, copy the service from `deploy/community/docker-compose.yml`; without it nothing
calls an assessment or a freeze to completion.

The `verifier` service is the second service of 2.0.0 and is part of the compose file as well. It runs the same image with the command `apps/api/src/verifier.mjs`, with the same restrictions as the `assessor` (user `65532`, the `data` network only, no published port, no volume of any kind, no capability, read-only root file system, `no-new-privileges`, 1 GB and 1.5 CPUs), and it receives only its own `OPENPPWR_VERIFIER_DATABASE_URL`: no variable of the assessor and no other password. It recomputes every chunk the assessor proposed and confirms the identical ones; it is the only writer of valid results, of gaps and of review snapshots (migration 115). The `assessor` loses its write rights on gaps, requirements and snapshots at the same migration. If you wrote your own compose file, copy this service as well; without it a run stays in the state `verifying` and no result becomes valid.

The installer starts and stops `assessor` and `verifier` with the other services. `openppwr-installer verify` fails when either of them is not running or not healthy. A rollback to 1.4.0 removes their containers, because the compose file of 1.4.0 does not know them.

The access matrix (the database reachable only from the services that use it; `assessor` and `verifier` reach the database and nothing else) is checked from the compose file by the tests. It is also measured from inside running containers, in the isolated test stack that the attack tests of the release build from the image: `web` does not reach the database, `assessor` and `verifier` reach the database and neither `web` nor the internet. That is a test stack, not your installation: no measurement of a deployed compose project is part of this release.

## The check before the upgrade

The supported path is **1.4.0 to 2.0.0 in one step**. An installation older than 1.4.0 is refused, with the instruction to upgrade to 1.4.0 first.

`openppwr-installer upgrade IMAGE` runs a read-only check before the backup, before the environment file is touched and before the first
migration. On a blocker it ends there, with nothing taken and nothing changed. No option or environment variable lets a blocker through; the
only way past one is to remove its cause. You can run the check alone, as often as you like:

```sh
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
```

It reads in one `READ ONLY` transaction and writes nothing to the database, the volumes, the environment file or the backups. The report goes to the
standard error stream for a person and, as one line of JSON, to `state/upgrade-check.json` (mode `0600`). It holds identifiers and counts only.
Exit code `0` no blocker, `2` at least one blocker, `3` the check could not run or finish (not a pass).

- **Blockers (B1-B7).** B1 migrations are not exactly those of 1.4.0; B2 an audit chain does not verify; B3 a stored dossier artifact is missing or
  differs from its recorded hash; B4 an object already has a name a migration of 2.0.0 creates; B5 not enough free disk (twice the database plus the
  evidence store); B6 PostgreSQL is not on major version 18; B7 two gaps share a packaging, a rule and a cause.
- **Notices (I1-I6).** They never stop the upgrade: packaging without a level (I1), a country without a market row (I2), a recycled share only in the
  old field (I3), rules and packages in the old format (I4), open gaps of rules that are evaluated differently now (I5), a staff role with a single
  active account (I6).
- **What the check cannot see (I7).** Your own scripts and connectors that call the `/v1` API leave no trace in 1.4.0. List them yourself and move them
  to `/v2` before the upgrade. Uploaded evidence files are not hashed; only dossier artifacts are.

The table of codes with the action for each is in `docs/deployment/BACKUP_RESTORE_UPGRADE.md`, chapter "The check before the upgrade to 2.0.0".

## What changes in your data

- **Results and gaps** keep their packaging; each now carries a subject of kind `packaging`. Nothing is recomputed by the upgrade. A package of format 1 reads every rule as a rule about a packaging, as 1.4.0 did.
- **Packaging records** may have an empty `packaging_type` and `country`. A country that no market row states is copied into a market row that says only that country (I2); review it.
- **Frozen reviews and dossiers** are not changed. A dossier of schema 1.0.0 is downloaded with the same bytes and verifies with the same hash.
- **Registers** are not changed; PUT and DELETE on them were answered 405 in 1.4.0 and have no `/v2` route.
- **Audit chain.** A chain that does not verify before the upgrade is a blocker (B2). After the migrations the installer checks the audit chain of every tenant and the SHA-256 of every dossier artifact again (`UPGRADE_AFTER_CHECK_PASS` or `UPGRADE_AFTER_CHECK_FAILED`); on a difference the upgrade has failed and the installer names the way back (`rollback`). Check the chain yourself as well, as in "After the upgrade".

The rehearsal of the upgrade found that migration 108 touched the change log of assessment inputs, which made every result stale; that is corrected, and results of 1.4.0 are current right after the upgrade. The last rehearsal of the upgrade from 1.4.0 and of the rollback ran on a release candidate with the schema at migration 118; the released schema (119) was not rehearsed on a 1.4.0 installation. Take the backup before the upgrade and check it. No upgrade from 1.0.0 or 1.3.0 through 1.4.0 was rehearsed on the final schema.

## Rule packages

- **Format 1 stays.** A package of 1.4.0 (`rule-package-1`) is still loaded, with the notice `RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING`: every rule is read as a rule about a packaging. Rule versions already loaded are not rewritten.
- **Load the K1 package of format 2** (`docs/examples/ppwr-k1-rule-package-2.json`, also offered for download in the web interface) with `POST /v2/rule-packages`. Loading needs the tenant administrator. Its rules say what they are about: a packaging, a packaging in a country, an operator, an operator in a country in a year, a plant in a year. The structure of a package is in `docs/regulatory/RULE_PACKAGE_FORMAT.md`; the inputs a rule may read are in `RULE_INPUT_CONTRACT.md`.
- **A rule that changed its subject** is a new version. The open gaps and the results of the earlier version stay and are shown as history; the new version creates gaps on its own subjects, once per subject.
- **A package that reads an input outside the contract** is refused with the name of the input. Your own packages of format 1 that read inputs the product does not compute fail the same way.
- Every K1 rule is a draft. No lawyer has reviewed the references.
- **New FAIL where 1.4.0 said UNKNOWN (Articles 9(1) and 26(1)).** After you load the package of format 2, a packaging whose only market is the country of its old `country` field (no row recorded in the market register) is judged on that country. A recorded violation is then no longer hidden by the missing row: Article 26(1) gives FAIL at once where the reuse system records no incentive (1.4.0 answered UNKNOWN), and Article 9(1) gives FAIL from 12 February 2028 where the recorded result says "not compatible" (1.4.0 answered UNKNOWN). Article 25 gives FAIL for a restricted format as before. The reason: the old field was written by a person and 1.4.0 read it as the main market; a missing new row must not make a recorded violation disappear. What to do before you load the package: open the market register of each packaging (`GET /v2/packaging/{id}/markets`), record the real markets, and read the new FAIL as a finding to settle (record the ground, the incentive or the withdrawal), not as a defect of the upgrade. The same rows answer UNKNOWN, never PASS or NOT_APPLICABLE, when no violation is recorded.

## Named accounts

Before 2.0.0 one account usually served a whole role. From 2.0.0 every person has their own.

1. Sign in with your tenant administrator credential and open "Accounts" (or call `POST /v2/accounts` with `role`, `displayName` and optionally `validDays`, 1 to 365, default 90).
2. The answer holds the credential **once**. Hand it to the person; it is stored as a digest and cannot be shown again. There is no password.
3. Block the shared account (`POST /v2/accounts/{id}/block`) when every person has their own. `renew` replaces a credential.

Six roles can be created: `tenant_admin`, `compliance_manager`, `packaging_editor`, `evidence_contributor`, `evidence_reviewer`, `read_only_auditor`. Suppliers keep their own accounts under `/v2/suppliers/{supplierId}/accounts`. A tenant holds at most 500 active staff accounts. The last usable administrator cannot be blocked. There is no single sign-on, no SCIM and no custom role. The notice I6 of the check lists the roles that rest on one account.

## After the upgrade

1. `GET /v2/version` reports `2.0.0` and migration level `119`.
2. `GET /v2/audit/verify` passes.
3. Every service is healthy, `assessor` and `verifier` too (`openppwr-installer status`).
4. Load the K1 package of format 2 and start an assessment run (`POST /v2/assessment-runs`). A run is queued, computed in chunks by the assessor, verified by the verifier, and shows its progress; it can be cancelled. The first run evaluates every pair of the new package. A second run after the installation recomputes every pair as well, because the rule of Article 15(8) reads the history of earlier results; plan for the time of a full run (244 to 310 seconds for 1 000 packagings in one measurement).
5. Freeze a review. The answer is a dossier of schema 2.0.0 or a list of what is missing. Download a dossier of 1.x and verify it: `node packages/dossier/src/verify-cli.mjs FILE.zip --snapshot-sha256 HASH`.
6. Create named accounts and block the shared ones.

## Undo

`sudo ./scripts/installer/openppwr-installer rollback` restores the backup the upgrade took, the environment file and the compose file of 1.4.0, in that pairing, and removes the `assessor` and `verifier` containers. The restore goes into a new database and swaps the names after it has succeeded, so it does not meet the failure of the `rollback` of 1.3.0 and 1.4.0. It needs `OPENPPWR_BACKUP_PRIVATE_KEY`. There are no down-migrations; what you entered after the upgrade is lost with the restore. After a rollback the `/v1` API of 1.4.0 serves again.

A rollback after the check has refused the upgrade is not needed: nothing was taken and nothing changed.

