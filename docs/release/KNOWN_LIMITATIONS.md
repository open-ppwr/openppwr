# Known limitations — 1.4.0

- **`rollback` fails in 1.3.0 and 1.4.0 and leaves the application stopped.** Do not run it; the backups are intact and a tested procedure takes its place: see [Rolling back an upgrade fails in 1.3.0 and 1.4.0](#rolling-back-an-upgrade-fails-in-130-and-140).
- **A response one ordinary day after the due day of a 10-day period stays `UNKNOWN`, and one after a moved period can be a `FAIL`.** Articles 15(10), 17(2)(d) and 18(8): the product holds no calendar of public holidays and no field in which the operator states that the due day was one. An answer given up to the next working day after the due day gives `UNKNOWN`, later gives `FAIL`; an answer the day after an ordinary due day therefore cannot be explained away, and an answer after a period that a holiday would have moved is a `FAIL`. Whether Regulation (EEC, Euratom) No 1182/71 applies is a question for a lawyer.
- **A statement that a duty was not met can stay `UNKNOWN` in two places.** Article 14: a claim stated as not going beyond the legal minimum, without a file or a review. Article 10, from 2030: a stated missing examination of possible reductions, or a mere change of material. The entry is visible in the register; no rule reports it as `FAIL`.
- **The rule of Article 18(7) answers `PASS`, not `NOT_APPLICABLE`, once the retention period has ended.**
- **The whole K1 package on many packagings takes time.** Measured on a workstation: 200 packagings with all rules, about two minutes for an assessment and twenty seconds for a freeze; 1 000 packagings with four rules, under half a minute and under ten seconds. At most three assessments or freezes of a tenant are accepted at once; the next is answered with 429 and `Retry-After`.
- **A review can be frozen only when no rule in force is `UNKNOWN`.** With the whole K1 package loaded this needs a record for every rule that applies. Load the rules that concern you.
- **No rule is installed by default (since 1.1.1).** A new installation assesses nothing and says so (`NO_RULES_IN_FORCE`). Results exist only once an operator loads a rule package, and a loaded package is only as good as its legal review. The shipped example package is a demonstration, carries the marker "requires legal review" on every rule, and has had no legal review. One rule in it (`DEMO-MASS-BALANCE`) cites Article 15 only as the place of the documentation duty; no Article of the Regulation sets a mass-balance tolerance, and its value is not a legal limit.
- **Results are not a legal assessment or a declaration of conformity.** They compare entered data with loaded rules. OpenPPWR assembles the technical documentation of Annex VII and the EU declaration of conformity of Annex VIII from recorded data and does not judge whether they are right. It does not produce the labels of Article 12, does not register producers and does not file extended-producer-responsibility reports or BDO filings; the annual statement of quantities is a working format, and does not verify supplier statements beyond recording that a document was reviewed.
- **No legal review of the Article references or of the Polish and German texts.** The Article references of the demonstration package and of the K1 rule package, and the Polish and German wording of the product, have not been reviewed by a lawyer or a regulator. Every K1 rule is a draft and the package is not installed by default. The product says so on the assessment and dossier screens. The owner accepted this risk for 1.4.0; the acceptance ends with the next release that changes the rules, at the first commercial agreement on OpenPPWR, or when a legal review answers, whichever is earlier.
- **Dossier after an upgrade from 1.0.0 still lists the withdrawn rule, without a warning.** A tenant that finished its remediation under the retired demonstration rule can still freeze a review and generate a dossier after the upgrade. The dossier lists `OPENPPWR-DEMO-RC` with the status `withdrawn` and its earlier assessments, and carries no separate warning that the rule was withdrawn as unfounded. Measured in `apps/api/test/upgrade-from-1-0-0.integration.test.mjs`; described in `UPGRADE_NOTES_1.1.1.md`. A warning in the dossier is planned. Until then, regenerate nothing from work done under the retired rule and treat such a dossier as not valid.
- Release facts below that say "1.0.0" describe the first public release; the Docker Hub mirror remark still applies to every tag.

- Released publicly on 2026-08-02 under Apache-2.0: `https://github.com/open-ppwr/openppwr`, annotated
  tag `v1.0.0`, image `ghcr.io/open-ppwr/openppwr:1.0.0`. `linux/amd64` only.
- **The Docker Hub mirror `docker.io/openppwr/openppwr:1.0.0` may not be pullable.** An anonymous check
  on the day of release could not pull it, and no anonymous evidence since then establishes that it can
  be. `ghcr.io/open-ppwr/openppwr:1.0.0` is the reference that was confirmed to work anonymously; use it
  if the mirror refuses.
- **The human security review described next was performed on the 1.0.0 revision and does not cover 1.1.1, 1.2.0, 1.3.0 or 1.4.0.** They were gated by automated security gates and, for 1.3.0 and 1.4.0, by adversarial reviews carried out by AI agents that had not written the code; no human security review of their changes has been carried out. The 1.0.0 review: a human security review binds that release, and its independence is narrower than the phrase usually implies.** It was performed on the revision this release ships, by a reviewer who wrote none of the code, schema or gates under review, working through the judgement-required areas with six of the fifteen adversarial attempts executed in front of them rather than read about. That reviewer owns the product: independent of the authorship, **not** independent of the organisation. **No third-party security assessment and no external penetration test has been carried out**, and none is claimed. An earlier review exists against `0.2.0-beta.1`; it does not bind this release, and is not being counted twice.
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
- **Correction.** A corrected `restore` and `rollback` are planned for 2.0.0.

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
