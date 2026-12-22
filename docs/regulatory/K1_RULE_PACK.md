# K1 rule pack

Status: engineering draft, `REQUIRES HUMAN REGULATORY REVIEW`. Every rule is `draft` and carries the annotation "no legal review has taken place (decision D-AI-76)". This pack supports readiness workflows; it does not certify compliance with Regulation (EU) 2025/40 and is not legal advice.

Package file: `docs/examples/ppwr-k1-rule-package.json` (package `openppwr-ppwr-k1`, version `2026.12.6`, unsigned, 35 rule versions: nine K1 rules, of which heavy metals, the three PFAS rules and the two Article 14 rules exist in two versions each, twelve operator-duty rules of Articles 15(2) to (4), 15(8), 15(10), 16, 17, 18, 19 and 21 (Article 21 in version 1.1.0, the rest 1.0.0), and eight rules of package 2026.12.6 for Articles 5(1), 7(1) in four categories, 11(1), 22 and 25 - see the tables). Test: `packages/rule-packages/test/k1-package.test.mjs`. Loaded through `POST /v1/rule-packages` like any other package; it is not installed by bootstrap.

## What K1 is

K1 holds the requirements of Regulation (EU) 2025/40 whose threshold, or whose required content, is stated in the text of the Regulation itself. It contains no value that comes from an act of the Commission, because those acts do not exist (as of 2026-12-21) and a rule without an act behind it produces PASS or FAIL without a legal basis. That was the defect of the bootstrap rule withdrawn in 1.1.1 (one 30 % threshold, applied from 2025-01-01, before the Regulation applied at all).

Source used for the article text: version 2026.12.1 was written from an unofficial German copy. Version 2026.12.2 was checked against the **official text** (Official Journal L, 2025/40, 22.1.2025, English and Polish versions, retrieved from the Publications Office, Cellar); the comparison found 14 discrepancies, all corrected. The checked wording does not replace legal review: every rule stays a draft. The verification did not cover the package schema, the signature, the `checks` logic or the `requiredInputs` mapping, Directive 69/493/EEC, Decision 2009/292/EC, Annex VII or Annex II Table 1.

## Covered

`publicationDate` of every rule is 22 January 2025, the date the Regulation was published in the Official Journal.

| Rule ID | Article | Requirement and threshold | Check | In force from | Evidence required |
|---|---|---|---|---|---|
| `PPWR-K1-A5-4-HEAVY-METALS` 1.0.0 | Art. 5(4) | Sum of lead, cadmium, mercury and hexavalent chromium in packaging or a packaging component must not exceed 100 mg/kg. No derogation; governs assessments dated 2026-08-12 to 2026-10-28 | `derived.heavyMetalsSumMgPerKg` `lte` 100 | 2026-08-12 | `HEAVY_METALS_DECLARATION` |
| `PPWR-K1-A5-4-HEAVY-METALS` 2.0.0 | Art. 5(4) and Delegated Decision (EU) 2026/1948 (basis Art. 5(8)) | As 1.0.0, plus the crystal glass derogation: packaging made entirely or partially of crystal glass may exceed the limit until 2029-12-31 on conditions; it is outside the limit, not compliant with it | `derived.heavyMetalsSumMgPerKg` `lte` 100 **and** `derived.heavyMetalsLimitEnforceable` `eq` true | 2026-10-29 | `HEAVY_METALS_DECLARATION` |
| `PPWR-K1-A5-5A-PFAS-SINGLE` 1.0.0 | Art. 5(5)(a) | Food-contact packaging. No scope condition: evaluated for every packaging, UNKNOWN outside food contact. any single PFAS by targeted analysis, 25 ppb (polymeric PFAS not determined) | `derived.pfasSingleMaxPpb` `lt` 25 | 2026-08-12 | `PFAS_FOOD_CONTACT_DECLARATION` |
| `PPWR-K1-A5-5A-PFAS-SINGLE` 2.0.0 | Art. 5(5)(a) | Food-contact packaging. Condition `substances.foodContact` `eq` true: NOT_APPLICABLE when recorded as not food contact, UNKNOWN when not established; any single PFAS by targeted analysis, 25 ppb (polymeric PFAS not determined) | `derived.pfasSingleMaxPpb` `lt` 25 | 2026-08-12 | `PFAS_FOOD_CONTACT_DECLARATION` |
| `PPWR-K1-A5-5B-PFAS-SUM` 1.0.0 | Art. 5(5)(b) | Food-contact packaging. No scope condition: evaluated for every packaging, UNKNOWN outside food contact. sum of PFAS by targeted analysis (after precursor degradation where applicable), 250 ppb (polymeric PFAS not determined) | `derived.pfasTargetedSumPpb` `lt` 250 | 2026-08-12 | `PFAS_FOOD_CONTACT_DECLARATION` |
| `PPWR-K1-A5-5B-PFAS-SUM` 2.0.0 | Art. 5(5)(b) | Food-contact packaging. Condition `substances.foodContact` `eq` true: NOT_APPLICABLE when recorded as not food contact, UNKNOWN when not established; sum of PFAS by targeted analysis (after precursor degradation where applicable), 250 ppb (polymeric PFAS not determined) | `derived.pfasTargetedSumPpb` `lt` 250 | 2026-08-12 | `PFAS_FOOD_CONTACT_DECLARATION` |
| `PPWR-K1-A5-5C-PFAS-TOTAL` 1.0.0 | Art. 5(5)(c) | Food-contact packaging. No scope condition: evaluated for every packaging, UNKNOWN outside food contact. PFAS including polymeric PFAS, 50 ppm | `derived.pfasTotalPpm` `lt` 50 | 2026-08-12 | `PFAS_FOOD_CONTACT_DECLARATION` |
| `PPWR-K1-A5-5C-PFAS-TOTAL` 2.0.0 | Art. 5(5)(c) | Food-contact packaging. Condition `substances.foodContact` `eq` true: NOT_APPLICABLE when recorded as not food contact, UNKNOWN when not established; PFAS including polymeric PFAS, 50 ppm | `derived.pfasTotalPpm` `lt` 50 | 2026-08-12 | `PFAS_FOOD_CONTACT_DECLARATION` |
| `PPWR-K1-A14-CLAIM-BEYOND-MINIMUM` | Art. 14(a) | An environmental claim may concern only characteristics going beyond the applicable minimum requirements and following the criteria and methods of the Regulation | `derived.environmentalClaimsNotBeyondMinimumCount` `eq` 0 | 2026-08-12 | 1.0.0: none. **2.0.0: `ENVIRONMENTAL_CLAIM_SUBSTANTIATION`** |
| `PPWR-K1-A14-CLAIM-SCOPE-STATED` | Art. 14(b) | A claim states whether it refers to the packaging unit, a part of the unit, or all packaging of the operator | `derived.environmentalClaimsMissingScopeCount` `eq` 0 | 2026-08-12 | 1.0.0: none. **2.0.0: `ENVIRONMENTAL_CLAIM_SUBSTANTIATION`** |
| `PPWR-K1-A15-5-IDENTIFICATION` | Art. 15(5) | Packaging bears a type, batch or serial number or another identification element (or it is given in an accompanying document) | `derived.identificationElementDeclared` `eq` true | 2026-08-12 | none |
| `PPWR-K1-A15-6-MANUFACTURER-DETAILS` | Art. 15(6) | Producer name, registered trade name or trade mark, and postal address on the packaging, a QR code or other data carrier (or Article 12 carrier information or accompanying documents) | `derived.manufacturerDetailsComplete` `eq` true | 2026-08-12 | none |
| `PPWR-K1-A24-1-EMPTY-SPACE` | Art. 24(1) | Empty space ratio of grouped, transport and e-commerce packaging at most 50 % | `derived.emptySpaceRatio` `lte` 0.5 | **2030-01-01 (lower bound)** | none |
| `PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED` | Art. 15(8), first sentence | For packaging with a current failing result of a rule based on Articles 5 to 12, a corrective measure is recorded dated on or after the finding. Condition `derived.failingFindingCount` `gt` 0 | `derived.correctiveMeasureRecordedForFinding` `eq` true | 2026-08-12 | none |
| `PPWR-ART15-8-AUTHORITIES-INFORMED` | Art. 15(8), second sentence | Each recorded corrective measure has a notification to the market surveillance authority. Condition `derived.correctiveMeasureCount` `gt` 0; recorded markets only (see below) | `derived.correctiveMeasureAuthoritiesInformed` `eq` true | 2026-08-12 | none |
| `PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME` | Art. 15(10) | Every recorded reasoned request of a national authority is answered on or before its due date (receipt plus 10 days) and the response is recorded as complete. Condition `derived.authorityRequestCount` `gt` 0 | `derived.authorityRequestsAnsweredInTime` `eq` true; `derived.authorityResponsesComplete` `eq` true | 2026-08-12 | none |
| `PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED` | Art. 16(1) | For every supplier of a component, supplier information is on file (completeness of data, not of the information) | `derived.supplierInformationProvided` `eq` true | 2026-08-12 | `SUPPLIER_ART16_INFORMATION` |
| `PPWR-ART17-MANDATE-CURRENT` | Art. 17(1) and (2) | Where a representative is designated: a written mandate reference exists and the assessment date falls within its recorded validity. Condition `derived.authorisedRepresentativeDesignated` `eq` true | `derived.authorisedRepresentativeMandateCurrent` `eq` true | 2026-08-12 | none |
| `PPWR-ART17-MANDATE-SCOPE-LAWFUL` | Art. 17(2), last subparagraph | Where a representative is designated: the mandate does not include the obligation of Article 15(1) or the drawing up of the Annex VII technical documentation. The operator states it; a statement that either is included is FAIL. Same condition | `derived.authorisedRepresentativeMandateScopeLawful` `eq` true | 2026-08-12 | none |
| `PPWR-ART18-IMPORTER-VERIFICATIONS` | Art. 18(2)(a) to (d) | Where an importer is recorded: the four pre-placing verifications are recorded. Condition `derived.importerDesignated` `eq` true | `derived.importerVerificationsRecorded` `eq` true | 2026-08-12 | none |
| `PPWR-ART18-IMPORTER-DETAILS` | Art. 18(3) | Where an importer is recorded: name, registered trade name or trademark and postal address are recorded with their medium. Same condition | `derived.importerDetailsComplete` `eq` true | 2026-08-12 | none |
| `PPWR-ART19-DISTRIBUTOR-VERIFICATIONS` | Art. 19(2)(a) to (c) | Where a distributor is recorded: the three verifications are recorded. Condition `derived.distributorDesignated` `eq` true | `derived.distributorVerificationsRecorded` `eq` true | 2026-08-12 | none |
| `PPWR-ART21-DEEMED-PRODUCER` 1.1.0 | Art. 21 | Where an importer or distributor trades under its own name or trademark or modifies the packaging in a way that could affect compliance (facts of migration 057): the manufacturer role is assigned (to it, or to the supplier for a micro-enterprise, status from the statements register of migration 057). Condition `derived.deemedManufacturerTrigger` `eq` true; NOT_APPLICABLE where no importer or distributor is recorded or the modification could not affect compliance; UNKNOWN where a reseller is linked and nobody has stated the trigger. | `derived.deemedManufacturerObligationsAssigned` `eq` true (input `derived.deemedManufacturerFactCount` is the real count of recorded facts, shown in the snapshot) | 2026-08-12 | none |
| `PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE` | Art. 15(2) and (3), Annexes VII and VIII | For the current version of the technical documentation: every Annex VII element is recorded, an EU declaration for that version carries a dated and signed signature, and the recorded retention date does not end before 5 years (single-use) or 10 years (reusable) from the date of placing on the market. No applicability condition; a missing record is UNKNOWN. Art. 15(1) and (11) are not tested | `derived.technicalDocumentationComplete` `eq` true; `derived.euDeclarationSigned` `eq` true; `derived.documentationRetentionObserved` `eq` true | 2026-08-12 | none |
| `PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE` | Art. 15(4) | Every change-log entry recorded as requiring a re-assessment is linked to an assessment run of the packaging dated on or after the change. Condition `derived.reassessmentRequiredChangeCount` `gt` 0; an empty change log gives NOT_APPLICABLE and does not state that nothing changed | `derived.reassessmentLinkedAfterChange` `eq` true | 2026-08-12 | none |
| `PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED` | Art. 22(1) and (2) | Every importer and distributor linked to the packaging appears as the receiving party of a recorded transfer, and each transfer is kept for at least 5 years (single-use) or 10 years (reusable) from the supply. | `derived.chainOfCustodyRecorded` `eq` true and `derived.chainOfCustodyRetentionObserved` `eq` true | 2026-08-12 | none |
| `PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT` | Art. 5(1) | An assessment of substances of concern is on record, dated on or before the assessment day, backed by an accepted, clean, unexpired file of type `SUBSTANCES_OF_CONCERN_ASSESSMENT`; an outcome of "substances identified" names its substances and the measures taken. Existence only: the rule never judges whether the conclusion is right. | `derived.substancesAssessmentRecorded` `eq` true | 2026-08-12 | `SUBSTANCES_OF_CONCERN_ASSESSMENT` |
| `PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED` | Art. 11(1)(a) to (i) | For packaging recorded as reusable, all nine conditions are recorded as met. No number of rotations is compared: point (b) depends on the delegated act of Article 11(2), which does not exist. Condition `reusable` `eq` true | `derived.reusableConditionsComplete` `eq` true | 2026-08-12 | none |
| `PPWR-ART25-PROHIBITED-FORMATS` | Art. 25(1) and (4), Annex V | One verdict per packaging: it is in a restricted Annex V format and a derogation shown to be in force covers every Member State where it is made available. Uncovered States are named in `derived.prohibitedFormatUnexemptedMarkets`; the class not established gives UNKNOWN. | `derived.prohibitedFormatUnexemptedMarketCount` `eq` 0 | **2030-01-01** | none |
| `PPWR-ART7-1-RECYCLED-CONTENT-A-CONTACT-SENSITIVE-PET` | Art. 7(1)(a) | Recycled share of the plastic part at least 30 % for contact-sensitive packaging whose plastic part is mainly PET, other than single-use plastic beverage bottles. Condition `derived.recycledContentCategory` `eq` `contact_sensitive_pet` | `derived.recycledSharePlasticFromBom` `gte` 30 | **2030-01-01 (earliest date; see Art. 7)** | none |
| `PPWR-ART7-1-RECYCLED-CONTENT-B-CONTACT-SENSITIVE-OTHER` | Art. 7(1)(b) | At least 10 % for other contact-sensitive plastic packaging, other than bottles. Condition category `contact_sensitive_other_plastic` | `derived.recycledSharePlasticFromBom` `gte` 10 | **2030-01-01 (earliest date)** | none |
| `PPWR-ART7-1-RECYCLED-CONTENT-C-BEVERAGE-BOTTLE` | Art. 7(1)(c) | At least 30 % for single-use plastic beverage bottles. Condition category `single_use_plastic_beverage_bottle` | `derived.recycledSharePlasticFromBom` `gte` 30 | **2030-01-01 (earliest date)** | none |
| `PPWR-ART7-1-RECYCLED-CONTENT-D-OTHER-PLASTIC` | Art. 7(1)(d) | At least 35 % for other plastic packaging. Condition category `other_plastic` | `derived.recycledSharePlasticFromBom` `gte` 35 | **2030-01-01 (earliest date)** | none |

Comparison semantics follow the wording: Art. 5(4) "must not exceed" means 100 passes; Art. 5(5) "at or above" is prohibited, so 25, 250 and 50 fail and only strictly lower values pass (both sides of every boundary are tested). Art. 14 and Art. 15 are completeness checks on data, not assessments of the content of a claim or a label. Art. 14 has no numbered paragraphs: the rules cite "first paragraph, point (a)" and "point (b)".

### Dates (read this before relying on a result)

- **Arts. 5, 14, 15 apply from 12 August 2026** (general application, Article 71). Nothing in the text of those articles sets a later date.
- **Art. 24(1) does not apply from 12 August 2026.** Its text applies the obligation from 1 January 2030 or three years after the entry into force of the implementing act of Article 24(2), whichever is later. That act (calculation methodology, due by 12 February 2028) does not exist. What is missing is therefore **only the methodology of Article 24(2) and, as a consequence, the date of application**; the 50 % threshold is in the text. `effectiveFrom` 2030-01-01 is the earliest date the text allows, not the date of application, and in practice the real date will be later. When the act enters into force, publish a new version of this rule with `effectiveFrom` three years after it. Until then a result is not an assessment of conformity, because the ratio is computed with this product's volume model and not with the methodology the act will set. The task brief for this pack listed Art. 24(1) among the requirements applying from 12 August 2026; the text does not support that, and the pack follows the text.
- No rule is dated before 2026-08-12; the test proves that a rule dated 2025-01-01 or 2026-08-11 is detected as a defect.
- **Art. 5(5) states its date itself** ("From 12 August 2026"); Article 71 is supporting only for it, and is the basis for Articles 5(4), 14 and 15.
- **Art. 5(4) has two versions by date.** Decision (EU) 2026/1948 was adopted on 2026-08-12, published in OJ L on 2026-10-28 and is in force from 2026-10-29. Version 1.0.0 (no derogation) governs earlier assessment dates, version 2.0.0 later ones; the engine selects by assessment date and the later `effectiveFrom` wins. Version 1.0.0 is kept unchanged on purpose.

### Crystal glass derogation (Art. 5(4), version 2.0.0)

Decision (EU) 2026/1948 amends Decision 2001/171/EC. "Crystal glass packaging" is packaging made **entirely or partially** of the crystal glass categories of Annex I to Directive 69/493/EEC. It may exceed the Article 5(4) levels **until 2029-12-31**, provided it meets Articles 5b and 5c of Decision 2001/171/EC: lead only as far as necessary; dealkalisation or an equivalent surface barrier; permanent marking of the crystal glass producer; information on free return for recycling; records of the closed and controlled loop. Packaging with intentionally introduced or residual lead may be manufactured only until 2028-12-31; packaging made before that date may be finished, filled, labelled, distributed and placed on the market until 2029-12-31.

How the rule expresses it: a second required input, `derived.heavyMetalsLimitEnforceable`. The data layer emits **true** when the Article 5(4) limit applies without derogation on the assessment date (the packaging is recorded as not crystal glass; or it is crystal glass for which the derogation does not apply on that date, or whose conditions are not met) and **null** when the derogation applies or when it is not recorded whether the packaging is crystal glass. It never emits false (the engine would turn false into FAIL). Null gives UNKNOWN with the input named as missing: never FAIL, never PASS, because a packaging under the derogation is not compliant with the limit, it is outside it until the date. The test sweeps lead contents up to 1 000 000 mg/kg across four dates and proves the control can fail (version 1.0.0 and version 2.0.0 with the input true both return FAIL for the same value). Open for legal review: whether the derogation shelters non-crystal components of partially crystal packaging (the rule treats the whole packaging as covered); the conditions of Articles 5b and 5c are evidence the data layer must record, not something the rule checks.

### Points the official text settles, and points still open

1. **Polymeric PFAS — settled by the text.** Polymeric PFAS are excluded from quantification in limits (a) and (b) and included in limit (c) ("including polymeric PFAS"). This is not contested. The only open point is the **definition of "polymeric PFAS"**, which the Regulation does not give. The pack compares the value it is given.
2. **Total fluorine is not PFAS.** For (c) the text requires proof of the fluorine quantity only on request, when total fluorine exceeds 50 mg/kg, and the proof goes to the manufacturer or importer of the packaging for the technical documentation. A total-fluorine result above 50 mg/kg is therefore not an exceedance; the data layer must not feed it into `derived.pfasTotalPpm`. The three-stage method in the Commission Notice (total fluorine, pyrolysis GC/MS, TOP assay) is a recommendation and is not evaluated.
3. **Measurement uncertainty — not in Article 5.** The word does not occur in Article 5. Article 35 requires methods whose results are of low uncertainty; that is a requirement on the method, not a correction applied to the result, and the text states no margin and no rounding rule. The rule compares the laboratory-reported value as supplied and neither adds nor subtracts uncertainty; the uncertainty is stored (see data contract) but not applied. (An earlier version of this pack called the treatment of uncertainty "open"; the brief that suggested reading the limit "with measurement uncertainty" is not supported by the text.)
4. **Art. 5(4) level of application — settled by the text.** "present in packaging or packaging components": the sum is read per packaging or per packaging component, and the pack takes the highest sum over the components supplied. That is the wording of Article 5(4), not a stricter reading chosen for caution; the notion of a homogeneous material does not occur in the Regulation.
5. **Art. 5(4) exemptions.** Article 5(7) allows a delegated act lowering the limit; no such act is adopted as of 2026-12-21. Article 5(8) allows delegated acts on closed-loop recycled materials and exempted packaging; one is adopted, Decision (EU) 2026/1948 (crystal glass), handled by version 2.0.0 of the rule. The "without prejudice" clause for REACH Annex XVII and Regulation (EC) 1935/2004 is not evaluated.
6. **Art. 5(5) other Union acts.** The prohibition applies "insofar as" the placing on the market is not prohibited by another Union act; not evaluated. The Commission must evaluate the need to amend or repeal the paragraph by 12 August 2030. Commission Notice C/2026/3084 (OJ C, C/2026/3084, 10.6.2026) confirms that there is no transitional period for stock and no exception for packaging with recycled material.
7. **Art. 14 "beyond the minimum".** The rule checks that each claim is declared beyond the minimum and cites the criterion or method; it cannot check that the claim is true. For characteristics whose minimum depends on acts not known to this pack, there is no comparison base in law. Article 14 covers only claims about properties for which the Regulation sets legal requirements. For point (b) the text requires the claim to **specify whether** it relates to the unit, a part or all packaging of the operator; naming the part is not required and is not tested.
8. **Art. 24(5)** exempts sales packaging used as e-commerce packaging and reusable packaging within a reuse system; `applicability.inputConditions` could express it, but the data it needs (`emptySpace.exemption`) is not recorded yet (see engine limitations).
9. **Placing-on-the-market date.** The obligations attach to packaging placed on the market from 12 August 2026 (no retroactivity, no stock exhaustion period). The engine selects rules by the assessment date, not by the date the packaging was placed on the market.

## Operator duties: Articles 15(2) to (4), 15(8), 15(10), 16, 17, 18, 19 and 21 (package 2026.12.5)

Twelve rules, version 1.0.0 except `PPWR-ART21-DEEMED-PRODUCER` 1.1.0, `draft`, `requires_human_regulatory_review`, in force from 2026-08-12 (Article 71 gives no separate date for these articles). They have no numeric threshold: the only figure in the provisions is the 10 days of Article 15(10), which the data layer turns into a due date; the rule reads the resulting flags. Every one is a **completeness check on a record**, not an assessment of whether the operator behaved lawfully; the `sourceReference` of each rule names what it leaves untested (for instance the "immediately" of Article 15(8), the minimum tasks of Article 17(2)(a) to (e), the truth of an importer's or distributor's verifications, the Article 12 labelling itself, and Articles 18(5), 19(3) second subparagraph, 19(4) and 20, which are duties about handling and conduct).

**Applicability is a positive finding.** A duty that does not arise for a packaging is `NOT_APPLICABLE` through `applicability.inputConditions`, never through a `null` input: no failing result under Articles 5 to 12 (`derived.failingFindingCount` `gt` 0), no recorded corrective measure (`derived.correctiveMeasureCount` `gt` 0), no recorded authority request (`derived.authorityRequestCount` `gt` 0), no designated representative, importer or distributor (`eq` true), no deemed-manufacturer trigger. Not knowing whether the duty arises (the condition input is null) is `UNKNOWN` with a gap naming the input, which is a different answer. An absent record for a duty that does arise is `UNKNOWN`, not `FAIL`: a `false` that means "unknown" would turn a missing record into a finding against the operator. `FAIL` needs a recorded fact: a statement that something is not so, a record that exists and lacks an element the Article names, or a date that has passed. An authority request with no answer after its due date is the last kind.

**Recorded markets only.** Articles 15(8), 18(6) and 19(5) speak of the Member State, or the Member States, in which the packaging was made available. `PPWR-ART15-8-AUTHORITIES-INFORMED` measures the Member States recorded in `packaging_markets` (migration 056) together with the country on the packaging; a PASS says nothing about any other Member State. The rule states this in its `sourceReference`. Articles 18(6) and 19(5) are not tested as duties of their own.

**The mandate rules are two rules on purpose.** `PPWR-ART17-MANDATE-CURRENT` asks whether a mandate exists and is valid on the assessment date. `PPWR-ART17-MANDATE-SCOPE-LAWFUL` is a prohibition: the last subparagraph of Article 17(2) says the obligations of Article 15(1) and the drawing up of the Annex VII technical documentation "shall not form part of the authorised representative's mandate", so a mandate recorded as including either one is `FAIL`; the operator states it, because the scope is free text and is not interpreted (proved in `k1-package.test.mjs` by a negative control with a positive control beside it). A mandate that is current and unlawful passes the first rule and fails the second.

**Questions for legal review** (none is decided by the code):

1. Article 15(8) starts the duty when the manufacturer "considers or has reason to believe" that the packaging is not in conformity; the product can only see a failing result of its own assessment. Is that an acceptable proxy, and what is the position for packaging placed on the market between entry into force (11 February 2025) and application (12 August 2026), which the text of paragraph 8 reaches ("from the date of entry into force")?
2. `PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED` is NOT_APPLICABLE when no rule based on Articles 5 to 12 is failing, even if some of those rules answer UNKNOWN. Is missing data ever a "reason to believe" that starts the duty?
3. "Within 10 days of receipt" (Article 15(10); the same words in Articles 17(2)(d) and 18(8)): calendar or working days, and does the day of receipt count? The text does not say.
4. Article 18(3) reads "their name and their registered trade name or registered trademark"; Article 15(6) reads "name, registered trade name or registered trademark". Which combination is complete for an importer? Article 18(3) does not require a single point of contact, unlike Article 15(6); the rule does not either.
5. The Regulation sets no validity period for a mandate (Article 17). Is a mandate with no recorded end date current for ever, and is a reference without the document itself a "written mandate"?
6. Article 21: when the importer or distributor is deemed the manufacturer, which of the Article 15 rules of this pack are then to be read against it? The rule records only that the role is assigned.

## Operator and format duties: Articles 5(1), 7(1), 11(1), 21, 22 and 25 (package 2026.12.6)

Eight new rules and one new version (Article 21, 1.1.0), all `draft`, `requires_human_regulatory_review`. Their inputs come from the registers of migrations 057 to 061. Every rule is a **record-completeness check**, not an assessment of the legal question; each `sourceReference` names what it does not check and carries the words "DRAFT: no legal review has taken place (decision D-AI-76). requires legal review before any use beyond preparing that review."

**Article 21 on database data.** Before 2026.12.6 the trigger was always null (the designation basis can be stored only on a manufacturer link) and the micro-enterprise status could not be written, so the rule could never leave UNKNOWN. The facts register (`deemed_manufacturer_facts`) and the statements register (`operator_micro_enterprise_statements`) now feed it: PASS, FAIL, UNKNOWN and NOT_APPLICABLE are each proven on a database in `apps/api/test/k1-operator-duties-e2e.integration.test.mjs`. A micro-enterprise statement counts only inside a period with both ends recorded; an open end date is not read as "still valid".

**Article 25 is one verdict per packaging.** The derogations of Article 25(2) and (4) and the exemption of Annex V point 2 are per Member State. The packaging is classified once (Annex V row, or "not listed"), and each Member State where it is made available is then checked against the derogations recorded for it. A derogation covering only some of the States gives FAIL with the uncovered States named in `derived.prohibitedFormatUnexemptedMarkets`, never PASS; a class not established gives UNKNOWN. An Article 25(2) record is a Member State keeping a restriction and never allows anything. Not modelled: the national restriction of Article 25(2) as a rule of its own, Article 25(3), and the Article 25(6) guidelines on fruit and vegetables.

**Article 7(1) is four rules because one check compares one literal.** The category is computed once (`derived.recycledContentCategory`) from the bill of materials (`is_plastic`, `polymer_code`, masses), `packaging.contact_sensitivity` and `packaging.single_use_beverage_bottle`; each rule applies to its own category only. PET "the major component" is accepted only where both readings (majority of the plastic mass, largest single polymer) agree. The share is `derived.recycledSharePlasticFromBom`, recomputed from the components; whether that is the quantity Article 7(8) will measure is open.

**Questions for legal review** (none is decided by the code):

1. Article 25 and Annex V rows 1 to 4 and 6 speak of single-use plastic packaging. Is "plastic" read as "any plastic component" (as the product does) or as the main material?
2. Article 7(1)(a): what is "the major component" of the plastic part when the mass share of PET and the largest single polymer disagree? The product returns no category then and the rule is UNKNOWN.
3. Article 7(4) and 7(5)(a) exclusions: which of them may the product apply from operator-recorded facts, and which need a competent-authority finding? None is applied today.
4. Article 7: is the share of one packaging item the quantity the Regulation means, given "on average per manufacturing plant and year"? Until the Article 7(8) act exists the rule can show only that a recorded share meets or misses the number.
5. A statement or derogation with a recorded start and no end date: is it in force? The product reads it as "not shown" and answers UNKNOWN; a legal ruling could change that to a rule.
6. Article 22: is "recorded" satisfied when every importer and distributor linked to the packaging is the receiving party of at least one transfer, or does each need both a supplier and a customer record?
7. Article 5(1): is the existence of a dated assessment with a linked, accepted file the right proxy for "shall minimise the use of substances of concern", or should the rule stay UNKNOWN until a harmonised method exists?
8. Article 18(3) allows the digital data carrier or an accompanying document only "where it is not possible" to indicate the details on the packaging. The product records the medium (migration 062) and does not ask why the packaging was not used. Should it?

9. Article 7(5)(b) exempts "any plastic part" below 5 % of the packaging unit. The product adds the plastic parts together, so two parts of 4 % each are not exempt. Is the limit per part or in total?

## Deliberately not covered

Each of these has no rule in K1. The reason is the same in every case: no rule without the text or the act behind its threshold.

| Article | Subject | Why it is not a rule |
|---|---|---|
| Art. 6 | Recyclability grades | The text sets no numeric threshold; grades A/B/C rest on Annex II Table 3 and on delegated acts of Article 6(4) (due by 1 January 2028) that do not exist. Application from 1 January 2030 or 24 months after those acts. |
| Art. 7 | Methodology and exclusions of the recycled-content shares | **The four minimum shares of Article 7(1) are rules since package 2026.12.6** (30 / 10 / 30 / 35 %, one rule per category, see the table). What stays out: the methodology of Article 7(8) (implementing act due 2026-12-31, not adopted as of 2026-12-21), so the denominator, the averaging "per manufacturing plant and year" and the treatment of laminates are open and each rule says so in its `sourceReference`; the date of application (the later of 2030-01-01 and three years after that act; `effectiveFrom` carries the earliest date and the rules report the result from that day); the exclusions of Article 7(4)(a) to (h) and 7(5)(a) (medicinal products, medical devices, compostable plastic, dangerous goods, infant food, food-contact plastic where the recycled content threatens health), which the product has no data for and does **not** apply; Article 7(2), from 2040-01-01 (50 / 25 / 65 / 65 %), not modelled. Applied from data: a packaging with no plastic part, and one whose plastic part is under 5 % of the weight of the packaging unit (Article 7(5)(b)), is NOT_APPLICABLE. |
| Art. 9 | Compostable packaging | Depends on standards and acts not yet in place (not re-verified in this session; per the repository's register). |
| Art. 10 | Minimisation, Annex IV | No numeric threshold in the text; limits are expected from harmonised standards (Commission request due by 12 February 2027). Applies from 1 January 2030. |
| Art. 11(2) | Number of rotations of reusable packaging | No figure in the text; a delegated act is due by 12 February 2027 and does not exist. `PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED` records that condition (b) is stated as met and compares no number. |
| Art. 12 | Labels | Harmonised label specifications rest on an implementing act that does not exist (per the repository's register; not re-verified in this session). |
| Art. 44(14) | Format of the producer register | Format set by an implementing act that does not exist (per the repository's register; not re-verified in this session). |
| Art. 5(5)(c) | Fluorine evidence on request | A documentary duty triggered by total fluorine above 50 mg/kg, not a limit. Supported as data (`substances.totalFluorineMgPerKg`), no rule. |
| Art. 15(7) | Legibility and non-substitution of other labelling | Cannot be tested from a record. |
| Art. 15(9) | Derogation for reusable packaging placed on the market before 11 February 2025 | The date of placing on the market is not an input of the Article 15(8) rules; the derogation is named as untested in them. |
| Art. 18(5), 19(3) second subparagraph, 20 | Storage, transport and handling conditions | Duties about physical handling, not a property of a record. |
| Art. 19(4) | Distributor may not use information disclosed by the producer for commercial purposes | A duty about conduct outside this product. |
| Art. 15(11), 15(12), 21 second subparagraph | Medical-device and micro-enterprise carve-outs | They change who is the manufacturer; recorded as the designation basis of an operator, not a rule of their own. |

## Data the rules need (contract for the data layer)

K1 reads twelve input names. Only `derived.emptySpaceRatio` exists in the product today. The other eleven are new; the table gives each with type and unit. Rule evaluation is by exact input name, with strict comparison (`eq` compares with `===`, so counts must be numbers and flags must be booleans). **A value the product does not have is `null`, never `0` and never `false`**: the engine cannot tell "no data" from "measured zero".

### Rule inputs

| Input | Type | Unit | Meaning and source of declaration |
|---|---|---|---|
| `derived.heavyMetalsLimitEnforceable` | true or null (never false) | - | Version 2.0.0 of the heavy-metals rule. True when the Article 5(4) limit applies without the crystal glass derogation on the assessment date: the packaging is recorded as not crystal glass, or is crystal glass and the derogation does not apply (date after 2029-12-31, manufacture with lead after 2028-12-31, or the conditions of Articles 5b and 5c of Decision 2001/171/EC not met). Null while the derogation applies and when it is not recorded whether the packaging is crystal glass. Packaging with any crystal glass part counts as crystal glass packaging. |
| `derived.heavyMetalsSumMgPerKg` | number or null | mg/kg | Highest, over the packaging's components, of lead + cadmium + mercury + hexavalent chromium. Null when any component lacks any of the four values, and null when the sum is indeterminate (upper bound, with quantification limits used for results below the limit, at or above 100 while the lower bound is below 100). Source: supplier declaration or laboratory report. |
| `substances.foodContact` | boolean or null | - | The packaging comes into contact with food. Source: producer record of intended use or supplier declaration. Null = unknown. |
| `derived.pfasSingleMaxPpb` | number or null | ppb (= micrograms per kg) | Highest single-PFAS result by targeted analysis over the samples of the food-contact packaging. Null for non-food-contact packaging, when there is no targeted result, or when results for the same substance and sample conflict across the limit. |
| `derived.pfasTargetedSumPpb` | number or null | ppb | Highest per-sample sum of PFAS by targeted analysis (after precursor degradation where applicable). Same null rules. |
| `derived.pfasTotalPpm` | number or null | ppm (= mg per kg) | PFAS including polymeric PFAS: taken from an organic-fluorine or pyrolysis result, or from a total-fluorine result at or below 50 mg/kg (an upper bound for PFAS). Null when total fluorine is above 50 mg/kg and no PFAS-specific result exists. Never fed with total fluorine as if it were PFAS. |
| `claims.environmental.reviewed` | boolean or null | - | Explicit attestation that the environmental-claims register of this packaging was reviewed, including "no claims". Null/false = not reviewed. |
| `derived.environmentalClaimsNotBeyondMinimumCount` | integer or null | count | Number of claims whose `declaredBeyondMinimum` is not true or that lack a minimum-requirement reference or a criterion/method reference. Null unless `claims.environmental.reviewed` is true. 0 for a reviewed register with no claims. |
| `derived.environmentalClaimsMissingScopeCount` | integer or null | count | Number of claims whose scope is not one of the three values. A claim limited to a part of the unit is counted as stated even without a named part (the text requires only that the claim specify whether it relates to the unit, a part or all packaging). Same null rule. |
| `derived.identificationElementDeclared` | boolean or null | - | Article 15(5). True when a type, batch, serial number or other identification element is recorded with the medium `ON_PACKAGING`, or with `ACCOMPANYING_DOCUMENT` together with a recorded reason that the size or nature of the packaging does not allow it to be borne. A `DATA_CARRIER` medium (QR code) does **not** satisfy it: Article 15(5) lists no data carrier, unlike Article 15(6). False when an identification block exists but is incomplete or uses a data carrier; null when none exists. |
| `derived.manufacturerDetailsComplete` | boolean or null | - | Article 15(6). True when the manufacturer record has a name or trade name or trade mark, a postal address recorded as a single point of contact (`isCentralContactPoint`) and the information medium (a QR code or other data carrier is allowed here); false when linked but incomplete or when the postal address is stated not to be a single contact point; null when no manufacturer is linked, and **null when the address is complete and nobody has stated whether it is the single point of contact** (the statement is recorded per operator in `economic_operator_contact_points`, migration 048, through `POST /v1/economic-operators/:id/contact-point`; an operator recorded before 048 has none, and no value is assumed for it). |
| `derived.emptySpaceRatio` | number or null | ratio 0..1 | Exists today. Article 24(3) definition: (total volume minus volume of the sales packaging inside) divided by total volume, filler counted as empty space. |

### Operator-duty inputs (package 2026.12.5)

Twenty-three further input names, all `derived.` and all new. Same law as above: a value the product does not have is `null`, never `0` and never `false`; a flag is a boolean and a count is a number; nothing is computed inside the assessment engine.

| Input | Type | Used by | Null when |
|---|---|---|---|
| `derived.correctiveMeasureRecordedForFinding` | boolean | PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED | nothing is failing, no measure is recorded, or the only candidate has no date; false when every measure precedes the finding |
| `derived.failingFindingCount` | number | condition of PPWR-ART15-8-CORRECTIVE-MEASURE-RECORDED | no earlier assessment against a rule based on Articles 5 to 12 exists |
| `derived.correctiveMeasureCount` | number | condition of PPWR-ART15-8-AUTHORITIES-INFORMED | never (0 is a real count) |
| `derived.correctiveMeasureAuthoritiesInformed` | boolean | PPWR-ART15-8-AUTHORITIES-INFORMED | no corrective measure, no valid market code, or no notification for a market; false when a notification does not state both facts |
| `derived.authorityRequestCount` | number | condition of PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME | never |
| `derived.authorityRequestsAnsweredInTime` | boolean | PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME | no request recorded; an open request not yet due does not make it false |
| `derived.authorityResponsesComplete` | boolean | PPWR-ART15-10-AUTHORITY-REQUEST-ANSWERED-IN-TIME | no request, or one that is not yet due and not yet answered completely; false when the due date passed without a complete answer |
| `derived.supplierInformationProvided` | boolean | PPWR-ART16-SUPPLIER-INFORMATION-PROVIDED | no components, a component without a supplier, or a supplier with no file or one under review; false when every file of a supplier was refused or has expired |
| `derived.authorisedRepresentativeDesignated` | boolean | condition of both Article 17 rules | operator roles not recorded |
| `derived.authorisedRepresentativeMandateCurrent` | boolean | PPWR-ART17-MANDATE-CURRENT | no mandate record |
| `derived.authorisedRepresentativeMandateScopeLawful` | boolean | PPWR-ART17-MANDATE-SCOPE-LAWFUL | no mandate, no statement about the reserved tasks (`excludesReservedTasks`, migration 063), or a scope that cites Article 15(1) against the statement; false when the statement says a reserved task is included |
| `derived.importerDesignated` | boolean | condition of both Article 18 rules | operator roles not recorded |
| `derived.importerVerificationsRecorded` | boolean | PPWR-ART18-IMPORTER-VERIFICATIONS | a verification of Article 18(2)(a) to (d) has no record; false when the latest statement, or the one standing on the day of the placing on the market, is not a confirmation |
| `derived.importerDetailsComplete` | boolean | PPWR-ART18-IMPORTER-DETAILS | no importer details recorded, or complete details whose medium nobody stated |
| `derived.distributorDesignated` | boolean | condition of PPWR-ART19-DISTRIBUTOR-VERIFICATIONS | operator roles not recorded |
| `derived.distributorVerificationsRecorded` | boolean | PPWR-ART19-DISTRIBUTOR-VERIFICATIONS | a verification of Article 19(2)(a) to (c) has no record; false when the latest statement is not a confirmation. No date is compared |
| `derived.deemedManufacturerTrigger` | boolean | condition of PPWR-ART21-DEEMED-PRODUCER | designation basis not recorded for any operator |
| `derived.deemedManufacturerObligationsAssigned` | boolean | PPWR-ART21-DEEMED-PRODUCER | the trigger does not hold, or no operator roles are recorded |
| `derived.technicalDocumentationComplete` | boolean | PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE | no technical documentation record; false names the missing Annex VII elements (`computeTechnicalDocumentationCompleteness`) |
| `derived.euDeclarationSigned` | boolean | PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE | no declaration record; false when none belongs to the current documentation version or the latest carries no dated, named signature |
| `derived.documentationRetentionObserved` | boolean | PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE | no documentation record, no date of placing on the market, or reusability not recorded; false when the recorded `retain_until` ends before 5 years (single-use) or 10 years (reusable) from the date of placing on the market (`computeDocumentationRetention`) |
| `derived.reassessmentRequiredChangeCount` | number | condition of PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE | never (0 is a real count of current `packaging_change_log` entries with `reassessment_required`; it does not prove that nothing changed) |
| `derived.reassessmentLinkedAfterChange` | boolean | PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE | no entry requires a re-assessment, or a linked run has no known date; false when a required entry has no linked run or the run is dated before the change (`computeChangeReassessment`) |
| `derived.deemedManufacturerFactCount` | number | PPWR-ART21-DEEMED-PRODUCER | never (0 is a real count of recorded facts) |
| `derived.chainOfCustodyRecorded` | boolean | PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED | no transfer is recorded on or before the assessment day |
| `derived.chainOfCustodyRetentionObserved` | boolean | PPWR-ART22-CHAIN-OF-CUSTODY-RECORDED | no transfer, or a transfer whose reusability or retention date is not recorded |
| `derived.substancesAssessmentRecorded` | boolean | PPWR-ART5-1-SUBSTANCE-ASSESSMENT-PRESENT | no assessment dated on or before the assessment day, or its file is still waiting for review or scan |
| `derived.reusableConditionsComplete` | boolean | PPWR-ART11-1-REUSABLE-CONDITIONS-RECORDED | at least one of the nine conditions has no record and none is stated as not met; false when one is stated as not met |
| `derived.recycledContentCategory` | text | condition of the four PPWR-ART7-1 rules | a component's plastic status or mass, the beverage-bottle fact, the contact sensitivity or the PET reading is not established |
| `derived.prohibitedFormatUnexemptedMarketCount` | number | PPWR-ART25-PROHIBITED-FORMATS | the format class is not established, no market is known, or a derogation cannot be shown to be in force and no State is already uncovered |
| `derived.prohibitedFormatUnexemptedMarkets` | list of country codes | PPWR-ART25-PROHIBITED-FORMATS (named in the finding) | as the count |

The test `packages/rule-packages/test/k1-package.test.mjs` pins this list to the inputs the package reads.

### Stored fields behind the derived inputs (to implement exactly)

Per packaging component (`componentRef` is the bill-of-materials line):

| Field | Type | Unit | Source of declaration |
|---|---|---|---|
| `substances.heavyMetals.leadMgPerKg`, `.cadmiumMgPerKg`, `.mercuryMgPerKg`, `.hexavalentChromiumMgPerKg` | decimal, null | mg/kg | supplier declaration, laboratory report, or producer's own measurement |
| `substances.heavyMetals.<metal>Qualifier` | enum `EXACT`, `BELOW_QUANTIFICATION_LIMIT` | - | same |
| `substances.heavyMetals.<metal>QuantificationLimitMgPerKg` | decimal, null | mg/kg | laboratory report |
| `substances.heavyMetals.declarationSource` | enum `SUPPLIER_DECLARATION`, `LABORATORY_REPORT`, `PRODUCER_MEASUREMENT` | - | recorded by the user |
| `substances.heavyMetals.evidenceId` | evidence id | - | links the `HEAVY_METALS_DECLARATION` evidence |
| `substances.foodContact` | boolean, null | - | producer record or supplier declaration |
| `substances.foodContactBasis` | enum `INTENDED_USE_RECORD`, `SUPPLIER_DECLARATION`, `PRODUCER_DECLARATION` | - | recorded by the user |
| `substances.totalFluorineMgPerKg` | decimal, null | mg/kg | laboratory report (documentary trigger above 50 mg/kg; not a PFAS result) |

PFAS results, one row per measurement (`substances.pfas.measurements[]`):

| Field | Type | Unit | Source of declaration |
|---|---|---|---|
| `sampleId`, `componentRef` | text | - | laboratory report |
| `substanceName`, `casNumber` | text, null | - | laboratory report |
| `analysisType` | enum `TARGETED`, `TOTAL_FLUORINE`, `ORGANIC_FLUORINE_PYROLYSIS`, `TOP_ASSAY`, `OTHER` | - | laboratory report |
| `resultValue` | decimal | per `resultUnit` | laboratory report |
| `resultUnit` | enum `UG_PER_KG` (ppb), `MG_PER_KG` (ppm) | - | laboratory report |
| `valueQualifier`, `quantificationLimit` | enum `EXACT`, `BELOW_QUANTIFICATION_LIMIT`; decimal | per `resultUnit` | laboratory report |
| `includesPolymericPfas` | boolean | - | laboratory report |
| `expandedUncertainty` | decimal, null | per `resultUnit` | laboratory report; stored, not applied (open point 3) |
| `laboratoryAccredited`, `accreditationReference` | boolean; text | - | laboratory report |
| `measuredAt` | date | - | laboratory report |
| `evidenceId` | evidence id | - | links the `PFAS_FOOD_CONTACT_DECLARATION` evidence |

Aggregation: different samples with one result at or above a limit give the worst case (non-compliant); the same substance in the same sample with results on both sides of a limit gives null (inconclusive, human review); an expired result is ignored; no fresh result gives null.

Environmental claims, per packaging (`claims.environmental.items[]`) and the attestation:

| Field | Type | Unit | Source of declaration |
|---|---|---|---|
| `claims.environmental.reviewed`, `.reviewedAt`, `.reviewedBy` | boolean; date; user id | - | recorded by the user |
| `claimId`, `claimText` | text | - | the producer |
| `characteristic` | text or code | - | the producer |
| `scope` | enum `PACKAGING_UNIT`, `PART_OF_PACKAGING_UNIT`, `ALL_PACKAGING_OF_OPERATOR` | - | the producer |
| `partReference` | text, required when `scope` is `PART_OF_PACKAGING_UNIT` | - | the producer |
| `declaredBeyondMinimum` | boolean | - | the producer |
| `minimumRequirementReference` | text (act and article exceeded) | - | the producer |
| `criterionOrMethodReference` | text | - | the producer |
| `evidenceId` | evidence id, null | - | substantiation in the technical documentation |

Identification and producer, per packaging:

| Field | Type | Unit | Source of declaration |
|---|---|---|---|
| `identification.element` | text | - | the producer |
| `identification.elementKind` | enum `TYPE_NUMBER`, `BATCH_NUMBER`, `SERIAL_NUMBER`, `OTHER_IDENTIFIER` | - | the producer |
| `identification.medium` | enum `ON_PACKAGING`, `DATA_CARRIER`, `ACCOMPANYING_DOCUMENT` | - | the producer; only the first and, with a recorded size-or-nature reason, the third satisfy Article 15(5) |
| `manufacturer.economicOperatorId` | id of the economic operator | - | existing operator register |
| `manufacturer.name`, `manufacturer.tradeNameOrTrademark` | text | - | the producer |
| `manufacturer.postalAddress` | text; flag `isCentralContactPoint` | - | the producer |
| `manufacturer.electronicContact` | text, null (optional in the check) | - | the producer |
| `manufacturer.informationMedium` | enum `ON_PACKAGING`, `QR_OR_DATA_CARRIER`, `ARTICLE_12_DATA_CARRIER_INFORMATION`, `ACCOMPANYING_DOCUMENT` | - | the producer |

Optional, for the open points: `packaging.placedOnMarketDate` (date) and `emptySpace.exemption` (enum `NONE`, `SALES_PACKAGING_USED_AS_ECOMMERCE`, `REUSABLE_IN_REUSE_SYSTEM`).

## Input conditions in `applicability`

`applicability` has three keys: `countries`, `packagingTypes` and `inputConditions`. Any other key is refused when the package is loaded (a misspelt key would otherwise widen the rule without a word). `inputConditions` is a list of conditions on the inputs of the assessment; all of them must hold:

```json
"applicability": {
  "countries": [],
  "packagingTypes": [],
  "inputConditions": [
    { "id": "food-contact-only", "input": "substances.foodContact", "operator": "eq", "value": true }
  ]
}
```

Each condition has `id` (unique in the rule), `input`, `operator` (the same closed list as a check: `eq`, `neq`, `gte`, `gt`, `lte`, `lt`, `includes`) and `value` (a string, boolean or finite number; a number for the ordering operators; never null). A condition is data: nothing in it is evaluated. Validation refuses a condition on an input that is not in the rule's `requiredInputs`, an unknown operator, a malformed condition and a duplicate id.

| Input of the packaging | Result of the rule |
|---|---|
| a condition is definitely false (`substances.foodContact` = false) | `NOT_APPLICABLE`; trace entry `input_condition_not_met` with `passed: true`; no gap, and a gap opened by an earlier run is closed |
| an input is null, absent or empty (`substances.foodContact` = null) | the rule stays in scope: `UNKNOWN` with a gap naming the input, never `NOT_APPLICABLE` |
| an input is present but cannot be compared (a string where a boolean is expected) | `UNKNOWN` with a gap naming the input (`applicability_condition_unresolved`) |
| every condition holds (`substances.foodContact` = true) | the checks decide: `PASS`, `FAIL` or, for missing data or evidence, `UNKNOWN` |

A conjunction with a definitely false member is `NOT_APPLICABLE` even if another member is unresolved. Date, country and packaging-type scope are applied first by the engine and keep their reasons. NOT_APPLICABLE requires a positive finding: no data is never read as "does not apply", which is the rule of the whole data layer (missing data is null, never false). The conditions are part of the signed package content and of a rule version's deciding content, so changing one is a new rule version.

Where it runs: `evaluateInputConditions` is in `packages/rule-packages/src/index.mjs`; `evaluateRuleForPackaging` in `apps/api/src/assessment-service.mjs` applies it around `evaluateAssessment`. A build without this code ignores the condition and evaluates the rule for every packaging (UNKNOWN outside food contact), which is the older behaviour and not wrong in the dangerous direction.

The PFAS data guard stays: `computePfas` still returns null figures when food contact is not `true`. Rule 1.0.0 has no condition, and a deployment holding only that version would otherwise report a packaging recorded as not food contact as FAIL.

## Engine limitations this pack runs into (not changed here)

1. **Conditions on an input in `applicability` exist since the PFAS 2.0.0 rules (package 2026.12.3).** See "Input conditions in `applicability`" below. The PFAS rules are restricted to food-contact packaging by `substances.foodContact` `eq` true. Article 24(5) and the placing date are still not expressed, because the data they need is not recorded.
2. **Explanation keys.** Nine keys are new: `assessment.k1.heavy_metals.sum_limit`, `assessment.k1.heavy_metals.limit_enforceable`, `assessment.k1.pfas.single_limit`, `assessment.k1.pfas.sum_limit`, `assessment.k1.pfas.total_limit`, `assessment.k1.environmental_claims.beyond_minimum`, `assessment.k1.environmental_claims.scope_stated`, `assessment.k1.identification.element_present`, `assessment.k1.manufacturer.details_complete`. A key the product does not know reaches the dossier verbatim; EN/PL/DE sentences belong in `apps/api/src/dossier-service.mjs` and are not part of this change. Article 24 reuses the existing `assessment.empty_space.maximum`. Package 2026.12.4 adds eleven more, with no sentence yet in `apps/api/src/dossier-service.mjs`: `assessment.k1.corrective_measure.recorded`, `assessment.k1.corrective_measure.authorities_informed`, `assessment.k1.authority_request.answered_in_time`, `assessment.k1.authority_request.response_complete`, `assessment.k1.supplier_information.provided`, `assessment.k1.authorised_representative.mandate_current`, `assessment.k1.authorised_representative.scope_lawful`, `assessment.k1.importer.verifications_recorded`, `assessment.k1.importer.details_complete`, `assessment.k1.distributor.verifications_recorded`, `assessment.k1.deemed_manufacturer.obligations_assigned`.
3. **Drafts are evaluated.** `selectApplicableRules` includes drafts by default, so after loading this package the eight rules in force on 2026-12-21 (heavy metals in version 2.0.0) produce results.
4. **The derogation is still expressed as an input, not as a condition.** Heavy metals 2.0.0 reads `derived.heavyMetalsLimitEnforceable`, which is true or null and never false (a false would be turned into FAIL by the check). Moving it to `applicability.inputConditions` is now possible and needs a version 3.0.0 of that rule with a data contract that supplies a definite false for packaging under the derogation; that change is not made here. Until then the derogation answers UNKNOWN with the input named. The results are marked draft in the dossier.

## Maintenance

Package 2026.12.4 added the ten operator-duty rules as new rules in version 1.0.0; package 2026.12.5 adds two more (`PPWR-ART15-TECHNICAL-DOCUMENTATION-COMPLETE`, `PPWR-ART15-4-REASSESSMENT-AFTER-CHANGE`) in version 1.0.0; no existing rule is changed. The version is bumped, not edited in place, because a stored assessment names the package version it ran under.

A change to a threshold, an input or an applicability is a new rule version, never an edit (heavy metals 2.0.0 and the PFAS 2.0.0 rules are such cases; version 1.0.0 stays). The PFAS 2.0.0 rules keep the effective date of 1.0.0 because the law did not change, only the scope the engine can express; with equal precedence and date the higher version is selected. The text-only corrections of 2026.12.2 to the other rules were made in place because package 2026.12.1 was an unpublished draft and no code computes their inputs (an assessment stored under a version was decided by exactly its content). The Article 14 2.0.0 rules (package 2026.12.3) add one required evidence type, `ENVIRONMENTAL_CLAIM_SUBSTANTIATION`, to both rules: version 1.0.0 required none, so a claim with no substantiation at all passed the check, although Article 14 requires the claim to be substantiated (the proof belongs in the technical documentation, Annex VII). They keep the date of 1.0.0 for the same reason as the PFAS rules (the law did not change) and are selected over it by the higher version, so no assessment dated from 2026-08-12 runs under the version without the evidence; version 1.0.0 stays because stored assessments name it. The evidence type is a product-level name for the substantiation file attached to the packaging; the rule requires that one is accepted and cannot judge whether it supports the claim. Without it the outcome is UNKNOWN naming the missing evidence (proved in `k1-package.test.mjs`, with a control showing 1.0.0 passing the same claim). Withdraw a rule by publishing a version with status `withdrawn`. Approval of a rule (`approved`) is a human act after legal review and is not performed by this repository.
