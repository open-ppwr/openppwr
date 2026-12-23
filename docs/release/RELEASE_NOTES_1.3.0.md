# Release notes — 1.3.0

**Published 2026-12-23.**

| | |
|---|---|
| Version | `1.3.0` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `089` (`064` to `089` are new) |
| Tag | `v1.3.0`, annotated |
| Repository | <https://github.com/open-ppwr/openppwr> |
| Image | `ghcr.io/open-ppwr/openppwr:1.3.0` |
| Previous public release | `1.2.0` |

## Why this release exists

Two reasons. 1.1.1 and 1.2.0 could not generate a dossier while more than one rule was in force, and several rules of the K1 package
reported a wrong result. And the register of obligations behind 1.2.0 was too coarse: it joined several duties into one line and left some out.

It is a strong baseline to build on. It is not a guarantee of compliance. No lawyer has reviewed the rules or the Polish and German texts.

## Corrected

- **A dossier can be generated with any number of rules in force.** Every packaging needs a current result for every rule in force, none of
  them `FAIL` or `UNKNOWN`. A refusal lists what is missing. Results of withdrawn rules stay visible and are marked as historical.
- **A review cannot be frozen on results that were calculated from data changed since.**
- **Loading a rule package after packaging was imported creates the missing evidence requirements.**
- **A record cites only a usable file of its own packaging or operator.** Until 1.2.0 a register accepted any stored file, also one that was
  not scanned, infected, rejected, expired or belonged to another packaging.
- **Rule results.** Article 5(4) knows the derogations for glass (Decision 2001/171/EC) and for plastic crates and pallets (Decision
  2009/292/EC). The rules of Articles 14, 15(4), 15(6), 15(8), 18(3), Annex VII and 7(5)(b) no longer report a failure that no record supports.

## New

- **Duties the product did not record before:** quantities per Member State and producer registers (Articles 44 to 47), information for end
  users (Article 55), re-use systems (Articles 26 and 27), refill and take-away duties of premises (Articles 28, 32 and 33), packaging
  minimisation (Article 10), empty space in sales packaging (Article 24(4)), sector exemptions, and the duties of importers, distributors and
  authorised representatives that follow from their own role.
- **Results you can act on.** The screen shows which rule did not pass, why, and opens the register where the missing entry belongs.
- **Documents.** The declaration of conformity and the technical documentation can be downloaded as PDF and are part of the dossier.
- **Work at scale.** CSV import with a preview, export, and an update of existing packaging that shows every change before it is saved.
- **Supplier accounts.** A tenant administrator can give a supplier access to its own evidence requests. The product sends no e-mail.

## What the product can record and check

The register now has one entry per duty, and a duty counts as covered only when data, API, screen and test exist and a rule checks it, or the
register states why the text gives no basis for a rule (`docs/regulatory/PPWR_COVERAGE.md`).

| | |
|---|---|
| Covered, of the duties that can be checked today | 73 of 73 |
| Covered, including the duties that wait for a Commission act | 73 of 104 |

These numbers cannot be compared with the table of 1.2.0, which used a coarser unit and was too favourable. They describe the product, not its
user. Some covered duties rest on a statement of the operator that the product does not verify.

## What OpenPPWR does not do

It does not certify, does not carry out a conformity assessment and is not legal advice. It does not register producers, does not file reports
and does not produce the labels of Article 12. The annual statement of quantities is a working format: the act of Article 44(14) is not adopted
and national registers keep their own formats. No third-party security assessment and no external penetration test has been carried out. See
`docs/release/KNOWN_LIMITATIONS.md`.
