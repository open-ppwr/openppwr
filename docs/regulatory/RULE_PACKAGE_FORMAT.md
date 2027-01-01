# Rule package format: `rule-package-2` (current) and `rule-package-1` (still loadable)

Licence: Apache-2.0. This document, `rule-package-1.schema.json` and `rule-package-2.schema.json` are the public description of the formats the product loads. They are versioned with the format: a package states `schemaVersion`, and a build refuses a package of a version it does not know rather than reading it with assumptions that no longer hold.

This format describes how rules are written down. It states nothing about what the regulation requires, and no package is a declaration of conformity or legal advice.

| Format | Schema | State |
|---|---|---|
| `rule-package-2` | `rule-package-2.schema.json` | current; every rule states what it is evaluated about (`subjectKind`) |
| `rule-package-1` | `rule-package-1.schema.json` | loadable without change; every rule is read as a rule about a packaging |

A package is loaded in whichever format it states. Loading a format 1 package answers with a notice (`RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING`) that every rule was read as a rule about a packaging. A package already loaded is never rewritten, and the digest of a format 1 package is the digest it always had.

## Structure (both formats)

A package is one JSON object.

| Field | Required | Meaning |
|---|---|---|
| `schemaVersion` | yes | `rule-package-2` or `rule-package-1`. |
| `packageId`, `packageVersion` | yes | Identifiers: letters, digits, `-`, `_`, `.`, up to 128 characters. |
| `issuer` | yes | Who issued the package. |
| `issuedAt` | yes | Timestamp. |
| `supportedUntil` | no | Timestamp. A package past it keeps evaluating; the date is reported in the dossier. |
| `jurisdiction` | yes | Free text. |
| `rules` | yes | At least one rule. |
| `signature` | no | `{ algorithm, value, publicKeySha256? }` (algorithm of the key: `ecdsa-p384`, `ecdsa-p521`, `ml-dsa-65`, `ml-dsa-87`, or `ed25519` for packages signed before 2.6.0; ECDSA values are the fixed-length `r‖s` form) over the canonical form of the package without this block. An unsigned package loads and is reported as unsigned; a signature that does not verify is refused. In format 2 the subject kind of each rule is part of what is signed. |

A rule has `ruleId`, `version`, `sourceReference`, `legalBasis` (`act` and `article` required), `publicationDate`, `effectiveFrom`, optional `effectiveTo` (not before `effectiveFrom`), `lifecycleStatus` (`draft`, `approved`, `withdrawn`), `reviewerStatus`, optional `precedence`, `requiredInputs`, `requiredEvidence`, `applicability` and `checks`; in format 2 also `subjectKind`. A rule with no checks is refused, because it would pass everything it applies to. Two rules with the same `ruleId` and `version` in one package are refused. An input condition is `{ id, input, operator, value }` with a literal value. A check is `{ id, input, operator, value, explanationKey }`. Operators: `eq`, `neq`, `gte`, `gt`, `lte`, `lt`, `includes`. There is no expression language.

## What differs in `rule-package-2`

These are all the differences; everything else, including operators, input conditions, the signature and the life cycle of a rule, is as in format 1.

| Element | `rule-package-1` | `rule-package-2` |
|---|---|---|
| `schemaVersion` | `rule-package-1` | `rule-package-2` |
| `subjectKind` of a rule | not present (always a packaging) | required, one of the kinds below; a format 1 rule that states it is refused |
| `applicability.packagingTypes` | allowed | not allowed, even empty; the refusal names the successors |
| `applicability.packagingLevels` | not present | list of `sales`, `grouped`, `transport`, `ecommerce` (the levels a packaging record can hold) |
| `applicability.reusable` | not present | `true` or `false` |
| `applicability.countries` | any market of the packaging | for a subject with a country: the country of the subject |

### Subject kinds

A rule is evaluated about one subject at a time, and one verdict (and one gap) belongs to one subject. The list is closed in a release; a new kind is a compatible change of the format, and a reader of results must tolerate a kind it does not know.

| `subjectKind` | The subject is | Country in the subject |
|---|---|---|
| `packaging` | one packaging (`packagingId`) | no (the rule sees the markets of the packaging) |
| `packaging_market` | one packaging in one country (`packagingId`, `country`) | yes |
| `operator` | one economic operator (`operatorId`) | no |
| `operator_market` | one operator in one country (`operatorId`, `country`) | yes |
| `operator_market_year` | one operator in one country in one calendar year (`operatorId`, `country`, `year`) | yes |
| `plant_year` | one manufacturing plant in one calendar year (`operatorId`, `plantCode`, `year`) | no |

A rule states the subject its obligation attaches to in the text of the regulation. When the text does not settle it, the cautious kind is used and the question stays open in the notes of the package.

### Structural scope: `packagingLevels` and `reusable`

`packagingTypes` of format 1 is replaced by two keys that read the level and the reusability recorded on the packaging.

- Both are decided like an input condition. A packaging whose level (or reusability) is not recorded is not taken out of scope: the rule is evaluated and answers `UNKNOWN` naming the input. A packaging whose level is recorded and is not listed is `NOT_APPLICABLE`.
- `packagingLevel` must be listed in `requiredInputs` when `packagingLevels` is used, and `reusable` when `reusable` is used; a package that does not is refused.
- They are allowed only for the kinds `packaging` and `packaging_market`. A rule about an operator or a plant that scopes by packaging level is refused, because it would read a fact that is not about its subject.
- `countries` is refused for the kinds without a country (`operator`, `plant_year`).
- The value `ecommerce` of the old `packagingTypes` has a counterpart in the level `ecommerce`; a rule that listed `ecommerce` lists it as a level. A packaging that only has the old type recorded and no level reads as "level not recorded" and gives `UNKNOWN`, not `NOT_APPLICABLE`.

## Inputs

Every input a check or a condition reads must be listed in the rule's `requiredInputs`, and every listed input must be part of the rule input contract (`RULE_INPUT_CONTRACT.md`, `rule-input-contract.json`). A package that names an input outside the contract is refused at load, with the name of the input. An unknown value is `null`, never `0` or `false`; a rule reads `null` as missing and answers `UNKNOWN`. Inputs about a subject other than a packaging carry the prefix `subject.` in the contract.

## Versions and what is immutable

Rule versions already loaded into a deployment are not changed by loading a newer package: a correction is a new version. A new version of a rule may state another subject kind; loading it takes the older version out of force (the version in force of a rule is chosen by precedence, then the later effective date, then the higher version), and the verdicts and gaps of the older version stay in the database as historical. A version that is already loaded is compared by its content including its subject kind: the same version with another subject kind is refused (`RULE_VERSION_IMMUTABLE`).

## What the schemas do not check

`rule-package-1.schema.json` and `rule-package-2.schema.json` describe the structure. The loader checks in addition: that identifiers and dates are well-formed (calendar dates, so `2026-02-31` is refused), that inputs read are declared and are in the contract, that duplicate check and condition ids do not occur, that the signature verifies, that a rule's legal basis names an act and an article, and, in format 2, the combinations of subject kind and scope listed above. A package that passes the schema can still be refused by the loader.
