# Release notes - 2.0.0

**Published 2026-12-24.**

| | |
|---|---|
| Version | `2.0.0` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `119` (`098` to `119` are new) |
| Tag | `v2.0.0`, annotated |
| Repository | <https://github.com/open-ppwr/openppwr> |
| Image | `ghcr.io/open-ppwr/openppwr:2.0.0` |
| Previous public release | `1.4.0` |
| Upgrade from | `1.4.0` only, in one step |

## Why this release exists

OpenPPWR 1.x had one API, `/v1`, published as beta, and one question it asked of every rule: is this packaging in order. Two things
did not fit that model. An obligation of a producer in one Member State, or of a plant in one year, was judged once for every packaging
and reported many times. And an API that every instance of the product depends on had no promise of stability, so nobody could build
on it.

2.0.0 changes both. A result now says what it is about (a packaging, a packaging in a country, an operator, an operator in a country,
an operator in a country in a year, a plant in a year). The API moves to `/v2`, with a written contract that is stable within the
major version. `/v1` is removed in one step. There was no 1.5 and no 1.6.

It is a baseline to build on. It is not a guarantee of compliance. No lawyer has reviewed the rules, no one outside Attentus has assessed
the security of the product, and no person has reviewed the Polish and German texts. The owner accepted these three risks for this
release (AR-AI-17). Every rule stays a draft.

## What you must do

1. Read `UPGRADE_NOTES_2.0.0.md`. The upgrade starts from 1.4.0 only.
2. If you call the API from your own scripts or connectors, move them to `/v2` before you upgrade. The table of every `/v1` route and its
   replacement is `docs/api/V1_TO_V2.md` (also `V1_TO_V2_PL.md` and `V1_TO_V2_DE.md`). The installer cannot see your callers.
3. After the upgrade: load the K1 rule package in format 2, create named accounts, run an assessment.

## New

- **Results about a subject.** A result and a gap carry a subject of one of six kinds: `packaging`, `packaging_market`, `operator`,
  `operator_market`, `operator_market_year`, `plant_year`. A producer's obligation in a country is judged once, not once per packaging.
  The rules of Articles 25 and 26, the home-composting rule of Article 9, and the plant-year rules of Article 7 are evaluated per country
  or per plant and year. The list of kinds can grow within the major version; a client must accept a kind it does not know.
- **`/v2`, a contracted API.** Every route has a contract (method, path, permission, limit class, request and response schemas, errors).
  `docs/api/openapi-v2.json` is generated from the code, and a gate fails when the document and the code differ. Lists are paged by cursor
  (`items`, `limit`, `nextCursor`). Response schemas are closed. Error, role, outcome and workflow codes are never localized. The rules
  of the contract are in `docs/api/VERSIONING_AND_COMPATIBILITY.md`.
- **Background assessment and freeze.** A request to assess or to freeze a review is a queued run with progress, cancellation
  (`/v2/assessment-runs`, `/v2/review-freeze-runs`) and, for an assessment, an incremental mode that skips a pair whose inputs did not
  change. A new service, `assessor`, works through the runs, and a second one, `verifier`, makes their results valid (next point).
- **A result is valid only after an independent recomputation.** The `assessor` computes the results of a run and only proposes them; a proposed result is
  shown nowhere. The `verifier`, a second service with a database role and a password of its own, computes every chunk again from the data in the database
  and confirms a proposal only when it is identical. A difference ends the run as `failed` with the code `VERIFICATION_MISMATCH` and the audit event
  `assessment_run.verification_failed`, and nothing the assessor proposed after it is valid. A review freeze, a dossier and the readiness of a review read
  confirmed results only. Taking over the assessor alone cannot leave a valid false result. The two services share no password, volume or secret.
  Residual risk, accepted by the owner of the project (AR-AI-19): whoever takes over the verifier service alone can read the data of the companies, keep reviews blocked, falsify counters and messages, add text to the history of gaps, and freeze a review with a PASS that was true on the day of the assessment and is out of date by the passage of time at the moment of the freeze (for example an expired mandate); the dossier states the date of the assessment. Whoever takes over the assessor alone can read the data of the companies and stop assessments. Whoever takes over both services, or the whole server, can change results. The reviews of this release were carried out by AI agents, not by people.
  See `docs/release/KNOWN_LIMITATIONS.md`. Cost: the full run of 1 000 packagings took 260 to 323 seconds, verification included.
- **Named staff accounts.** Each person has an account of their own in one of the six staff roles: `tenant_admin`, `compliance_manager`,
  `packaging_editor`, `evidence_contributor`, `evidence_reviewer`, `read_only_auditor`. A tenant administrator creates, blocks and
  renews them (`/v2/accounts`, screen "Accounts"). The credential is a bearer credential shown once; there is no password, no single
  sign-on and no SCIM provisioning. The last usable administrator cannot be blocked.
- **Supplier surveys.** A tenant administrator or compliance manager publishes a survey template with versions and sends it to
  suppliers; the supplier answers in its own account; staff accept the answer or return it for a new round. An answer is a statement of
  the supplier. It is not evidence and it enters no assessment.
- **One import.** `POST /v2/imports?kind=` takes master data, market quantities and each of the registers, with `mode=validate`
  (dry run, nothing written) or `apply`, in one transaction, naming every refused line. Master-data validation shows the differences,
  the Article 15(4) decisions and the re-assessment that follows. `GET /v2/exports/{kind}` returns files in the layout the import reads.
- **Rule package format 2 (`rule-package-2`).** Every rule states the kind of subject it is about and its structural scope
  (`packagingLevels`, `reusable`). The format and the contract of rule inputs are public under Apache-2.0
  (`docs/regulatory/RULE_PACKAGE_FORMAT.md`, `rule-package-1.schema.json`, `rule-package-2.schema.json`,
  `RULE_INPUT_CONTRACT.md`). A package that reads an input outside the contract is refused when it is loaded, naming the input.
- **K1 rule package in format 2.** `docs/examples/ppwr-k1-rule-package-2.json` (version `2026.12.23-format-2`) holds 167 rule versions of 107
  rules. It is offered for download next to the package in format 1. 142 rule versions of 1.4.0 are carried
  over; three versions that name packaging types (Article 24) are replaced by versions that name packaging levels; the producer rules
  and the market and plant rules are new versions.
- **Dossier schema 2.0.0.** Results and gaps in a dossier name their subject, and the dossier states its scope. The dossier of schema
  1.0.0 is verifiable without a time limit, and a dossier made by any 1.x release is read by the verifier by the schema version it
  carries. Verification runs without a server: `node packages/dossier/src/verify-cli.mjs FILE.zip`.
- **A check before the upgrade.** `openppwr-installer upgrade-check IMAGE` reads the installation and refuses the upgrade, before any
  backup or change, when it cannot be carried over. `upgrade` runs it first. Blockers B1 to B7 and notices I1 to I7 are listed in
  `docs/deployment/BACKUP_RESTORE_UPGRADE.md`.
- **Working report by subject.** The working report can be narrowed to subject kinds and a country.
- **Search and filters on results and gaps.** Results and gaps carry the explanation of the rule, the days since a gap was identified and
  a text search. The catalogue shows the packaging record with the old fields in a read-only block (`legacy`).

## Changed

- **The web interface runs on `/v2`.** Assessment and freeze are background runs with a progress display and cancellation; results and
  gaps show the subject and can be filtered by it; one screen imports every kind of file.
- **Lists of the API** use `nextCursor` instead of `offset` and `hasMore`.
- **Dossier of a new review** is written in schema 2.0.0. A review frozen before the upgrade keeps its schema and its bytes.
- **The installer** starts and stops the `assessor` and `verifier` services, generates the passwords of the three new database roles (staff accounts,
  assessor, verifier) and, on an upgrade, adds them to an environment file that lacks them. After the migrations of an upgrade it checks the audit chain
  and the SHA-256 of every dossier artifact again; a difference ends the upgrade as failed and names the way back.
- **Records on a packaging.** `packaging_type` and `country` may be empty in the database (migration 108), because a packaging is
  described by its level, its `reusable` flag and its markets. A country that no market row states is copied into a market row.

## Removed

- **The `/v1` API.** Every `/v1` route is gone. The table `docs/api/V1_TO_V2.md` gives the fate of each: served unchanged in `/v2`
  (`same`), replaced by another route (`replaced`), or removed without an equivalent (`removed`). A request under `/v1` is answered with
  410, the code `API_VERSION_REMOVED` and, in the field `replacement`, the name of the replacement.
- **Removed with it:** the synchronous route `POST /v1/assessments/run` (replaced by `POST /v2/assessment-runs`), the four separate import
  routes (replaced by `POST /v2/imports`), the update and delete routes of the registers (a register is append-only; a correction is a new
  entry that names the one it replaces), and writing of the fields `packaging_type`, `country`, `recycled_content_pct` and
  `recycled_content_basis` on a packaging record in a `/v2` file (answer 422 `FIELD_REMOVED`). The old columns stay in the database and are
  read by old snapshots, by the `legacy` block and by rules in format 1.
- **The packages `@openppwr/core` and `@openppwr/reconciliation`**, which no running code loaded.
- **Offset paging and the `hasMore` field** in lists.

## What stays

- The upgrade from 1.4.0 keeps the records and the audit chain; this is the commitment of the 1.4.0 notice, and the evidence for it is the
  rehearsal described in the upgrade notes.
- Every dossier of a 1.x release stays verifiable, and its stored bytes are not recomputed.
- Rule packages in format `rule-package-1` stay loadable; every rule in them is read as a rule about a packaging.
- Rule versions that 1.2.0, 1.3.0 and 1.4.0 released are not changed. A correction is a new version.

## Corrected since 1.4.0

- **The order of two records is decided on the microsecond the database stored.** In 1.4.0 the driver handed timestamps over with
  millisecond precision. Two writes in the same millisecond, such as an environmental claim and its review under the Article 14 rule, were
  seen as equal or in the wrong order, and the rule could answer `PASS` where the honest answer is `UNKNOWN`. A tie now gives `UNKNOWN`.
  The same comparison is used in the order of result histories, in the cut-off of a supplier's gap history after a take-over and in the
  last signature of a declaration of conformity. Unit test: `packages/packaging-master/test/record-order.test.mjs`.
- **Database passwords in the compose file.** The migration step and the API were given the supplier-access password where the
  staff-access role belonged, so an upgrade stopped at the first migration. Found in the rehearsal of the upgrade and corrected.
- **The installer did not start the assessor** and did not stop it in a rollback. It does now, and a rollback removes the container of a
  service that the older compose file does not know.
- **`restore` and `rollback` of the installer** restore into a new database, swap the names after the restore has succeeded and keep the replaced
  database until the services run again. In 1.3.0 and 1.4.0 `rollback` stopped at `pg_restore` with `cannot drop constraint`.
- **A long list of required evidence could omit an entry at the boundary of a page** (`evidence-requirements`, 1.4.0 and earlier). The order was not unique when two suppliers of one packaging owe the same type; the data were intact and only the listing skipped a record. The identifier is now the last sort key.
- **Demonstration reset button.** The API reports whether a reset is available by asking the database (migration 104); any error means no.

- **Articles 9(1) and 26(1) can show a new FAIL after the K1 package of format 2 is loaded** where 1.4.0 answered UNKNOWN: a packaging whose only market is the country of its old `country` field is judged on that country, and a recorded violation is no longer hidden by the missing market row (details and the steps to take: `docs/release/UPGRADE_NOTES_2.0.0.md`, "Rule packages").
- **Article 7: a figure above the minimum is never a PASS on incomplete data.** A plant with a packaging whose category, mass, share or group of Table 1 of Annex II is not established gets a verdict only when the shortfall holds in every possible completion of the data; otherwise the answer is UNKNOWN. The year judged is the last year that has ended, and a packaging with no plastic part of 5 % or more, or one recorded as outside Article 7, is left out.
- **A market a packaging has left** is still judged by Article 44(4) and 44(7) when no producer is linked (UNKNOWN naming the producer); a market outside the Union is NOT_APPLICABLE in Article 44.

## Support of 1.x

From this release only 2.x receives fixes, security fixes included. 1.x receives none (`SECURITY.md`, decision D-AI-116).

## Known limitations

See `docs/release/KNOWN_LIMITATIONS.md`. The ones that matter most when you upgrade:

- No lawyer reviewed the rules or the Polish and German texts; every rule is a draft; no assessment of the security of the product was
  made by anyone outside Attentus.
- A background run loads the evidence data of the whole tenant for every chunk of 25 packagings. In one measurement, 1 000 packagings
  took 260 to 323 seconds for a full run, verification included, and an incremental run after a change to one packaging took 151 seconds. The
  second assessment after the installation recomputes every pair, because the rule of Article 15(8) reads the history of earlier results.
- Rolling back an upgrade fails in 1.3.0 and 1.4.0 (`rollback` stops at `pg_restore` and leaves the application stopped); the procedure that
  replaces it is in `docs/release/KNOWN_LIMITATIONS.md`. 2.0.0 corrects it for going back from 2.0.0.
- The recycled share of a packaging is no longer typed into a remediation for a rule of format 2; the cause is corrected in the materials.
- A shortfall of an ended year under Article 7 (from 2031) cannot yet be closed as a recorded breach and holds back later reviews.
- The `/v2` import of a register needs the operators and evidence files named in it to exist in the target tenant.
- This release has not been run against a real SAP system; the SAP module of the commercial edition is checked as code only.

## Release evidence

The facts above rest on the reports of the work streams, which are kept with the release record, and on the gates that run on the commit
that is released. This document states a test result only where a report holds it.

This release was published on a reduced set of checks. Format, lint, type check, unit and contract tests passed. The integration suite was run
file by file while it was corrected, not as one final run, and the full gate did not complete on the released revision. The image was scanned and
the attacks with the database passwords of the two new services were run against it; the black-box scan and the two-tenant matrix ran on an
earlier release candidate only. The last rehearsal of the upgrade from 1.4.0 and of the rollback ran on a release candidate with the schema at migration 118; the released schema (119) was not rehearsed on a 1.4.0 installation. Take the backup before the upgrade and check it. The changes were reviewed by AI agents that had not written the code; no person
reviewed the security of this release, and the risk left open by the reviews was accepted by the owner of the project (AR-AI-19). The released commit is
the one the tag `v2.0.0` points to. No upgrade from 1.0.0 or 1.3.0 through 1.4.0 was rehearsed on the final schema.
