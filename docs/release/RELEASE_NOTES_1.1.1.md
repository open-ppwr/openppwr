# Release notes — 1.1.1

**Prepared 2026-12-18. Not yet published.** This file describes the release as it will be once the owner approves publication.

| | |
|---|---|
| Version | `1.1.1` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `044` (one table added; no existing table changed) |
| Tag | `v1.1.1`, annotated |
| Repository | <https://github.com/open-ppwr/openppwr> |
| Image | `ghcr.io/open-ppwr/openppwr:1.1.1` |
| Previous public release | `1.0.0`. Version `1.1.0` was used on one private instance and was never published; this release contains it |

## Why this release exists

Up to 1.1.0, installing OpenPPWR also installed one rule, `OPENPPWR-DEMO-RC`: a 30 % recycled-content threshold for every packaging type.
That is not what Regulation (EU) 2025/40 says (Article 7(1): different percentages per plastic part type, from 1 January 2030 or three
years after the Article 7(8) act). A new deployment therefore showed "compliant" and "non-compliant" results that rested on a rule with no
legal basis. 1.1.1 removes the rule and says plainly when there is none.

## What changes for you

- A new installation holds **no rule**. Assessing returns `200` with `status: "NO_RULES_IN_FORCE"`; nothing is evaluated, nothing is stored.
  Load a rule package to assess. The example package `docs/examples/demonstration-rule-package.json` is a demonstration and requires legal review. No lawyer or regulator has reviewed the Article references or the Polish and German texts; the product states this on screen.
- An existing deployment that still has the unchanged bootstrap rule has it withdrawn by migration 044; edited or approved rules are left alone.
  Past results are not altered.
- The workbench says, on the assessment and dossier screens and in three languages, that results are not a legal assessment, and how many
  rules are in force and of which status. Result labels no longer say "compliant".
- API contract: the `409` for "no rule" became `200` with a status field; the response fields are listed in the upgrade notes.

Everything from 1.1.0 is included: rule packages, packaging mass and composition, polymer and recycled-share, the optional internal TLS overlay,
the database-pool fix and the dependency updates. The upgrade notes list what each of them means for an operator.

## What OpenPPWR does not do

It is a readiness workbench. It does not produce the technical documentation of Annex VII, the EU declaration of conformity of Annex VIII,
the labels of Article 12, extended-producer-responsibility registrations or reports, or BDO filings. It does not certify, and its results are
not a legal assessment. No third-party security assessment and no external penetration test has been carried out. See
`docs/release/KNOWN_LIMITATIONS.md`.

## Upgrade

Read `docs/release/UPGRADE_NOTES_1.1.1.md`, take a backup first, and use `openppwr-installer upgrade`.
