# Known limitations — 2.3.0

- **1.x receives no fixes from 2.0.0.** Only 2.x receives fixes, security fixes included (`SECURITY.md`). The defects of 1.4.0 below are corrected in 2.0.0 only.
- **`rollback` fails in 1.3.0 and 1.4.0 and leaves the application stopped.** Do not run it on those releases; the backups are intact and a tested procedure takes its place: see [Rolling back an upgrade fails in 1.3.0 and 1.4.0](#rolling-back-an-upgrade-fails-in-130-and-140). The defect is corrected in 2.0.0.
- **The `/v1` API is removed, and your own callers are not visible to the installer.** 1.4.0 did not count calls, so the check before the upgrade cannot list scripts and connectors that call `/v1`. Every `/v1` route has a fate in `docs/api/V1_TO_V2.md`. The routes marked `removed` only ever refused a rewrite of an append-only register; a correction is a new entry.
- **A response one ordinary day after the due day of a 10-day period stays `UNKNOWN`, and one after a moved period can be a `FAIL`.** Articles 15(10), 17(2)(d) and 18(8): the product holds no calendar of public holidays and no field in which the operator states that the due day was one. An answer given up to the next working day after the due day gives `UNKNOWN`, later gives `FAIL`; an answer the day after an ordinary due day therefore cannot be explained away, and an answer after a period that a holiday would have moved is a `FAIL`. Whether Regulation (EEC, Euratom) No 1182/71 applies is a question for a lawyer.
- **A statement that a duty was not met can stay `UNKNOWN` in two places.** Article 14: a claim stated as not going beyond the legal minimum, without a file or a review. Article 10, from 2030: a stated missing examination of possible reductions, or a mere change of material. The entry is visible in the register; no rule reports it as `FAIL`.
- **The rule of Article 18(7) answers `PASS`, not `NOT_APPLICABLE`, once the retention period has ended.**
- **The whole K1 package on many packagings takes time, in the background.** An assessment and a freeze are queued runs. The `assessor` service computes the results and proposes them, and the `verifier` service computes every chunk again and only then makes the results valid; without either (no `OPENPPWR_ASSESSOR_DATABASE_PASSWORD` or no `OPENPPWR_VERIFIER_DATABASE_PASSWORD`) a requested run does not complete. In one measurement, 1 000 packagings with the K1 rules took 260 to 323 seconds for a full run, verification included, and an incremental run after a change to one packaging took 151 seconds. The second assessment after the installation recomputes every pair as well, because the rule of Article 15(8) reads the history of earlier results; an incremental run of the K1 package still computes most pairs. No measurement exists for 5 000 packagings.
- **A review can be frozen only when no rule in force is `UNKNOWN`.** With the whole K1 package loaded this needs a record for every rule that applies. Load the rules that concern you.
- **No rule is installed by default (since 1.1.1).** A new installation assesses nothing and says so (`NO_RULES_IN_FORCE`). Results exist only once an operator loads a rule package, and a loaded package is only as good as its legal review. The shipped example package is a demonstration, carries the marker "requires legal review" on every rule, and has had no legal review. One rule in it (`DEMO-MASS-BALANCE`) cites Article 15 only as the place of the documentation duty; no Article of the Regulation sets a mass-balance tolerance, and its value is not a legal limit.
- **Results are not a legal assessment or a declaration of conformity.** They compare entered data with loaded rules. OpenPPWR assembles the technical documentation of Annex VII and the EU declaration of conformity of Annex VIII from recorded data and does not judge whether they are right. It does not produce the labels of Article 12, does not register producers and does not file extended-producer-responsibility reports or BDO filings; the annual statement of quantities is a working format, and does not verify supplier statements beyond recording that a document was reviewed.
- **No legal review of the Article references or of the Polish and German texts.** The Article references of the demonstration package and of the K1 rule package, and the Polish and German wording of the product, have not been reviewed by a lawyer or a regulator. Every K1 rule is a draft and the package is not installed by default. The product says so on the assessment and dossier screens. The owner accepted this risk for 2.0.0 (AR-AI-17); the acceptance covers this release only.
- **Dossier after an upgrade from 1.0.0 still lists the withdrawn rule, without a warning.** A tenant that finished its remediation under the retired demonstration rule can still freeze a review and generate a dossier after the upgrade. The dossier lists `OPENPPWR-DEMO-RC` with the status `withdrawn` and its earlier assessments, and carries no separate warning that the rule was withdrawn as unfounded. Measured in `apps/api/test/upgrade-from-1-0-0.integration.test.mjs`; described in `UPGRADE_NOTES_1.1.1.md`. A warning in the dossier is planned. Until then, regenerate nothing from work done under the retired rule and treat such a dossier as not valid.
- Release facts below that say "1.0.0" describe the first public release; the Docker Hub mirror remark still applies to every tag.

- Released publicly on 2026-08-02 under Apache-2.0: `https://github.com/open-ppwr/openppwr`, annotated
  tag `v1.0.0`, image `ghcr.io/open-ppwr/openppwr:1.0.0`. `linux/amd64` only.
- **The Docker Hub mirror `docker.io/openppwr/openppwr:1.0.0` may not be pullable.** An anonymous check
  on the day of release could not pull it, and no anonymous evidence since then establishes that it can
  be. `ghcr.io/open-ppwr/openppwr:1.0.0` is the reference that was confirmed to work anonymously; use it
  if the mirror refuses.
- **The human security review described next was performed on the 1.0.0 revision and does not cover 1.1.1, 1.2.0, 1.3.0, 1.4.0, 2.0.0, 2.1.0 or 2.3.0.** They were gated by automated security gates and, for 1.3.0 and 1.4.0, and for 2.0.0 by the review of the release, by adversarial reviews carried out by AI agents that had not written the code; no human security review of their changes has been carried out. The 1.0.0 review: a human security review binds that release, and its independence is narrower than the phrase usually implies.** It was performed on the revision this release ships, by a reviewer who wrote none of the code, schema or gates under review, working through the judgement-required areas with six of the fifteen adversarial attempts executed in front of them rather than read about. That reviewer owns the product: independent of the authorship, **not** independent of the organisation. **No third-party security assessment and no external penetration test has been carried out**, and none is claimed. An earlier review exists against `0.2.0-beta.1`; it does not bind this release, and is not being counted twice.
- **Eleven of the fifteen adversarial attempts in that review were not made**, and six deployment-dependent gate stages — including DAST and the two-tenant isolation matrix — did not run at this revision. The reviewer was offered a run against a live deployment before deciding and declined it. That is a decision about sufficiency, recorded as one; it is not coverage.
- Legal review of the privacy, cookie and company information has **not** been performed by a qualified lawyer, and every page carrying that information says so.
- German regulatory wording carries an internal preview annotation rather than qualified regulatory review, and says so in German. Statements that would have described the state of the legislation rather than the state of this product were withheld rather than published on that basis.
- Polish product wording has had no separate review gate assigned, which is a gap in the process rather than a finding about the text.
- The Community demonstration rule `OPENPPWR-DEMO-RC` that bootstrap installed up to 1.1.0 was withdrawn in 1.1.1 (migration 044): it had no basis in Regulation (EU) 2025/40. OpenPPWR supports readiness processes; it does not certify or guarantee compliance.
- Supported candidate image is `linux/amd64` only. No `arm64`, HA or zero-downtime claim.
- ClamAV is an external private dependency. Signature freshness, resource sizing and availability are operator responsibilities; failures remain closed.
- Scan holds one job transaction/row lock during bounded file read and clamd call, up to 30 seconds. `SKIP LOCKED` permits other workers to take other jobs. Claims are lease-based: a claimed job carries a lease (`OPENPPWR_WORKER_JOB_LEASE_MS`, default 300000) after which another worker may reclaim it, so a worker killed mid-scan no longer strands its evidence as permanently pending.
- Worker retry uses two separate budgets. The **item** budget is fixed at three attempts for beta rollback compatibility and is spent on content failures — `OPENPPWR_WORKER_MAX_ATTEMPTS` is bounded to exactly 3 and cannot be tuned. The **infrastructure** budget (`OPENPPWR_WORKER_MAX_INFRASTRUCTURE_ATTEMPTS`, default 12, range 1..100) is separate, is spent on scanner outages, and retries with bounded exponential backoff, so a clamd outage does not consume an evidence item's three attempts. Dead jobs require tenant-admin audited requeue.
- **One tenant per deployment.** OpenPPWR Community supports exactly one tenant per deployment
  by owner decision. Multi-tenant orchestration is *Planned / Unsupported in Beta*, and the
  boundary is enforced rather than documented: `/v1/bootstrap` refuses a second tenant, and the worker
  refuses to start — and refuses to keep working, on a periodic recheck — when the database holds more than
  one. The data model remains tenant-aware with row-level security throughout.

  This entry previously said "Multi-tenant deployments require separately managed worker identities and
  processes", which described a topology the product now refuses at startup. A reader following it would
  have designed a deployment that fails closed.
- One-time bootstrap returns bearer credentials but has no dedicated secret-manager bootstrap CLI. Operators must capture them through approved local process and remove/rotate bootstrap capability.
- Offline backup/restore, current-migration idempotency, versioned N-1 upgrade/rollback and immutable
  container/volume-loss recovery all pass against a real Debian 13 installer deployment. Immutable recovery
  was rehearsed end-to-end on 2026-07-31: full teardown (containers, named volumes and the deployment root),
  fresh install and configure against the same pinned image, then restore from a backup copy held outside the
  deployment tree, with the restored data verified identical to the pre-loss state. Independent environment
  validation — the same rehearsals performed by someone other than the author, on a host they control —
  remains open, and remains the point of the exercise. That result does not hold for `rollback` of 1.3.0 and 1.4.0: see the section on it below.
- **The runtime image no longer contains glibc, and the three Critical/High CVEs are gone.** Until
  2026-08-01 the runtime base was `gcr.io/distroless/nodejs24-debian13`, whose `libc6` carried
  `CVE-2026-5450` (Critical), `CVE-2026-5928` and `CVE-2026-5435` (High). None was fixable on Debian:
  trixie ships no fixed `libc6`, the pinned digest was already the newest, and CVE-2026-5435 is unfixed
  in every glibc Debian ships including unstable. The runtime is now `distroless/static-debian13`, which
  contains no libc at all, running a musl-linked Node taken from `node:24-alpine`. Grype 0.116.1 and
  Trivy 0.72.0 both report zero findings at every severity. The image has since been exercised
  functionally on a real Debian 13 host: the full twenty-one-step demonstration end to end, the black-box
  scan with twenty-three checks and no failures, and DNS resolution measured over a thousand sequential
  and two hundred concurrent lookups per service. The dossier PDFs are byte-identical under musl and
  glibc — same digest for all three locales — so font subsetting, glyph selection and line breaking are
  unaffected. What remains unverified is narrower than the change: musl's `search`-domain handling was not
  exercised because the container runtime generated no search list, dual-stack IPv6 was not available, and
  the shipped deployment does not use TLS to PostgreSQL. See
  `docs/security/CONTAINER_SCAN_REPORT.md` for the scan output and the trade-offs.
- Public GHCR provenance, SBOM attestation, Cosign signature, domain publication and public clean installation cannot run before exact-package owner approval.
- German regulatory text remains draft until human review; EN is fallback for missing translations.
- **The source archives of `v1.1.1` and `v1.2.0` carry the installer without the executable mode.** Start it with `sudo sh ./scripts/installer/openppwr-installer`, or run `chmod +x` on it first. Corrected on `main`.
- The release workflow run of `v1.2.0` is red. The workflow built, scanned, signed and published the image to GHCR; its Docker Hub step stopped because a helper script had lost its executable mode, and the signed image was copied to Docker Hub by digest outside the workflow. Both registries resolve `1.2.0` to the same digest, and the release notes carry the commands that check it.
- Release workflow run #5 (tag `v1.1.1`) is red: the `release-evidence` job received no values because three outputs of the `mirror-dockerhub` job (`platform_parity`, `runtime_platforms`, `attestation_manifests`) read a step (`platforms`) that does not exist; the values are written by the `verify` step. Image, signature and mirror are correct, verified separately and anonymously with a clean Docker configuration: both registries resolve tag `1.1.1` to the same digest, `cosign verify` accepts the signature for the release workflow identity, `gh attestation verify` accepts both the provenance and the SPDX attestation, and a rescan of the released digest reports no findings (grype `--fail-on high`, trivy HIGH/CRITICAL). The commands are in the release notes for `v1.1.1`, so anyone can repeat the verification without trusting this file. The tag is not moved (owner decision 2026-12-18, D-AI-70); the wiring is fixed on `main` and takes effect with the next tagged release. The same defect family turned run #4 (`v1.0.0`) red.

## Defects of 1.4.0, corrected in 2.0.0

Kept for operators who still run 1.4.0.

- **1.4.0: two writes in the same millisecond could turn `UNKNOWN` into `PASS`.** The rule of Article 14 asks whether an environmental claim was recorded after its review. The database stores time to the microsecond and the application read it to the millisecond, so a claim and a review written within the same millisecond looked equal or swapped places, and the rule could answer `PASS` where the honest answer is `UNKNOWN`. The same comparison decided the order of result histories, the cut-off of a supplier's gap history after a take-over and the last signature of a declaration of conformity. 2.0.0 compares the microsecond the database stored; a tie is `UNKNOWN`. Unit test: `packages/packaging-master/test/record-order.test.mjs`. Until you upgrade, treat a `PASS` of an Article 14 rule as unproven when the claim and its review were recorded close together.
- **1.4.0 (and 1.3.0): a long list of required evidence could omit an entry at the boundary of a page.** `GET /v1/evidence-requirements` ordered by packaging and evidence type, which is not unique, because two suppliers of one packaging can owe the same type; a page that ended inside such a tie skipped a record (320 of 321 requirements were reachable by paging in the rehearsal). The data are intact: the requirement is stored and counts in every assessment; only the listing left it out. 2.0.0 adds the identifier as the last sort key, in `/v2` too. Until you upgrade, read a long list in one page of the largest size or compare its count with the count of the requirements of your packagings.

## Rolling back an upgrade fails in 1.3.0 and 1.4.0

**Do not run `openppwr-installer rollback` of release 1.3.0 or 1.4.0. Use the procedure below.**

- **Who is affected.** Everyone who upgraded from 1.2.0 to 1.3.0 or from 1.3.0 to 1.4.0 and wants to go back. The same applies to
  `restore` of a backup of an older release onto the database of a newer one. The upgrade itself is not affected.
- **What happens.** The command stops with exit code 1 at `pg_restore`, with errors that begin with `cannot drop constraint`. Tables of the
  newer release refer to tables of the older one, so the old tables cannot be replaced. `api`, `web` and `worker` stay stopped, and the
  database holds a mixture of both releases. Do not start the application on it.
- **What is not damaged.** The backup that `upgrade` took (`state/previous-backup`), the safety backup that the failed command took, and the
  evidence files.
- **What going back means.** The data return to the moment of the upgrade. Everything entered or uploaded in the newer release is not in the
  restored database. It stays in the safety backup, so take one first if you have not run `rollback`: `sudo openppwr-installer backup`.
- **Correction.** The `restore` and `rollback` of the 2.0.0 installer restore into a new database, swap the names after the restore has succeeded and keep the replaced database until the services run again. Going back from 2.0.0 does not meet this failure. The installers of 1.3.0 and 1.4.0 stay as they were published.

### Procedure

The script restores the backup of `upgrade` into a new database, swaps the databases by name, puts the evidence files back and starts the
previous release. It deletes the replaced database only after `verify` has passed. It was run on the published images, from 1.4.0 back to
1.3.0 and from 1.3.0 back to 1.2.0, after a failed `rollback` and in place of it; the restored data were the same as before the upgrade. That
test ran in a Debian 13 container with `json-file` logging in place of `journald`. It needs the private key of your backups.

Save it as `/root/openppwr-previous-release.sh`, then run part `a` and, when it has printed `WORKAROUND_STAGE_A_DONE`, part `b`:

```sh
sudo OPENPPWR_BACKUP_PRIVATE_KEY=/path/to/backup-key.pem bash /root/openppwr-previous-release.sh a
sudo OPENPPWR_BACKUP_PRIVATE_KEY=/path/to/backup-key.pem bash /root/openppwr-previous-release.sh b
```

```bash
#!/bin/bash
# Return to the previous release from the backup that `upgrade` took, without `rollback`. Run as root on the Docker host.
# Needs: the private key of the backup (OPENPPWR_BACKUP_PRIVATE_KEY, optional OPENPPWR_BACKUP_KEY_PASSPHRASE_FILE).
# Stage a restores the database (into a NEW database, then swapped by name) and the evidence files; stage b starts the previous release.
set -euo pipefail
ROOT=${OPENPPWR_INSTALL_ROOT:-/opt/openppwr}
: "${OPENPPWR_BACKUP_PRIVATE_KEY:?set OPENPPWR_BACKUP_PRIVATE_KEY to the private key of the backup}"
cd "$ROOT"
B=$(cat state/previous-backup)                      # the directory `upgrade` wrote for exactly this generation
[ -d "$B" ] || { echo "backup $B does not exist" >&2; exit 1; }
PASS=pass:; [ -n "${OPENPPWR_BACKUP_KEY_PASSPHRASE_FILE:-}" ] && PASS=file:$OPENPPWR_BACKUP_KEY_PASSPHRASE_FILE
C() { docker compose --env-file "$ROOT/secrets/openppwr.env" -f "$ROOT/docker-compose.yml" "$@"; }
PSQL() { C exec -T postgres psql -U openppwr_migrator -d postgres -v ON_ERROR_STOP=1 -q "$@"; }

stage_a() {
  # 1. the previous release's environment and compose file (kept by `upgrade`); stop the application, keep the database up
  cp state/previous.env secrets/openppwr.env; chmod 600 secrets/openppwr.env
  cp state/previous-compose.yml docker-compose.yml
  C stop api worker web
  C up -d postgres
  # 2. decrypt the backup into a private temporary directory
  (cd "$B" && sha256sum -c SHA256SUMS)
  S=$(mktemp -d "$ROOT/state/restore-plaintext.XXXXXX"); chmod 700 "$S"; trap 'rm -rf "$S"' EXIT
  for m in openppwr.pgdump.gz evidence.tar.gz; do
    openssl cms -decrypt -binary -inform DER -in "$B/$m.enc" -out "$S/$m" -inkey "$OPENPPWR_BACKUP_PRIVATE_KEY" -passin "$PASS"
  done
  gzip -dc "$S/openppwr.pgdump.gz" > "$S/openppwr.pgdump"
  # 3. restore into a NEW database; owners and privileges come from the dump (no --no-owner); stops at the first error
  STAMP=$(date -u +%Y%m%dt%H%M%Sz)
  PSQL -c "CREATE DATABASE openppwr_restoring_$STAMP OWNER openppwr_migrator TEMPLATE template0"
  C exec -T postgres pg_restore -U openppwr_migrator -d "openppwr_restoring_$STAMP" --exit-on-error < "$S/openppwr.pgdump"
  # 4. swap the names (the application is stopped); the replaced database is kept until step 7
  PSQL -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'openppwr' AND pid <> pg_backend_pid()" > /dev/null
  PSQL -c "ALTER DATABASE openppwr RENAME TO openppwr_replaced_$STAMP"
  PSQL -c "ALTER DATABASE openppwr_restoring_$STAMP RENAME TO openppwr"
  echo "$STAMP" > "$ROOT/state/workaround-stamp"
  # 5. evidence files: replace the contents of the evidence volume with the ones of the backup
  VOL=$(sed -n 's/^OPENPPWR_COMPOSE_PROJECT=//p' secrets/openppwr.env)-evidence
  M=$(docker volume inspect -f '{{.Mountpoint}}' "$VOL")
  find "$M" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
  tar -C "$M" -xzf "$S/evidence.tar.gz"
  echo "WORKAROUND_STAGE_A_DONE restored_from=$B replaced_database=openppwr_replaced_$STAMP"
}

stage_b() {
  # 6. start the previous release (its `migrate` re-applies the roles, passwords and grants of that release)
  C up -d postgres clamav migrate api web worker
  openppwr-installer verify
  # 7. only after `verify` passed: drop the replaced database and the state markers of the failed rollback
  STAMP=$(cat "$ROOT/state/workaround-stamp")
  PSQL -c "DROP DATABASE IF EXISTS openppwr_replaced_$STAMP WITH (FORCE)"
  rm -f state/previous-backup state/previous-compose.yml state/workaround-stamp
  echo "WORKAROUND_PASS"
}
"stage_$1"
```

## Defects of earlier releases, corrected in 1.3.0

Kept for operators who still run 1.1.1 or 1.2.0.

- **1.1.1 and 1.2.0: a dossier cannot be generated while more than one rule is in force.** The freeze of a review compares the number of completed assessments with the number of packaging records, and every rule adds its own assessment. With two or more rules, the demonstration package of four rules included, it answers `READY_FOR_REVIEW_INCOMPLETE`. Open gaps of a withdrawn rule also keep blocking it. There is no workaround that keeps all rules in force. Recorded data, assessments, evidence and the audit chain are not affected, and the Annex VII and Annex VIII documents can still be read for each packaging. To be corrected in 1.3.0.
- **1.2.0: loading the K1 package after packaging has been imported leaves eight rules without a result and blocks the dossier.** Evidence requirements are created only while packaging is imported, for the rules in force at that moment. The rules for Article 5(1), 5(4), 5(5) points (a), (b) and (c), Article 14 (two rules) and Article 16 then have no requirement to attach a file to, stay `UNKNOWN`, and each opens a gap. A review cannot be frozen and a dossier cannot be generated while a gap is open. The same happens when a new version of one of these rules takes effect. Installations that did not load the K1 package are not affected; it is not installed by default. Loading the package before importing packaging avoids the missing requirements, but not the dossier defect named above. The Article 16 rule still cannot be satisfied for packaging with components from more than one supplier.
- **1.2.0: some K1 rules report a wrong result.** (a) Article 5(4) does not know the derogations that Article 70(3) keeps in force, Decision 2001/171/EC for glass and Decision 2009/292/EC for plastic crates and pallets, and reports `FAIL` above 100 mg/kg. (b) Both Article 14 rules ask for evidence when the review recorded that there are no environmental claims. (c) The Article 15(6) and 18(3) rules report `FAIL` when a detail has not been entered, where `UNKNOWN` is right. (d) The Article 15(8) rule does not accept a corrective measure taken before the product first recorded the failure. Check such a result against the text of the Regulation before acting on it.
- **The table "What the product can record and check" in the 1.2.0 release notes is too favourable.** A later review found the errors above in obligations counted as recorded and checked, and duties the register did not list, among them Articles 26 to 28 (re-use systems and refill) and Article 55 (information for end users).
- **1.2.0 with the K1 package: a packaging can pass without evidence of its own.** Evidence is matched by supplier and rule, not by packaging. A file accepted for one packaging also meets the evidence requirement of the Article 5(1), 5(4), 5(5) and 14 rules for another packaging of the same supplier. Check that a `PASS` of these rules rests on a file for that packaging.
- **Up to 1.2.0: a review can be frozen on results that are out of date.** The freeze does not check whether data changed or evidence expired after the assessment. Run the assessment again directly before you freeze a review.
- **1.2.0: registers accept a file that was not checked.** Records of corrective measures, re-use conditions, technical documentation and others check only that the cited file exists. It may be unscanned, infected, rejected, expired or belong to another packaging. Look at the state of the file before you rely on such a record. Downloading an infected file stays blocked.
- **1.2.0: further K1 rules can report a wrong or an incomplete result.** `FAIL` without a recorded breach: Annex VII when an element that does not apply was left empty; Article 15(4) while a re-assessment is still to come; Article 5(1) when the assessment names no file; Article 22(1) when a hand-over was not entered; from 2030, Article 7(1) with small plastic parts and Articles 7(1) and 24(1) for exempted packaging, because an exemption cannot be recorded. `UNKNOWN` that hides a recorded problem: a declaration without a signature when another entry is missing; a late answer to an authority while another request is open; heavy metals far above 100 mg/kg when one of the other values or the glass type is not entered. The Article 16 rule stays `UNKNOWN` for packaging with components of another supplier.
- **Up to 1.2.0, smaller points.** File names inside the dossier ZIP use `_` where the manifest has `/`. An import with tens of thousands of bill-of-materials lines can occupy a request for a minute. An invalid expiry date of a file is answered with 500 instead of a message about the field.

## Limits since 2.1.0, open in 2.3.0

- **Records that wait for an act are not judged.** The eight registers of 2.1.0 store data; no rule reads them. 31 obligations still wait for an act of the Commission. Fields taken from the draft act of Article 44(14) may change.
- **The records of 2.3.0 are statements.** Component separability (Article 6(9)), labels and data carriers (Article 12) and exempted sales areas (Article 29(11)) are stored as stated: no rule reads them, the content of a label is not examined, no component is reclassified and no exemption is decided.
- **Not recorded.** The report layout of the draft of Article 44.
- **Operator records in a dossier.** A review frozen before the upgrade holds none. Personal data of the draft producer particulars and the contact point of a pool are not included, only the names of the filled fields; free text of every register is included as recorded. The dossier PDF draws at most 500 entries per register and cuts a value at 200 characters; `dossier.json` holds all. A dossier that holds such records is in dossier schema 2.1.0; the verifier of 2.1.0 and earlier refuses it (`DOSSIER_SCHEMA_UNSUPPORTED`): verify such a dossier with 2.3.0 or later.
- **A register record added while a review is being frozen refuses that freeze** (`REVIEW_RECORDS_CHANGED`); freeze again.
- **The kinds of CSV files of the registers are titled in English** in every language.
- **The upgrade to 2.3.0 was not rehearsed with backup and rollback**, on a test or a production installation; the migrations from a 2.1.0 schema are covered by a test.
- **The view of the inputs of the registration rules (Article 44) shows the names of the inputs and the reason codes as the API sends them**, in every language.
- **The upgrade was not rehearsed on a production installation.** The upgrade of an installation with TLS written by hand and its rollback were rehearsed on a test installation with demonstration data.
- **The nginx pin of an internal TLS overlay already on a host is not changed by an upgrade**; it is replaced by hand (`deploy/community/docker-compose.internal-tls.yml`).
- The limits of 2.0.0 below apply to 2.3.0 as well.

## Limits of 2.0.0

- **Named staff accounts.** A tenant holds at most 500 active staff accounts; the ceiling protects the installation and is not an editing limit. A staff account uses a bearer credential shown once, not a password. There is no single sign-on and no SCIM provisioning.
- **Supplier surveys.** An answer is a statement of the supplier. It is not evidence, it does not enter an assessment and it changes no result. Export is two routes (JSON and CSV), not one route with a format parameter.
- **Rule input contract.** A rule package may read only the inputs of the contract. An input the product does not compute cannot be introduced by a package; it needs a release of the product. The contract does not state what the regulation requires.
- **API contract gate.** The gate checks the `/v2` routes against the generated document. The gate does not compare the document with the one of the previous release; that comparison is a step of the release review (for 2.1.0 against 2.0.0: 26 operations added, nothing removed or made stricter). The permission of a `/v1` route that is chosen at run time is not read statically (see `docs/api/routes-v1.json`).
- **Background assessment runs.** The assessor and the verifier load the evidence data of the whole tenant for every chunk of 25 packagings. A rule loaded while a run is working may not reach the chunks already done; the run states its basis time. Without the assessor or the verifier a requested run does not complete, and a result the assessor proposed is not valid and is shown nowhere until the verifier confirms it. If the verifier computes a different result from the one proposed, the run ends as `failed` with the code `VERIFICATION_MISMATCH` and the audit event `assessment_run.verification_failed`; nothing the assessor proposed after the difference is valid. Data changed while a run is computed or verified makes the verifier return the chunk to be computed again; data that keeps changing, or an import committed after the run was requested, ends the run as `incomplete`, which blocks the review until a further run. The assessor taken over alone cannot make a false result valid. The verifier taken over alone cannot make a result valid that the assessor did not propose, and cannot leave an older result standing as current against a proposal it rejects: the database marks the pair as out of date, the mark blocks readiness and the review until a run computes the pair again, confirmations and changes of gaps go through checking functions of the database, the database refuses a review while a rule in force has a FAIL, an UNKNOWN, an out-of-date result or an open gap, and a dossier is built only from a review equal to what the database recorded at the freeze. What a taken-over verifier can still do: reject correct results and so keep reviews blocked; refuse freezes and end runs as failed or incomplete; write wrong totals of processed pairs, wrong lists of out-of-date subjects, wrong error codes and wrong events about the end of a run or a freeze; write its own text into the history of a gap when it changes that gap for a reason the database accepts, or when it creates a gap for a failed check; list a review of its own for which no dossier can be built, or whose generator version is wrong. While a rule about a producer or a plant is in force, a review needs an assessment run over the whole tenant (full or incremental, not limited to some rules or packagings) that was requested after the last change of the data and after the rule was loaded; the database refuses the review without it, and a result of a producer or a plant and year that has ended stops blocking only after such a run. A change that was made in a transaction opened before an assessment and committed after it can leave the older result shown as current on the screen and in readiness until the next run; a freeze recomputes and refuses it, a taken-over verifier that hits this window can freeze it. The database marks a result as out of date when data change, not when time alone passes. The two services share no database password, no volume and no secret. Residual risk, accepted by the owner of the project (AR-AI-19): whoever takes over the verifier service alone can read the data of the companies, keep reviews blocked, falsify counters and messages, add text to the history of gaps, and freeze a review with a PASS that was true on the day of the assessment and is out of date by the passage of time at the moment of the freeze (for example an expired mandate); the dossier states the date of the assessment. Whoever takes over the assessor alone can read the data of the companies and stop assessments. Whoever takes over both services, or the whole server, can change results. The reviews of this release were carried out by AI agents, not by people.
- **Import and export of exchange files.** The identifiers of operators and evidence files in a register file must exist in the target tenant. An export carries the current rows only, not the history of replaced rows, and does not restore the old packaging fields. Import trims spaces at the edge of a cell.
- **Rehearsal of the upgrade.** The reference database of 1.4.0 holds one demonstration journey; many register tables of 1.4.0 are empty in it. The rehearsal ran on a Docker Desktop host without the virus scanner and without TLS sidecars. The read of free disk space on a native Debian Docker directory was not exercised. The last rehearsal of the upgrade from 1.4.0 and of the rollback ran on a release candidate with the schema at migration 118; the released schema (119) was not rehearsed on a 1.4.0 installation. Take the backup before the upgrade and check it. Also no upgrade from 1.0.0 or 1.3.0 through 1.4.0 was rehearsed on it.
- **Demonstration reset and survey templates.** The reset removes survey requests, their rounds and answers (they follow the suppliers) and keeps survey templates and their questions: a published template is immutable by design and the reset does not bypass that guard.
- **A large dossier.** A dossier of schema 2 lists every result and gap. The whole build (reading the frozen review, the check of the review against the record the database made at the freeze, the canonical JSON, the PDF, the hashes, the archive and the check of the archive) runs in a child process of the API with its own memory limit (heap 640 MB), no environment and no database address, and a time limit of 300 s; it reads the review and the evidence from files and writes the four files itself, so the API never holds them. The review and the evidence it quotes share one budget of 150 million bytes: a request above it is refused before anything is started, 413 `DOSSIER_INPUT_TOO_LARGE`, and a build that outgrows its process is ended with 413 `DOSSIER_PDF_TOO_LARGE` while the API goes on answering (measured in a container with a limit: the child was killed at the limit, the next request was built). The JSON of the review is the way out in both cases. The API container has 2 GB (`docker-compose.yml`); measured in such a container, a review of 500 packagings judged by 128 rules, with 600 bytes of recorded inputs per result (63 million characters), is built in 10 to 13 s at a container peak of 1.1 GB, and with 80 MB of evidence in 16 s at 1.1 GB; a review of 1000 packagings with the same rules (125 million characters) is refused by the size. With a container limit of 1 GB the same review of 500 packagings alone is built (peak 0.83 GB), and one with 80 MB of evidence is not: its process is killed and the request ends with 413. **One dossier is built at a time in a process.** The build of a large review holds up to about 1.1 GB, which is why a second one beside it is not started: a request that arrives while another is being built, of the same organisation or of another, is answered 429 `DOSSIER_BUSY` with `Retry-After: 60`, and the caller asks again (a build takes seconds to a few minutes). An installation with several organisations that freeze and ask for dossiers at the same time sees such answers; it is not a queue. The longest stop of the other requests of the API during a build, a light request every 50 ms, was 0.07 s at 200 and 500 packagings and 0.20 s at 1000 packagings with the whole path through the HTTP entry (the review read from the database, the annex documents of Annex VII and VIII drawn in the thread of the request, two per packaging; 3 rules), and 0.06 to 0.17 s in the container with 128 rules. A frozen review of schema 1 (before 2.0.0) has no record of the freeze: its dossier is built as before and carries no link to the rows the review was made from.
- **Recycled-content shortfall of an ended year (Article 7, from 2031).** The rule judges every ended year, not only the latest one. A shortfall of an ended year stays `FAIL` in later reviews, because past production cannot be changed, and in this release such a result holds back every later review of the installation. The earliest effect is in 2031. 2.0.0 has no way to close such a year. The development line after 2.0.0 records it as a stated infringement (`/v2/recorded-infringements`): the result stays `FAIL`, the dossier shows it openly and the review can be completed. The record cannot be withdrawn; a later record of the same plant, year and rule replaces it, and it ends when the recorded figures or the rule version change.
- **The field for a recycled share in a remediation exists only for rules of format 1.** A rule of format 2 reads the recycled share from the bill of materials, so the screen offers no field to type a share into; the cause is corrected in the materials (Data exchange, Update master data), and the packaging editor is told that it cannot save the decision under Article 15(4). The field remains for the two demonstration rules of format 1 (`OPENPPWR-DEMO-RC` and `DEMO-RECYCLED-CONSISTENCY`) and writes the old recycled-content value of the packaging.
