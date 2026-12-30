# ADR 0009: Registers as records of the operator in the frozen review and the dossier

Status: accepted (release 2.3.0, migrations 133 and 134).

## Decision

- The entries in force (nothing replaces them) of an attached register form the section `operatorRecords` of a frozen review. The section is present only when there is an entry. A review with the section is in dossier schema 2.1.0; one without stays 2.0.0 and is unchanged (decision D-AI-127).
- An entry is a statement of the operator. It carries no rule, outcome, effect or status; the validator refuses one that does.
- The database reads the registers with one function for the freeze and for the record of the freeze. The dossier requires the section of the review to equal that record, as for every other section.
- The freeze reads the registers again after the review is written and refuses itself (`REVIEW_RECORDS_CHANGED`) when an entry was added in between.
- Personal data: a column listed as withheld never enters a review, its record, a dossier or a working report; only the names of the filled fields do. A dossier is a file handed to third parties, the value stays in the register under its permissions (data minimisation).
- Compatibility: a verifier of 2.1.0 or earlier refuses a 2.1.0 archive by name (`DOSSIER_SCHEMA_UNSUPPORTED`) instead of reporting a PDF it cannot reproduce. Archives of 1.0.0 and 2.0.0 verify as before.

## Attaching a further register

A register qualifies when its table is append-only and has `tenant_id`, `id`, `supersedes_id` and `created_at`. In a migration with a number above 134 (and above the one that creates the table):

```sql
SELECT openppwr_attach_dossier_register('my_register', 'my_register_table', 'Title', 'Tytuł', 'Titel', ARRAY['column_with_personal_data']);
```

The call checks the columns, grants the read to the owner of the functions and rebuilds the view over the attached registers. No change of the application is needed: the freeze, the record, the dossier and the working report take the entry from there. Every column except `tenant_id`, `seq`, `created_at` (given as `recordedAt`) and the withheld ones is included, so decide about personal data when attaching.

## Schema 2.2.0 (release 2.4.0, migration 135)

- The PDF of a review with entries names fields and referenced things in words. The verifier draws the PDF again from `dossier.json`, so the names are
  taken at the freeze into the item itself (`references`, part of the record of the freeze and compared like the rest), and the labels are a catalog
  fixed for the schema version (`packages/dossier/src/v2/record-labels.mjs`). Changing a word of it needs a new schema version.
- A withheld field is never resolved to a name. Schemas 2.0.0 and 2.1.0 are drawn as before.
