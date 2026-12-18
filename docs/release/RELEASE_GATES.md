# Release Gates

**Status, 2026-08-29: Community `1.0.0` was publicly released on 2026-08-02** under Apache-2.0 at
`https://github.com/open-ppwr/openppwr`, annotated tag `v1.0.0`, image
`ghcr.io/open-ppwr/openppwr:1.0.0` pulling anonymously. The gates below describe what a release must
pass; how `1.0.0` actually passed them — including the two that were not passed but risk-accepted — is
recorded in [How 1.0.0 cleared the hard gate](#how-100-cleared-the-public-release-hard-gate) at the end
of this file.

## First baseline

- New history, explicit allowlist, no customer/secret/private content, build/tests/scans pass, private push only. DONE at commit recorded in project status.

## Community release candidate

- Clean install and repeatable ACME E2E.
- Real DB/API/transactions; tenant/RLS/auth tests.
- Four assessment outcomes, gaps/remediation/reassessment, ready-for-review.
- Deterministic PL/EN/DE PDF/ZIP/JSON dossier and checksum manifest.
- Audit verification, backup/restore, upgrade/rollback.
- Dependency/SAST/secret/container scans, SBOM and provenance evidence.
- Documentation/feature status accurate; support/security disclosure prepared.
- License and German regulatory review status explicit.

Supply-chain validation commands:

```powershell
npm run release:image:validate
npm run release:image:gate
```

First command validates pinned workflow, exact `1.0.0` metadata, non-root digest-pinned image, scans, dual SBOMs, attestations, signing guard and `latest` rejection. Second requires Docker, Grype, Syft, Trivy and Cosign; missing tools or findings fail gate. Runtime output under `artifacts/supply-chain` is evidence only after command exits zero.

## Public release hard gate

Explicit owner approval required before GitHub push/visibility, npm or GHCR publication, Wiki publication, DNS/deployment or announcement. Legal approval required before final license.

## How 1.0.0 cleared the public release hard gate

| Gate | Outcome for `1.0.0` |
|---|---|
| Owner publication approval | **GIVEN 2026-08-02**, covering GitHub, GHCR and the Docker Hub mirror |
| Human security review | **CLOSED.** The product owner reviewed the shipped revision, independent of the authorship of the controls but **not** of the organisation. No third-party assessment and no penetration test was performed, and none is claimed. An earlier review exists against `0.2.0-beta.1` and does not bind this release |
| Legal approval of the licence and the privacy, cookie and imprint text | **NOT OBTAINED.** A reviewer is named and no review was performed. The owner recorded a decision to publish with the shortfall disclosed, and the affected pages carry a visible notice saying the text has not been reviewed by a lawyer. The licence shipped is Apache-2.0. This gate is open, not passed |
| German regulatory review | **NOT OBTAINED.** No qualified reviewer is named. The owner recorded a decision to publish with the shortfall disclosed; the German wording carries an internal-preview annotation and every German dossier carries its review marker. Open, not passed |
| Polish product wording review | **UNOWNED.** Neither reviewed nor waived |
| npm publication | Out of scope — every workspace manifest is `private: true` |
| Docker Hub mirror parity | **UNRESOLVED.** An anonymous pull of `docker.io/openppwr/openppwr:1.0.0` on the day of release failed, and digest parity between the two registries has not been established since. `ghcr.io/open-ppwr/openppwr:1.0.0` is the reference confirmed to pull anonymously |

A decision to publish is not a gate passing. Two of the gates above were cleared by an owner decision to
publish with the shortfall disclosed on the product's own pages, and both remain open.

_Verified 2026-08-29 against `package.json` and the repository history. Publication state confirmed from
2026-08-02 evidence; not re-verified online._
