# OpenPPWR

OpenPPWR Community is an open-core, self-hosted platform under active development for structuring packaging data, evidence, assessments, remediation and review dossiers.

Current status: Community 2.0.0 under Apache-2.0; the previous public release is 1.4.0. From 2.0.0 only 2.x receives fixes, security fixes included; 1.x receives none (`SECURITY.md`). A transactional ACME reference E2E covers import, evidence, assessment, gaps, reassessment, frozen JSON/PDF/ZIP dossiers and audit verification in EN, PL and DE. The release gates are automated; the human security review recorded for this project covers version 1.0.0 only and was internal rather than third-party, so 1.1.1, 1.2.0 and 1.3.0 have had no human security review; legal and German regulatory review remain outstanding with the risk accepted and disclosed in the product itself. What is and is not supported is stated in [known limitations](docs/release/KNOWN_LIMITATIONS.md), and the gates a release must pass in [release gates](docs/release/RELEASE_GATES.md).

OpenPPWR supports PPWR readiness and packaging compliance processes. It does not certify or guarantee legal compliance.

## What OpenPPWR does not do

Since 1.1.1 a new installation holds **no rule at all**. The 30 % recycled-content rule that earlier versions installed
at bootstrap had no basis in Regulation (EU) 2025/40 (Article 7(1) sets different percentages by plastic part type and
from 2030), so a new deployment reports "no rules in force" and nothing is assessed until an operator loads a rule
package. The package shipped under `docs/examples/` is a demonstration: it requires legal review before any use beyond
showing how the mechanism works.

Results compare data entered in OpenPPWR with the rules loaded in that deployment. They are not a legal assessment and
not a declaration of conformity. OpenPPWR does **not**:

- judge whether the technical documentation of Annex VII or the EU declaration of conformity of Annex VIII is right: since 1.2.0 it
  assembles both from what you record and names what is missing, and the declaration remains yours;
- generate, verify or print the labels of Article 12, or any harmonised label;
- register producers, report to or file with any extended-producer-responsibility scheme, or interface with BDO or any national register;
- verify supplier declarations beyond recording that a document was reviewed;
- replace legal advice, a conformity assessment, or a notified body.

## Tenancy

**OpenPPWR Community supports one tenant per deployment.**

The application data model is tenant-aware and uses verified PostgreSQL RLS/FORCE RLS. Multi-tenant deployment orchestration is not included in the Community.

Run one deployment per organization. The installer enforces this — bootstrap refuses a second tenant, and the worker refuses to start against a database holding more than one — because a single worker processes only its own tenant's evidence, so any additional tenant's uploads would never be scanned. Rationale and evidence: [tenancy model](docs/architecture/TENANCY_MODEL.md).

## Baseline commands

```powershell
npm ci
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run test:e2e
npm run i18n:gate
npm run build
```

## Reproduce complete Community workflow

Prerequisites: Node.js 20+ (release gates use Node.js 24), npm 11 and enough local disk for disposable PostgreSQL test clusters. Then run:

```powershell
npm ci
npm run test:e2e
```

This starts clean PostgreSQL databases and executes real HTTP workflows for fictional ACME tenants: invalid and idempotent CSV/JSON imports, persisted packaging/BOM/supplier data, versioned demonstration rules, quarantined evidence and durable scan jobs, review authorization, four assessment outcomes, gap remediation and reassessment, frozen review snapshot, JSON/PDF/ZIP/SHA-256 dossier artifacts, audit reconstruction, RLS isolation, and EN/PL/DE browser journeys. No manual SQL or customer data is used. See [reference E2E](docs/testing/REFERENCE_E2E.md), [architecture](docs/architecture/ARCHITECTURE.md), [security model](docs/security/SECURITY_REQUIREMENTS.md), [self-hosted installation](docs/deployment/SELF_HOSTED_INSTALL.md), and [known limitations](docs/release/KNOWN_LIMITATIONS.md).

## Safety and licensing

All committed demonstrations will use independently generated fictional ACME data. Customer and production data are prohibited.

Attentus-owned OpenPPWR Community source, public documentation, examples and
synthetic ACME assets are licensed under Apache License 2.0. Third-party
components keep their own licenses; the image's notices are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Since 2026-08-02 the source is public at <https://github.com/open-ppwr/openppwr> and the image is published
as `ghcr.io/open-ppwr/openppwr` (`linux/amd64`; tags are listed with the releases). A Docker Hub mirror exists
but its availability is not guaranteed; see [known limitations](docs/release/KNOWN_LIMITATIONS.md). No package
has been published to npm. OpenPPWR supports packaging-readiness work; it does not certify, and it does not
assess legal compliance (see "What OpenPPWR does not do" below).
