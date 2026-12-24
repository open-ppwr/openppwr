# API versioning and compatibility

## The API

- Public HTTP contracts use a major path prefix. `/v2` is the current one and is stable from 2.0.0: `docs/api/openapi-v2.json` is part of the
  release, is generated from the code, and a gate fails when the document and the code differ. An incompatible change needs `/v3`. The gate does not compare the document with the one of the previous
  release; 2.0.0 is the first release of `/v2`, so there is none to compare it with, and from the next release that comparison is a step of the release review.
- `/v1` was published as beta, received no promise of stability and was removed in 2.0.0 in one step. A request under `/v1` is answered with 410 and the
  name of the replacement. The table of every `/v1` route and what became of it is `docs/api/V1_TO_V2.md` (also `V1_TO_V2_PL.md` and `V1_TO_V2_DE.md`).
- Backward-compatible fields may be added within a major version; clients must ignore unknown response fields.
- The list of subject kinds of a result is extensible within a major version; a client must accept a kind it does not know.
- Removing or changing meaning or type requires a new major API version.
- Stable error, role, outcome and workflow codes are never localized. The kinds of subject, the states of runs and the states of surveys are in that list.
- Security fixes may narrow previously unsafe behavior without a deprecation period.
- Events and connector contracts are not public-stable until a real second consumer justifies them.

## Deprecation

- From `/v2` on, a route is not removed inside the major version. A route that is to go is deprecated first: it carries the headers `Deprecation` and `Sunset`,
  documentation names its replacement, and it is served for at least one more supported minor release.
- One historical exception: the removal of `/v1` in 2.0.0 had no such period. It was decided by the owner, announced in the notes of 1.4.0, and is
  answered by the table of replacements. It is not a precedent for `/v2`.

## Formats that have a version of their own

- **Rule package.** `rule-package-2` is current and `rule-package-1` stays loadable. A format has its own number; a package states it. Adding an optional key is a
  minor change of the format; removing a key or changing its meaning is a major change. The format description and its JSON schemas are published under
  Apache-2.0 (`docs/regulatory/RULE_PACKAGE_FORMAT.md`).
- **Contract of rule inputs.** `docs/regulatory/RULE_INPUT_CONTRACT.md` and `rule-input-contract.json` carry their own version. A new input is a minor change;
  removing an input or changing its meaning is a major change. The contract states what the product computes; it does not state what the regulation requires.
- **Dossier.** The dossier schema has its own version, written into the dossier. A dossier of schema 1.0.0 stays verifiable without a time limit, and the
  verifier chooses its rules by the schema version the dossier carries.
- **Files of exchange.** A file exported through `/v2/exports` is accepted by the import of the same kind in `/v2/imports`. That is part of the contract.

## Upgrade path

- 2.0.0 accepts an upgrade from 1.4.0 only. The installer runs a read-only check before the upgrade and refuses it when something in the installation
  cannot be carried over (`docs/deployment/BACKUP_RESTORE_UPGRADE.md`). Undo is the restore of the backup the upgrade took (`openppwr-installer rollback`).
