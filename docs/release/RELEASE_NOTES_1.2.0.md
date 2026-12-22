# Release notes — 1.2.0

**Published 2026-12-22.**

| | |
|---|---|
| Version | `1.2.0` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `063` (`045` to `063` are new) |
| Tag | `v1.2.0`, annotated |
| Repository | <https://github.com/open-ppwr/openppwr> |
| Image | `ghcr.io/open-ppwr/openppwr:1.2.0` |
| Previous public release | `1.1.1` |

## Why this release exists

Until 1.1.1 OpenPPWR held packaging data and evidence, and had no place for most of what Regulation (EU) 2025/40 asks of manufacturers,
importers, distributors and authorised representatives. 1.2.0 adds those records, screens to enter them and example rules that check them.
It is a strong baseline to build on. It is not a guarantee of compliance.

## What the product can record and check

The project keeps a register of 34 obligations and a gate that measures it against the code
(`scripts/validation/ppwr-coverage-gate.mjs`).

| Status | Number | Meaning |
|---|---|---|
| Recorded and checked | 17 | The product records what the Article asks for, and draft rules check the record |
| Partly | 3 | Articles 7, 11 and 24: the method or threshold is still to be set by the Commission |
| Waiting for a Commission act | 8 | Nothing can be checked before the act exists |
| Out of scope for software | 6 | Duties of Member States, warehouses or marketplaces |

This describes the product, not its user, and it does not say that the requirements are met. Every rule in the K1 package is a draft, and no lawyer has reviewed the rules or the
Polish and German texts.

## What changes for you

- **New registers**, through the API and on screen in English, Polish and German: operators, roles and mandates; markets; identification;
  heavy metals and PFAS; environmental claims; technical documentation and the EU declaration of conformity; corrective measures and
  notifications; authority requests; importer and distributor verifications; changes; custody; reuse; substances of concern; packaging
  formats of Annex V with national derogations. An entry is corrected by a new entry and is never edited.
- **The K1 example rule package**, with rules for Articles 5, 7, 11, 14 to 19, 21, 22, 24 and 25. It is not installed by default.
- **One principle for every rule:** a missing record gives `UNKNOWN`. `FAIL` needs a recorded fact or a date that has passed.
- **One result per packaging**, also when it is sold in several Member States. A rule applies when any of the markets is in its scope.
- **German wording** follows the official German text of the Regulation.
- **Express 5.3** serves the API. Request and response formats do not change.

## What OpenPPWR does not do

It does not certify, does not carry out a conformity assessment and is not legal advice. It assembles the technical documentation and the
declaration of conformity from what you record and does not judge whether they are right. It does not register producers, does not file
reports and does not produce the labels of Article 12. No third-party security assessment and no external penetration test has been
carried out. See `docs/release/KNOWN_LIMITATIONS.md`.

## Known limitations of this release

Added on 2026-12-22, after publication:

- **1.1.1 and 1.2.0: a dossier cannot be generated while more than one rule is in force.** The freeze of a review compares the number of completed assessments with the number of packaging records, and every rule adds its own assessment. With two or more rules, the demonstration package of four rules included, it answers `READY_FOR_REVIEW_INCOMPLETE`. Open gaps of a withdrawn rule also keep blocking it. There is no workaround that keeps all rules in force. Recorded data, assessments, evidence and the audit chain are not affected, and the Annex VII and Annex VIII documents can still be read for each packaging. To be corrected in 1.3.0.
- **1.2.0: loading the K1 package after packaging has been imported leaves eight rules without a result and blocks the dossier.** Evidence requirements are created only while packaging is imported, for the rules in force at that moment. The rules for Article 5(1), 5(4), 5(5) points (a), (b) and (c), Article 14 (two rules) and Article 16 then have no requirement to attach a file to, stay `UNKNOWN`, and each opens a gap. A review cannot be frozen and a dossier cannot be generated while a gap is open. The same happens when a new version of one of these rules takes effect. Installations that did not load the K1 package are not affected; it is not installed by default. Loading the package before importing packaging avoids the missing requirements, but not the dossier defect named above. The Article 16 rule still cannot be satisfied for packaging with components from more than one supplier.
- **1.2.0: some K1 rules report a wrong result.** (a) Article 5(4) does not know the derogations that Article 70(3) keeps in force, Decision 2001/171/EC for glass and Decision 2009/292/EC for plastic crates and pallets, and reports `FAIL` above 100 mg/kg. (b) Both Article 14 rules ask for evidence when the review recorded that there are no environmental claims. (c) The Article 15(6) and 18(3) rules report `FAIL` when a detail has not been entered, where `UNKNOWN` is right. (d) The Article 15(8) rule does not accept a corrective measure taken before the product first recorded the failure. Check such a result against the text of the Regulation before acting on it.
- **The table "What the product can record and check" in the 1.2.0 release notes is too favourable.** A later review found the errors above in obligations counted as recorded and checked, and duties the register did not list, among them Articles 26 to 28 (re-use systems and refill) and Article 55 (information for end users).
- These points are to be corrected in 1.3.0.

Known at publication:

- The demonstration reset leaves re-use systems and micro-enterprise statements in place.
- The statement on what a mandate leaves out cannot be corrected for the same start date; record a mandate with a later one.
- The date on which a distributor makes packaging available is not recorded, so its verifications are not judged by date.

## Upgrade

Read `docs/release/UPGRADE_NOTES_1.2.0.md`, take a backup first, and use `openppwr-installer upgrade`.
