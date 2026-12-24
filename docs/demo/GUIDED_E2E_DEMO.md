# The canonical OpenPPWR Community demonstration

One scenario, run end to end, that shows what the product is for: a packaging portfolio is assessed
against a rule set, the failures are given owners and fixed, the review is frozen, and an evidence
package comes out that a third party can verify.

It takes about fifteen minutes. Everything in it is fictional ACME data.

## Before you start

You need a running Community deployment with demonstration sign-in enabled
(`OPENPPWR_DEMO_LOGIN=true`). Open `/en/app`, `/pl/app` or `/de/app`. The **Demonstration accounts**
panel lists the roles; each card fills in the sign-in form.

This page walks the whole workflow from an empty environment, so that every stage is seen once. A
deployment set up with `openppwr-installer bootstrap-acme` is **not** empty: it already holds the 28
packaging records of `acme-import-valid.json`, one accepted supplier declaration per supplier and one
assessment. Version 2.0.0 promises no figure for that assessment, because it depends on the rule package in
force. If that is your deployment, start at step 5 and read the figures you get, or reset the tenant where
the reset control is offered (it is hidden on openppwr.eu).

**Reset environment to initial state** empties the environment; it does not restore what
`bootstrap-acme` set up, and nothing re-seeds it afterwards. Use it only if you want to walk this page
from step 1.

## The scenario

The complete ACME portfolio is 32 packaging records: 28 in `acme-import-valid.json` and 4 more in
`acme-import-supplemental.csv`. The guide rule `OPENPPWR-DEMO-GUIDE` (format 2, one rule,
`docs/examples/demonstration-guide-rule-package.json`) asks that the recycled share of the plastic part,
worked out from the bill of materials, is at least 30 % for packaging of the levels sales and grouped. It
finds one hard failure and one item it cannot judge, both in materials: ACME-PKG-002 uses a plastic material
that states 10 % recycled content, and for ACME-PKG-006 a material does not state whether it is a plastic.
Version 2 stores no recycled share on a packaging, so the cause is corrected in the two materials. Both are fixed. The reassessed portfolio meets the demonstration rule everywhere
(this is a check of the sample data against a non-authoritative test rule, not a statement of legal compliance),
and only then can the review be frozen and a dossier produced.

| Stage | Rule check met | Rule check not met | Not determined | Not applicable |
| --- | --- | --- | --- | --- |
| First assessment | 20 | 1 | 1 | 10 |
| After remediation | 22 | 0 | 0 | 10 |

These counts are for all 32 records. The 4 supplemental records are all in rule scope; the figures of the 28
records alone are not promised.

The two blocking outcomes move to the rule check met in the data; the ten not-applicable results stay not applicable,
because a rule that does not apply to a packaging type does not become a pass when something else is
fixed.

## Walking it

### 1. Load the guide rule — *tenant administrator*

A new installation holds no rule. Sign in as the tenant administrator (the only role with `rules:manage`),
choose "Download the guide rule (one rule)" in the Rules section, pick the file with the file picker, load
it and load the rules list.

### 2. Import the portfolio — *packaging editor*

Sign in as the packaging editor and import `acme-import-valid.json` — 28 records — then
`acme-import-supplemental.csv` for the remaining 4. An import can be tried first as a dry run. The idempotency
key means a repeated import is recognised rather than duplicated: submit the same payload twice and the second
call reports the first result. On a deployment set up by `bootstrap-acme` the JSON half is already done; import
only the CSV.

### 3. Read the catalogue — *any role*

Load the catalogue summary and open packaging, materials, components, bills of materials and
suppliers. This is the data the assessment will run against.

### 4. Upload evidence — *evidence contributor*

Sign in as the evidence contributor, load the evidence requirements and upload a document against
one. The upload is accepted with `202`: it is scanned for malware before it becomes usable, and the
scan status moves from *awaiting scan* to *no threat found*. Nothing is trusted until it has been
scanned — a failed or timed-out scan leaves the document quarantined rather than available.

Uploading a second document against the same requirement creates **version 2**. Version 1 stays,
marked superseded, and can no longer be approved. History is kept; it is not overwritten.

### 5. Approve the evidence — *evidence reviewer*

Sign in as the evidence reviewer and approve the uploaded document. The contributor cannot approve
their own upload, and the reviewer cannot upload — the separation is enforced by the server, not by
hiding buttons.

### 6. Assess — *compliance manager*

Sign in as the compliance manager and run the assessment. It is a job in the background: the request is
accepted, the screen shows its progress and the results appear when the assessor has computed them and the verifier has confirmed them. The result is
the first row of the table above: 20 rule checks met in the data, 1 not met, 1 not determined, 10 not
applicable. Attempting the freeze now is refused with `409 READY_FOR_REVIEW_BLOCKED` and the list of the
two open gaps.

### 7. Fix what failed — *compliance manager*

Each blocking outcome becomes a gap, and the cause sits in a material. There is no field to type a recycled
share into. Open Data exchange, Update master data, and import `acme-correction-materials.json` from the
Downloads page: it states ACME-MAT-016 with 40 % recycled content and ACME-MAT-014 as not a plastic. The
preview lists exactly the two packaging records that use these materials, ACME-PKG-002 and ACME-PKG-006;
answer both questions of the decision under Article 15(4) for each of them and confirm the write. A
packaging editor is told it cannot save the decision.

For each gap that is still open: assign an owner, record the remediation, then reassess that gap. A gap that
the reassessment requested by the update has already closed needs no further step. The outcome moves to
"rule check met in the data".

Reassessment is per gap and deliberate, and it runs for the subject of the gap only. The record shows who
decided that a specific finding was resolved, and when.

### 8. Run the assessment again, in full — *compliance manager*

The correction changed records after the last full assessment, so a freeze is refused as stale
(`409 READY_FOR_REVIEW_STALE`) until a full, fresh assessment has been run. It reads the second row of the
table above: 22 / 0 / 0 / 10.

### 9. Freeze the review — *compliance manager*

Freeze the review (a job in the background, like the assessment). This fails with
`409 READY_FOR_REVIEW_BLOCKED` while any gap is still open, with `409 READY_FOR_REVIEW_STALE` while the
assessment is not current, and with `409 READY_FOR_REVIEW_INCOMPLETE` if a packaging record carries no current
assessment at all — you cannot freeze a review that is not finished. Once frozen, the snapshot is immutable.

### 10. Generate and collect the dossier — *compliance manager*

Generate the dossier. Four artifacts are produced from the frozen snapshot:

| Artifact | What it is for |
| --- | --- |
| Structured data (JSON) | Machine-readable record of the frozen review |
| Review report (PDF) | The human-readable report |
| Complete evidence package (ZIP) | Report, data and every approved evidence file |
| SHA-256 checksum manifest | Lets anyone verify the package was not altered |

Download each one. The role that generated the dossier can retrieve it, and so can the read-only
auditor.

### 11. Verify — *read-only auditor*

Sign in as the read-only auditor and verify the audit chain. Every action in this walkthrough is a
hash-chained entry; verification proves none of them was altered or removed after the fact. The
auditor can confirm all of it and change none of it.

## The same portfolio against the four demonstration rules

The sample data also carries the figures the four rules of `docs/examples/demonstration-rule-package-2.json` (format 2) read: the mass of
every packaging record, the volume and occupied volume of the grouped, transport and e-commerce records, and the plastic status and
recycled share of every material. The rules and their thresholds are unchanged. They are data-quality checks of the sample, not
statements of legal compliance. This path produces a dossier from a clean environment (the CSV file carries mass but no volumes, so
use the JSON file and the supplemental CSV).

1. **Reset** the environment where the reset control is offered (it is hidden on openppwr.eu; a new installation is already empty).
   Load the demonstration rule package as tenant administrator: "Download the demonstration rule package (four rules)" in the
   Rules section, choose the file, load it.
2. **Import** `acme-import-valid.json` (28 records) and `acme-import-supplemental.csv` (4 records): 32 packaging records.
3. **Evidence**: one declaration of recycled content per supplier (four uploads), scanned and accepted by the reviewer.
4. **Assess**, as a job in the background. Four rules over 32 records give 128 results:

   | Stage | Met | Not met | Not determined | Not applicable |
   | --- | --- | --- | --- | --- |
   | First assessment (evidence accepted) | 79 | 3 | 4 | 42 |
   | After the seven gaps are closed and the assessment is run again in full | 86 | 0 | 0 | 42 |

   (The 42 not-applicable results are the rule scopes: the recycled-content rule skips transport and reusable records, the volume
   rules skip sales and reusable records. They stay not applicable.)
5. **Close the seven open gaps** (six records), each by the way a visitor really has:

   | Record | Rule | What is wrong | Way to close it |
   | --- | --- | --- | --- |
   | ACME-PKG-002 | recycled share | the share worked out from the bill of materials is below 30 % (material ACME-MAT-016 states 10 %) | master data update with `acme-correction-materials.json` (ACME-MAT-016: 40 %) |
   | ACME-PKG-006 | recycled share | a material (ACME-MAT-014) does not state whether it is a plastic, so the share cannot be worked out | master data update with `acme-correction-materials.json` (ACME-MAT-014: not a plastic) |
   | ACME-PKG-007 | mass balance | states no mass | master data update: mass 50 g |
   | ACME-PKG-009 | mass balance | states 3 % more than its components weigh | master data update: mass 14.5 g |
   | ACME-PKG-015 | empty space | 60 % empty against the 50 % limit | master data update: content volume 1190 cm3 |
   | ACME-PKG-021 | empty space and containment | states no volume | master data update: volume 2000 cm3, content volume 1400 cm3 |

   The correction file is one master data update that changes exactly two packaging records and needs a decision under Article 15(4)
   for each. For each gap that is still open: assign an owner, record the remediation, reassess the gap; a gap that the
   reassessment requested by an update has already closed needs no further step. Evidence is the other way: until a supplier's
   declaration is accepted, every record of that supplier is not determined for the recycled-content rule.
   Then **run the assessment again in full**: the updates changed records after the last full assessment, and the freeze is
   refused as stale (`409 READY_FOR_REVIEW_STALE`) until it has been.
6. **Freeze** the review: refused with `409 READY_FOR_REVIEW_BLOCKED` and the list of open gaps until step 5 is done, then accepted.
7. **Generate the dossier** (four artifacts) and verify the SHA-256 of each download.

The test `apps/api/test/acme-full-rule-sets.integration.test.mjs` runs this whole path through the API, from the reset to the sums.
The reference numbers above are asserted there; a change of the sample data fails that test until these figures are corrected on purpose.

## What the demonstration is meant to show

- **Evidence is scanned before it counts.** A document that cannot be scanned cleanly is quarantined,
  not accepted.
- **Roles are separated by the server.** Uploading, approving and freezing are different
  responsibilities, enforced per request.
- **A review cannot be frozen while findings are open.** The freeze is a real gate.
- **The dossier is verifiable by someone who does not trust you.** The manifest is the point.
- **The record is tamper-evident.** The audit chain is verifiable by a role that cannot write to it.

## What it deliberately does not show

The dataset is fictional and the deployment is self-hosted and single-tenant. Multi-tenant operation,
managed hosting, upstream system connectors, maintained regulatory rule content and support
commitments are not part of Community and are not demonstrated here.

## Resetting

**Reset environment to initial state** clears imported packaging, evidence, assessments, gaps and
dossiers. Tenants, identities, sign-in accounts and the audit history are preserved, so the reset
cannot lock you out of the environment it just cleared.

"Initial state" means empty. It is not the state `bootstrap-acme` left behind, and nothing re-seeds it:
bootstrap is a one-time, whole-deployment operation and the API refuses it once a tenant exists. After
a reset the environment is rebuilt by hand from the sample files on the Downloads page.
