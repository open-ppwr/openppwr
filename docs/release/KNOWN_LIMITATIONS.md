# Known limitations — 1.2.0

- **No rule is installed by default (since 1.1.1).** A new installation assesses nothing and says so (`NO_RULES_IN_FORCE`). Results exist only once an operator loads a rule package, and a loaded package is only as good as its legal review. The shipped example package is a demonstration, carries the marker "requires legal review" on every rule, and has had no legal review. One rule in it (`DEMO-MASS-BALANCE`) cites Article 15 only as the place of the documentation duty; no Article of the Regulation sets a mass-balance tolerance, and its value is not a legal limit.
- **Results are not a legal assessment or a declaration of conformity.** They compare entered data with loaded rules. OpenPPWR assembles the technical documentation of Annex VII and the EU declaration of conformity of Annex VIII from recorded data and does not judge whether they are right. It does not produce the labels of Article 12, extended-producer-responsibility registrations or reports, or BDO filings, and does not verify supplier statements beyond recording that a document was reviewed.
- **No legal review of the Article references or of the Polish and German texts.** The Article references of the demonstration package and of the K1 rule package (35 rule versions, new in 1.2.0), and the Polish and German wording of the product, have not been reviewed by a lawyer or a regulator. Every K1 rule is a draft and the package is not installed by default. The product says so on the assessment and dossier screens. The owner accepted this risk for 1.2.0; the acceptance ends with the next release that changes the rules, at the first commercial agreement on OpenPPWR, or when a legal review answers, whichever is earlier.
- **Dossier after an upgrade from 1.0.0 still lists the withdrawn rule, without a warning.** A tenant that finished its remediation under the retired demonstration rule can still freeze a review and generate a dossier after the upgrade. The dossier lists `OPENPPWR-DEMO-RC` with the status `withdrawn` and its earlier assessments, and carries no separate warning that the rule was withdrawn as unfounded. Measured in `apps/api/test/upgrade-from-1-0-0.integration.test.mjs`; described in `UPGRADE_NOTES_1.1.1.md`. A warning in the dossier is planned. Until then, regenerate nothing from work done under the retired rule and treat such a dossier as not valid.
- Release facts below that say "1.0.0" describe the first public release; the Docker Hub mirror remark still applies to every tag.

- Released publicly on 2026-08-02 under Apache-2.0: `https://github.com/open-ppwr/openppwr`, annotated
  tag `v1.0.0`, image `ghcr.io/open-ppwr/openppwr:1.0.0`. `linux/amd64` only.
- **The Docker Hub mirror `docker.io/openppwr/openppwr:1.0.0` may not be pullable.** An anonymous check
  on the day of release could not pull it, and no anonymous evidence since then establishes that it can
  be. `ghcr.io/open-ppwr/openppwr:1.0.0` is the reference that was confirmed to work anonymously; use it
  if the mirror refuses.
- **The human security review described next was performed on the 1.0.0 revision and does not cover 1.1.1 or 1.2.0.** Both were gated by automated security gates; no human security review of their changes has been carried out. The 1.0.0 review: a human security review binds that release, and its independence is narrower than the phrase usually implies.** It was performed on the revision this release ships, by a reviewer who wrote none of the code, schema or gates under review, working through the judgement-required areas with six of the fifteen adversarial attempts executed in front of them rather than read about. That reviewer owns the product: independent of the authorship, **not** independent of the organisation. **No third-party security assessment and no external penetration test has been carried out**, and none is claimed. An earlier review exists against `0.2.0-beta.1`; it does not bind this release, and is not being counted twice.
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
  remains open, and remains the point of the exercise.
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
