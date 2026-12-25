# Release notes - 2.1.0

**Published 2026-12-25.**

| | |
|---|---|
| Version | `2.1.0` |
| Licence | Apache-2.0 |
| Deployment | Self-hosted. Debian 13 x86_64 is the supported host; the image is `linux/amd64` only |
| Schema | migration `129` (`120` to `129` are new) |
| API contract | `/v2` `2.1.0`: 26 operations added to `2.0.0`; none removed, no request made stricter, no response property removed |
| Previous public release | `2.0.0` |
| Upgrade from | `2.0.0`; `1.4.0` is accepted by the check as well |

## Why this release exists

2.0.0 compared a number of duties with a yes-or-no statement, or not at all. 2.1.0 reads more of them from the record, closes two gaps in
the handling of Article 15(8) and fixes what the installer left to hand work. No result of this product says that anything is compliant.
Every rule stays a draft; no lawyer has reviewed the rules and no person has reviewed the Polish and German texts.

## New

- **Test reports behind substance results (Article 5(6)).** A heavy metal or PFAS result can be linked to a test report of the technical documentation. Without the link the result of the rule is UNKNOWN.
- **Languages as data (Articles 16(1) and 39(2)).** Languages understood, required and used are recorded. A statement "yes" alone no longer gives PASS for Article 39(2); a statement "no" still gives FAIL.
- **Refusal of the innovative status (Article 6(10)).** The decision of an authority is recorded. With a notification and no decision recorded the result is UNKNOWN.
- **Inventory of marks (Article 12(8)).** Labels, marks, symbols and inscriptions of a packaging with the judgement whether each is likely to mislead.
- **Environmental claims (Article 14(a)).** A claim names the regulated property it is about, and the record is compared with the minimum where the text gives one (heavy metals, PFAS, recycled content, compostability). Recyclability, reuse, empty space and minimisation are not compared: no act in force gives a figure.
- **Information recorded as not provided (Article 55(2))** is a FAIL even beside a statement that the information is up to date.
- **Stated infringement.** A shortfall of recycled content of a plant in an ended year (Article 7) can be recorded as a stated infringement (`/v2/recorded-infringements`). The result stays FAIL, the review can be completed and its dossier shows the record.

## New: data for duties that wait for a Commission act

The obligations stay "awaiting act": the product records facts and judges none of them.

- **Annex II, Table 4.** Per element of a packaging: parameter, material, adhesive, coverage rate, separability, firm attachment, washable adhesive, substances of concern in inks.
- **Article 7(3) and 7(9).** Per component: post-consumer waste, installation and its country, Directive 2010/75/EU, equivalence statements for a third country, recycling technology.
- **Articles 29 and 31.** Quantities of the categories of Article 29(7) and of the own brand, pools of final distributors and their members, submitted re-use reports.
- **Article 44, from a DRAFT.** Fields taken from the published draft of the implementing act of Article 44(14) (Ares(2026)7688068 of 6 August 2026). The draft is **not adopted and may change**; every such record names it.
- **Article 44(12).** A notification says whether it is about changed information or a permanent cessation.
- **Screens** for the kind of a component, the origin of the recycled content and the statements by a Commission act (read only).

## Changed

- **Article 15(8).** The rule that asks for a corrective measure (version 2.0.0) also counts a failing result about the packaging on one of its markets and about a plant and year that made it, not only about the packaging. Article 15(8) names the requirements of Articles 5 to 12 whatever unit they are measured on. Version 1.1.0 is unchanged.
- The first assessment gives the final result of the corrective-measure rules of Article 15(8); a second run without a change of data writes nothing for that reason.
- The K1 rule package in format 2 (version 2026.12.25-format-2) holds 175 rule versions of 113 rules. The package in format 1 is unchanged.

## Installer

- `upgrade` and `start` give the `assessor` and the `verifier` the internal CA of the TLS overlay.
- `verify`, `bootstrap`, the demonstration seeding and `credentials` use HTTPS with certificate verification where the web port speaks TLS.
- `upgrade` refuses, before the backup, when TLS settings written by hand into `docker-compose.yml` would be dropped.
- `upgrade-check` accepts an installation of 2.0.0.

## Not done and known limits

See `docs/release/KNOWN_LIMITATIONS.md`. In addition:

- The new registers have no CSV import or bulk export, and they are not part of the dossier or of the working report.
- Not recorded: separation of an integrated component under mechanical stress (Article 6(9)), the data carrier and label facts of Article 12, the exemptions of Article 29(11).
- The layout of the draft report of Article 44 is not produced.
- The upgrade from 2.0.0 was checked on a database in the tests only, not rehearsed on an installation.
- The new screens were not reviewed in a browser. The full quality gate and the end-to-end suites were not run for this state.
