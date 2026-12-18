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

## After 1.0.0

Work in the source tree past the released version. **None of this is a released version, and no release
after 1.0.0 has been scheduled** — the numbering below names the work, not a shipping commitment.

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
