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
deployment set up with `openppwr-installer bootstrap-acme` is **not** empty: it already holds 28 of the
32 packaging records, four accepted supplier declarations and one assessment reading 16 / 1 / 1 / 10,
with the same two blocking findings open. If that is your deployment, start at step 6 — the shortest
honest path to a dossier — and read
[the reference workflow](../user/REFERENCE_WORKFLOW.md) for the figures a fresh install starts with.

**Reset environment to initial state** empties the environment; it does not restore what
`bootstrap-acme` set up, and nothing re-seeds it afterwards. Use it only if you want to walk this page
from step 1.

## The scenario

The complete ACME portfolio is 32 packaging records: 28 in `acme-import-valid.json` and 4 more in
`acme-import-supplemental.csv`. The rule set finds one hard failure and one item it cannot judge
because a supplier document is missing. Both are fixed. The reassessed portfolio meets the demonstration rule everywhere
(this is a check of the sample data against a non-authoritative test rule, not a statement of legal compliance),
and only then can the review be frozen and a dossier produced.

| Stage | Rule check met | Rule check not met | Not determined | Not applicable |
| --- | --- | --- | --- | --- |
| First assessment | 20 | 1 | 1 | 10 |
| After remediation | 22 | 0 | 0 | 10 |

These counts are for all 32 records. Import only the JSON file and the same run reads 16 / 1 / 1 / 10
and then 18 / 0 / 0 / 10: the 4 supplemental records are all in rule scope, so they add four passes and
move nothing else.

The two blocking outcomes move to the rule check met in the data; the ten not-applicable results stay not applicable,
because a rule that does not apply to a packaging type does not become a pass when something else is
fixed.

## Walking it

### 1. Import the portfolio — *packaging editor*

Sign in as the packaging editor and import `acme-import-valid.json` — 28 records — then
`acme-import-supplemental.csv` for the remaining 4. The idempotency key means a repeated import is
recognised rather than duplicated: submit the same payload twice and the second call reports the first
result. On a deployment set up by `bootstrap-acme` the JSON half is already done; import only the CSV.

### 2. Read the catalogue — *any role*

Load the catalogue summary and open packaging, materials, components, bills of materials and
suppliers. This is the data the assessment will run against.

### 3. Upload evidence — *evidence contributor*

Sign in as the evidence contributor, load the evidence requirements and upload a document against
one. The upload is accepted with `202`: it is scanned for malware before it becomes usable, and the
scan status moves from *awaiting scan* to *no threat found*. Nothing is trusted until it has been
scanned — a failed or timed-out scan leaves the document quarantined rather than available.

Uploading a second document against the same requirement creates **version 2**. Version 1 stays,
marked superseded, and can no longer be approved. History is kept; it is not overwritten.

### 4. Approve the evidence — *evidence reviewer*

Sign in as the evidence reviewer and approve the uploaded document. The contributor cannot approve
their own upload, and the reviewer cannot upload — the separation is enforced by the server, not by
hiding buttons.

### 5. Assess — *compliance manager*

Sign in as the compliance manager and run the assessment. The result is the first row of the table
above: 20 rule checks met in the data, 1 not met, 1 not determined, 10 not applicable.

### 6. Fix what failed — *compliance manager*

Each blocking outcome becomes a gap. For each one: assign an owner, record the remediation, then
reassess that gap. The outcome moves to "rule check met in the data".

Reassessment is per gap and deliberate. Nothing is silently re-run in the background, so the record
shows who decided that a specific finding was resolved, and when.

### 7. Freeze the review — *compliance manager*

Freeze the review. This fails with `409 READY_FOR_REVIEW_BLOCKED` while any gap is still open, and
with `409 READY_FOR_REVIEW_INCOMPLETE` if a packaging record carries no current assessment at all —
you cannot freeze a review that is not finished. Once frozen, the snapshot is immutable.

### 8. Generate and collect the dossier — *compliance manager*

Generate the dossier. Four artifacts are produced from the frozen snapshot:

| Artifact | What it is for |
| --- | --- |
| Structured data (JSON) | Machine-readable record of the frozen review |
| Review report (PDF) | The human-readable report |
| Complete evidence package (ZIP) | Report, data and every approved evidence file |
| SHA-256 checksum manifest | Lets anyone verify the package was not altered |

Download each one. The role that generated the dossier can retrieve it, and so can the read-only
auditor.

### 9. Verify — *read-only auditor*

Sign in as the read-only auditor and verify the audit chain. Every action in this walkthrough is a
hash-chained entry; verification proves none of them was altered or removed after the fact. The
auditor can confirm all of it and change none of it.

## The same portfolio against the four demonstration rules

The sample data also carries the figures the four rules of `docs/examples/demonstration-rule-package.json` read: the mass of
every packaging record, the volume and occupied volume of the grouped, transport and e-commerce records, and the plastic status and
recycled share of every material. The rules and their thresholds are unchanged. They are data-quality checks of the sample, not
statements of legal compliance. This path produces a dossier from a clean environment (the CSV file carries mass but no volumes, so
use the JSON file and the supplemental CSV).

1. **Reset** the environment (or start from an installation of an earlier version: the reset removes everything the earlier sample
   left, and the new sample is imported afterwards). Load the demonstration rule package (*rule manager*).
2. **Import** `acme-import-valid.json` (28 records) and `acme-import-supplemental.csv` (4 records): 32 packaging records.
3. **Evidence**: one declaration of recycled content per supplier (four uploads), scanned and accepted by the reviewer.
4. **Assess**. Four rules over 32 records give 128 results:

   | Stage | Met | Not met | Not determined | Not applicable |
   | --- | --- | --- | --- | --- |
   | Before the evidence is accepted | 59 | 2 | 25 | 42 |
   | First assessment (evidence accepted) | 79 | 3 | 4 | 42 |
   | After the seven gaps are closed | 86 | 0 | 0 | 42 |

   (The 42 not-applicable results are the rule scopes: the recycled-content rule skips transport and reusable records, the volume
   rules skip sales and reusable records. They stay not applicable.)
5. **Close the seven open gaps** (six records), each by the way a visitor really has:

   | Record | Rule | What is wrong | Way to close it |
   | --- | --- | --- | --- |
   | ACME-PKG-002 | recycled consistency | declares 5 %, the bill of materials computes 40 % | remediate: correct the recycled content to 40 |
   | ACME-PKG-006 | recycled consistency | declares nothing | remediate: state 40 |
   | ACME-PKG-007 | mass balance | states no mass | master data update: mass 50 g |
   | ACME-PKG-009 | mass balance | states 3 % more than its components weigh | master data update: mass 14.5 g |
   | ACME-PKG-015 | empty space | 60 % empty against the 50 % limit | master data update: content volume 1190 cm3 |
   | ACME-PKG-021 | empty space and containment | states no volume | master data update: volume 2000 cm3, content volume 1400 cm3 |

   For each gap: assign an owner, record the remediation, reassess the gap. Evidence is the third way: until a supplier's declaration
   is accepted, every record of that supplier is not determined for the recycled-content rule.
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
