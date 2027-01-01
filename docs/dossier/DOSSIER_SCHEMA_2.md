# OpenPPWR Community Dossier Schema 2.0.0 to 2.4.0

Status: schema `2.0.0`, written by releases from 2.0.0. The schema of `1.0.0` stays valid forever: `DOSSIER_SCHEMA.md` describes it, and
its program (`packages/dossier/src/v1`) is frozen. A dossier is rendered and verified by the program of the `schemaVersion` written in
its own snapshot or archive, never by the version of the code that runs.

## Schema 2.4.0: a PDF in words (from 2.6.0)

Every review frozen from 2.6.0 on is written in schema `2.4.0`, with or without operator records and `subjectNames`. It holds what the earlier
versions hold. Its PDF writes the kind and fields of a subject, the outcome of a result and the state of a gap as words in the language of the
dossier, with the identifier in brackets beside a name. A verifier of 2.5.x or earlier refuses a `2.4.0` archive by name; verify it with 2.6.0
or later. A review frozen before the upgrade keeps its schema and its bytes.

## Schema 2.3.0: names of the operators a review is about (from 2.5.0)

A review with a result, gap or stated infringement about an operator is written in schema `2.3.0`, with or without operator records. It holds
what `2.2.0` holds and `subjectNames`: the `id` and legal `name` of each such operator, taken at the freeze and compared with the record of the
freeze. The PDF names the operator instead of its identifier. A verifier of 2.4.x or earlier refuses a `2.3.0` archive by name; verify it with
2.5.0 or later.

## Schema 2.2.0: operator records that read as text (from 2.4.0)

A review with entries of the registers that is frozen from 2.4.0 on is written in schema `2.2.0`. It holds what `2.1.0` holds, and an entry may
carry `references`: the names, at the time of the freeze, of the operator, supplier, packaging and component identifiers in its record. The record
itself is unchanged. The PDF draws these names instead of the identifiers, a label instead of each field name and the words of closed lists, and names
the packaging of a result or a gap. The words are fixed for this schema version; a field added later is drawn under its own name.

A verifier of 2.3.x or earlier refuses a `2.2.0` archive by name (`DOSSIER_SCHEMA_UNSUPPORTED`); verify it with 2.4.0 or later. A review frozen
before the upgrade stays in the schema it was frozen in.

## Schema 2.1.0: operator records (2.3.x)

A review that holds entries of the registers of the operator is written in schema `2.1.0`: schema `2.0.0` plus the section `operatorRecords`
(`register`, `title`, `record`, optionally `withheldFields`). An entry is a statement of the operator and carries no rule, outcome, effect or
status. A review without entries stays in `2.0.0`, byte for byte as before. `2.0.0` with the section, or `2.1.0` without it, is refused.

A verifier of 2.1.0 or earlier refuses a `2.1.0` archive by name (`DOSSIER_SCHEMA_UNSUPPORTED`); verify it with 2.3.0 or later. Archives of
`1.0.0` and `2.0.0` verify as before. Everything said below about schema 2 holds for both versions.

## What changed against 1.0.0

| Field | Schema 1.0.0 | Schema 2.0.0 |
|---|---|---|
| `schemaVersion` | `1.0.0` | `2.0.0` |
| result (`assessments[]`) | about one packaging | about a **subject**: `subject: { kind, ...fields }` |
| gap (`gaps[]`) | about one packaging | the same `subject` |
| country, year | not a field of a result | in the subject (`country`, `year`) |
| effect | not present | `effect`: `binding` or `informational`, when the rule states it |
| `subjectKinds` | not present | sorted list of the kinds used in the snapshot (required) |
| `packaging[].legacy` | not present | optional block `{ country, packagingType, recycledContentPct }` of the pre-2.0.0 fields |
| `rules[].packageFormat` | not present | optional `rule-package-1` or `rule-package-2` |
| manifest | `{ algorithm, files }` | adds `manifestVersion`, `schemaVersion`, `locale`, `snapshotSha256`, `scope`, `description`, and `reviewNotice` for German |

`packagingId` stays on a result and on a gap whose subject is a packaging (`packaging`, `packaging_market`), equal to the one in the
subject; for every other kind it is `null` or absent.

## Subjects

| `kind` | Fields | Meaning |
|---|---|---|
| `packaging` | `packagingId` | one packaging |
| `packaging_market` | `packagingId`, `country` | one packaging in one country |
| `operator` | `operatorId` | one economic operator |
| `operator_market` | `operatorId`, `country` | one operator in one country |
| `operator_market_year` | `operatorId`, `country`, `year` | one operator in one country and calendar year |
| `plant_year` | `operatorId`, `plantCode`, `year` | one plant in one year |

`country` is two capital letters, `year` a four digit integer, `operatorId` a lower case UUID. A kind not in this table is not an error
(the list grows in compatible releases): the verifier reports a warning and does not judge its fields.

## Artifacts

- `dossier.json`: the snapshot, canonical (recursively key-sorted, two spaces, one trailing newline) plus `disclaimer`. The order of the
  arrays is part of the content and is covered by the hashes.
- `dossier.pdf`: summary in EN, PL or DE with fixed timestamps and an embedded font: the same snapshot gives the same bytes. It lists the
  explicit scope, then every result and every gap with its subject, rule, outcome and effect.
- `evidence/*`, `annex/<packaging id>/*`: as in 1.0.0.
- `checksum-manifest.json`: see below.
- ZIP: stored entries only, names with their folders.

## Manifest

```
{ algorithm: "SHA-256", description: { files, scope, title, verify },   // text in the language of the dossier
  files: [{ name, sha256, sizeBytes }],   // every file except the manifest, sorted by name
  locale, manifestVersion: 2, reviewNotice (German only), schemaVersion,
  scope: {...}, snapshotSha256 }
```

`snapshotSha256` is the SHA-256 of the canonical snapshot **without** `disclaimer`: the value stored with the frozen snapshot.

## Explicit scope

The scope states what the dossier covers, is written in the manifest and the PDF, and is recomputed from `dossier.json` by the verifier:
`assessmentCount`, `assessmentIdsSha256` (hash of the result identifiers in order), `gapCount`, `gapIds` (in order), `gapStatuses`,
`outcomes` (rules in force), `effects` (`binding` / `informational` / `unspecified`), `rules` (rule, version, standing), `subjectKinds`,
`subjectCounts`, `subjects` (each distinct subject once), `countries`, `years`, `historicalAssessmentCount`.
A result or gap removed, added, replaced, reordered, or moved to another country or year, no longer matches its scope.

## German dossier

Every German dossier carries `REQUIRES HUMAN DE REGULATORY REVIEW`: as a line of the PDF text, in the PDF information (`Keywords`), and in
the manifest (`reviewNotice`). The verifier refuses a German archive without it. The marker is never removed.

## Verification without a server

```
node packages/dossier/src/verify-cli.mjs ARCHIVE.zip [--snapshot-sha256 HEX] [--manifest-sha256 HEX] [--schema 1.0.0|2.0.0|2.1.0|2.2.0|2.3.0|2.4.0] [--json]
```

Exit 0 valid, 1 invalid (reasons printed), 2 wrong use. In code: `verifyDossierArchive(buffer, options)` from `@openppwr/dossier` (also
`@openppwr/dossier/verify`). It needs no database and no network and accepts the archives of 1.0.0 (names with `_` in place of `/`, with a
warning), 1.3.0, 1.4.0, 2.0.0 and 2.3.0 (schema 2.1.0) and 2.4.0 (schema 2.2.0).

### What is checked in every archive (no hash needed)

The archive is internally consistent: every file is listed with its size and SHA-256, nothing is missing or extra, the JSON is canonical,
the manifest agrees with the JSON (schema 2: snapshot hash, locale, scope, content rules, German marker). Beyond the manifest, against the
snapshot in `dossier.json`:

- **Evidence**: the files under `evidence/` are exactly the ones `evidence[]` lists, matched by SHA-256 (and size), in both directions. A
  replaced, removed or added file is `EVIDENCE_MISMATCH`, whatever the manifest says. An entry without a SHA-256 cannot be compared:
  warning `EVIDENCE_NOT_CONFIRMED`.
- **Disclaimer**: `disclaimer` is `organization.disclaimer` (the fiction notice when there is none); schema 1.0.0 archives from the first
  release may also carry the constant fiction notice. Otherwise `DISCLAIMER_MISMATCH`.
- **Annex**: each file belongs to a packaging of the snapshot and to a document version the snapshot records (`ANNEX_NOT_IN_SNAPSHOT`).
- **PDF**: re-rendered from `dossier.json` and compared byte for byte (schema 2 in a worker thread with a time and a memory limit; schema 1
  by its frozen renderer). Result field `pdfReproducible`.

### What a hash held outside the archive ties

Whoever rewrites JSON, PDF and manifest together produces a consistent archive. That is caught only by a value held outside it. Two can be
given, and `status` (also printed first by the command) says which of them matched:

| `status` | Given and matching | Tied | Not tied |
|---|---|---|---|
| `VALID_ANCHORED` | `--manifest-sha256`: SHA-256 of `checksum-manifest.json` as stored with the artifacts | every file of the archive, annex included | nothing inside the archive |
| `VALID_PARTLY_ANCHORED` | `--snapshot-sha256`: the hash stored with the frozen snapshot | the content of `dossier.json`, the evidence files, the disclaimer, the PDF (a difference is an **error** here, `PDF_NOT_REPRODUCED`) | the **annex documents**: the snapshot does not hold their bytes. Warning `ANNEX_NOT_BOUND` |
| `VALID_NOT_ANCHORED` | neither | consistency only | the origin of the archive (warning `NOT_ANCHORED`) |
| `INVALID` | | | |

With the manifest hash a PDF that differs from the re-rendered one is a warning (the manifest vouches for its bytes; another version of the PDF
library is the usual reason). If the drawing is refused (limits) or switched off, the PDF is reported as `PDF_NOT_CONFIRMED`, not passed
silently. A detached signature of the manifest (`ARTIFACT_INTEGRITY_AND_PROVENANCE.md`) answers the provenance question in the same way.

Refusals carry a code: `DOSSIER_SCHEMA_UNSUPPORTED` (unknown version, for instance `3.0.0`), `SCHEMA_VERSION_MISMATCH` (`--schema` differs),
`MANIFEST_FILES_MISMATCH`, `SNAPSHOT_HASH_MISMATCH`, `MANIFEST_HASH_MISMATCH`, `SCOPE_MISMATCH`, `GERMAN_MARKER_MISSING`, `EVIDENCE_MISMATCH`,
`DISCLAIMER_MISMATCH`, `ANNEX_NOT_IN_SNAPSHOT`, `PDF_NOT_REPRODUCED`, `FIELD_TOO_LONG`, `SUBJECT_*`, `ZIP_*`, and others.

### Limits

Text that is drawn into the PDF is limited before anything is drawn, by the builder and by the verifier: organization name 300 characters,
disclaimer 4000, an identifier or a subject field 256, a historical-rule warning 2000 (`FIELD_TOO_LONG`); an entry name of the archive 1024
bytes (`ZIP_NAME`). The PDF of schema 2 is drawn in a worker thread (`renderDossierPdf2Isolated`): 120 s, 384 MB, 120 million characters of the canonical JSON;
beyond that `DOSSIER_PDF_TIMED_OUT` (503), `DOSSIER_PDF_TOO_LARGE` (413) or `DOSSIER_PDF_RENDER_FAILED` (500), and the process keeps answering
other requests meanwhile.

## Compatibility rule

Snapshots, artifacts and artifact files written by 1.x are never rewritten, recomputed or regenerated. Tests pin the output of the
frozen renderer of schema 1 (golden archives for EN, PL and DE) and the verifier on archives written by 1.0.0, 1.3.0 and 1.4.0.
A schema version added later gets its own renderer and verifier next to these; none is removed.

The machine readable description of `dossier.json` is `DOSSIER_SCHEMA_2.schema.json`. The code (`packages/dossier/src/v2/validate.mjs`) is
authoritative where the two differ.
