# OpenPPWR Community roadmap

Status: public roadmap; dates and priorities may change. This is not a commercial commitment.

## 1.0.0 — released 2026-08-02

Apache-2.0, `https://github.com/open-ppwr/openppwr`, annotated tag `v1.0.0`, image
`ghcr.io/open-ppwr/openppwr:1.0.0` (`linux/amd64`). What that release contains:

- Complete synthetic ACME packaging-to-dossier workflow through real API, PostgreSQL, RLS, evidence jobs, assessment, remediation and audit verification.
- Reproducible EN, PL and DE browser journeys.
- Apache-2.0 Community export, immutable release container, dual SBOMs, security scans and self-hosted documentation.
- Human security review completed internally. The Polish product review and the German regulatory-wording
  review were **not** completed before publication; that is stated in `docs/release/KNOWN_LIMITATIONS.md`
  rather than implied here, and the German regulatory marker remains in the product and in every German
  dossier.

This section used to describe those reviews as happening "before publication", in the present tense, for
six weeks after publication had happened. It is corrected rather than deleted, because what a roadmap
claimed about a shipped release is part of the record.

## 1.1.1 — released 2026-12-18

Apache-2.0, annotated tag `v1.1.1`, images `ghcr.io/open-ppwr/openppwr:1.1.1` and
`docker.io/openppwr/openppwr:1.1.1` (`linux/amd64`, identical digest in both registries), migration level
`044`. 1.1.0 was prepared on 2026-11-27 and never published, so 1.1.1 is the first public release after
1.0.0 and carries both.

What it changes for a reader of this roadmap:

- **A fresh installation no longer carries a rule with no basis in the Regulation.** Up to 1.1.0 every new
  deployment received a single 30 % recycled-content threshold applied to every packaging type, effective
  2025-01-01, as the only rule in force — so every verdict a new deployment produced rested on a rule the
  Regulation does not contain. Article 7(1) sets different percentages per plastic part type and applies
  from 1 January 2030, or three years after the implementing act of Article 7(8). Bootstrap no longer
  installs it and migration 044 withdraws it where it already exists.
- **An assessment with no rule in force now answers `200` with `status: "NO_RULES_IN_FORCE"`** instead of
  `409`. A deployment that has loaded no rule package is a normal state, not an error.
- The everything-else sections below describe the work that 1.1.0 and 1.1.1 delivered.

One limitation is recorded rather than implied: the release workflow run for `v1.1.1` is red because the
evidence job received empty inputs from a mis-wired job output. The image, its signature, its attestations
and the digest parity between both registries were verified independently; the wiring is fixed in the source
and takes effect with the next tagged release. See `docs/release/KNOWN_LIMITATIONS.md`.

## After 1.0.0 — delivered in 1.1.0 and 1.1.1

Work that moved past the 1.0.0 release and is now released. This section described it in the future tense
for four months after it had shipped; the correction is kept visible rather than silently rewritten,
because what a roadmap claimed about shipped work is part of the record.

- **Multiple rules evaluated together.** The released engine applied one rule per assessment. The source
  applies every rule in force, resolves collisions deterministically, and reports which rule produced each
  verdict.
- **Rule packages as data.** A signed, versioned package format with a mandatory article reference for each
  rule, loadable into a running deployment without changing code, and withdrawable. Expiry of a maintenance
  window disables nothing: the last package a deployment received keeps evaluating, and the date is
  reported. A demonstration package ships in `docs/examples/`, with every threshold marked as fictional or
  as an engineering value — it exists to show the mechanism, and must not be cited as a legal limit.
- **A packaging data model the rules can actually read.** Mass and units with a real mass balance,
  packaging hierarchy with volumes, dimensions and empty space, polymer identification and recycled
  content, each with the provenance of the declaration. Missing data produces `UNKNOWN` and a gap, never a
  pass.

## Standing Community priorities

- Improve installation ergonomics and supported deployment profiles.
- Expand accessibility, localization quality and operator diagnostics.
- Harden upgrade, backup and restore automation through more independent environments.
- Evolve public API/SDK contracts from demonstrated Community consumers.

## Separate commercial scopes

Managed Cloud operations, production ERP/SAP connector implementations, maintained commercial Regulatory content and Enterprise identity/operations modules remain separate offerings. Community remains a useful end-to-end product, not an intentionally crippled shell.
