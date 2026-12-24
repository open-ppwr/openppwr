# Ersatz: /v1 nach /v2

Erzeugt aus `docs/api/v1-to-v2.json` durch `scripts/validation/api-replacements-doc.mjs`. Nicht von Hand ändern.

Jede `/v1`-Route und was in `/v2` aus ihr wurde. In 2.0.0 entfällt die API `/v1` in einem Schritt, und eine Anfrage unter `/v1` wird mit 410 und dem Namen des Ersatzes beantwortet; `/v2` ist die vertraglich beschriebene Oberfläche. Eine Route ist `same`, wenn `/v2` sie mit derselben Logik, derselben Berechtigung und demselben Limit bedient. Listen in `/v2` werden per Cursor geblättert (`items`, `limit`, `nextCursor`) statt mit `offset` und `hasMore`, und die Antwortschemata sind geschlossen. Routen mit `removed` haben keinen Ersatz: Register-Routen, die nur das Überschreiben verweigerten, bleiben verweigert, denn eine Korrektur ist ein neuer Eintrag.

## Übersicht

| Schicksal | Routen |
| --- | ---: |
| `same`: In /v2 unverändert bedient | 196 |
| `replaced`: Durch eine andere /v2-Route ersetzt | 20 |
| `removed`: Entfernt; kein Gegenstück in /v2 | 122 |
| `pending-s1`: Wartet auf Strang S1 | 0 |
| `deferred`: Noch nicht in /v2 | 0 |
| | 338 |

## `same`: In /v2 unverändert bedient (196)

| Methode | /v1-Route |
| --- | --- |
| GET | `/v1/act-criteria` |
| GET | `/v1/audit/verify` |
| POST | `/v1/bootstrap` |
| GET | `/v1/catalog/:resource` |
| GET | `/v1/catalog/summary` |
| GET | `/v1/components/:id/kind-statements` |
| POST | `/v1/components/:id/kind-statements` |
| GET | `/v1/components/:id/recycled-origin` |
| POST | `/v1/components/:id/recycled-origin` |
| POST | `/v1/compostability/none-of-the-formats` |
| GET | `/v1/demo/accounts` |
| POST | `/v1/demo/reset` |
| GET | `/v1/economic-operators` |
| POST | `/v1/economic-operators` |
| GET | `/v1/economic-operators/:id/beverage-sales` |
| POST | `/v1/economic-operators/:id/beverage-sales` |
| POST | `/v1/economic-operators/:id/beverage-sales/import` |
| GET | `/v1/economic-operators/:id/beverage-sales/totals` |
| GET | `/v1/economic-operators/:id/contact-point` |
| POST | `/v1/economic-operators/:id/contact-point` |
| GET | `/v1/economic-operators/:id/distribution-sites` |
| POST | `/v1/economic-operators/:id/distribution-sites` |
| POST | `/v1/economic-operators/:id/documents` |
| GET | `/v1/economic-operators/:id/epr-authorisation-changes` |
| POST | `/v1/economic-operators/:id/epr-authorisation-changes` |
| GET | `/v1/economic-operators/:id/epr-authorisations` |
| POST | `/v1/economic-operators/:id/epr-authorisations` |
| GET | `/v1/economic-operators/:id/epr-data-transfers` |
| POST | `/v1/economic-operators/:id/epr-data-transfers` |
| GET | `/v1/economic-operators/:id/epr-end-user-information` |
| POST | `/v1/economic-operators/:id/epr-end-user-information` |
| GET | `/v1/economic-operators/:id/epr-mandates` |
| POST | `/v1/economic-operators/:id/epr-mandates` |
| GET | `/v1/economic-operators/:id/epr-report-submissions` |
| POST | `/v1/economic-operators/:id/epr-report-submissions` |
| GET | `/v1/economic-operators/:id/epr-status` |
| POST | `/v1/economic-operators/:id/epr-status` |
| GET | `/v1/economic-operators/:id/final-distributor-facts` |
| POST | `/v1/economic-operators/:id/final-distributor-facts` |
| POST | `/v1/economic-operators/:id/mandates` |
| GET | `/v1/economic-operators/:id/manufacturing-plants` |
| POST | `/v1/economic-operators/:id/manufacturing-plants` |
| GET | `/v1/economic-operators/:id/micro-enterprise-statements` |
| POST | `/v1/economic-operators/:id/micro-enterprise-statements` |
| GET | `/v1/economic-operators/:id/registration-change-notifications` |
| POST | `/v1/economic-operators/:id/registration-change-notifications` |
| POST | `/v1/economic-operators/:id/roles` |
| GET | `/v1/economic-operators/:id/site-duty-results` |
| GET | `/v1/economic-operators/:id/site-duty-statements` |
| POST | `/v1/economic-operators/:id/site-duty-statements` |
| GET | `/v1/epr-simplified-thresholds` |
| POST | `/v1/epr-simplified-thresholds` |
| GET | `/v1/epr/annual-statement` |
| GET | `/v1/epr/report-variant` |
| GET | `/v1/evidence` |
| POST | `/v1/evidence` |
| GET | `/v1/evidence-requirements` |
| GET | `/v1/evidence/:id/download` |
| POST | `/v1/evidence/:id/review` |
| POST | `/v1/identities/:id/rotate-credential` |
| POST | `/v1/login` |
| POST | `/v1/logout` |
| GET | `/v1/manufacturing-plants/:plantCode/recycled-content-average` |
| POST | `/v1/market-quantities/import` |
| GET | `/v1/national-producer-registers` |
| POST | `/v1/national-producer-registers` |
| GET | `/v1/packaging/:id/act-assessments` |
| POST | `/v1/packaging/:id/act-assessments` |
| GET | `/v1/packaging/:id/annex-vii-exclusions` |
| POST | `/v1/packaging/:id/annex-vii-exclusions` |
| GET | `/v1/packaging/:id/art91-formats` |
| POST | `/v1/packaging/:id/art91-formats` |
| GET | `/v1/packaging/:id/authority-requests` |
| POST | `/v1/packaging/:id/authority-requests` |
| GET | `/v1/packaging/:id/authority-requests/:requestId/responses` |
| POST | `/v1/packaging/:id/authority-requests/:requestId/responses` |
| GET | `/v1/packaging/:id/beverage-bottle-fact` |
| PATCH | `/v1/packaging/:id/beverage-bottle-fact` |
| GET | `/v1/packaging/:id/chain-of-custody` |
| POST | `/v1/packaging/:id/chain-of-custody` |
| GET | `/v1/packaging/:id/change-log` |
| POST | `/v1/packaging/:id/change-log` |
| GET | `/v1/packaging/:id/claims-reviews` |
| POST | `/v1/packaging/:id/claims-reviews` |
| GET | `/v1/packaging/:id/component-facts` |
| GET | `/v1/packaging/:id/compostability` |
| GET | `/v1/packaging/:id/corrective-measures` |
| POST | `/v1/packaging/:id/corrective-measures` |
| GET | `/v1/packaging/:id/corrective-measures/:measureId/notifications` |
| POST | `/v1/packaging/:id/corrective-measures/:measureId/notifications` |
| GET | `/v1/packaging/:id/declaration-of-conformity` |
| POST | `/v1/packaging/:id/declaration-of-conformity` |
| POST | `/v1/packaging/:id/declaration-of-conformity/signatures` |
| GET | `/v1/packaging/:id/deemed-manufacturer-facts` |
| POST | `/v1/packaging/:id/deemed-manufacturer-facts` |
| GET | `/v1/packaging/:id/directive-2019-904-classifications` |
| POST | `/v1/packaging/:id/directive-2019-904-classifications` |
| POST | `/v1/packaging/:id/documents` |
| GET | `/v1/packaging/:id/environmental-claims` |
| POST | `/v1/packaging/:id/environmental-claims` |
| POST | `/v1/packaging/:id/environmental-claims/:claimId/withdrawal` |
| GET | `/v1/packaging/:id/epr-categories` |
| POST | `/v1/packaging/:id/epr-categories` |
| GET | `/v1/packaging/:id/epr-references` |
| POST | `/v1/packaging/:id/epr-references` |
| GET | `/v1/packaging/:id/epr-registration-inputs` |
| GET | `/v1/packaging/:id/epr-rule-inputs` |
| GET | `/v1/packaging/:id/exemption-facts` |
| POST | `/v1/packaging/:id/exemption-facts` |
| GET | `/v1/packaging/:id/format-classifications` |
| POST | `/v1/packaging/:id/format-classifications` |
| GET | `/v1/packaging/:id/format-derogations` |
| POST | `/v1/packaging/:id/format-derogations` |
| GET | `/v1/packaging/:id/heavy-metal-derogation-facts` |
| POST | `/v1/packaging/:id/heavy-metal-derogation-facts` |
| GET | `/v1/packaging/:id/heavy-metal-results` |
| POST | `/v1/packaging/:id/heavy-metal-results` |
| GET | `/v1/packaging/:id/home-composting` |
| POST | `/v1/packaging/:id/home-composting` |
| GET | `/v1/packaging/:id/home-composting-requirements` |
| POST | `/v1/packaging/:id/home-composting-requirements` |
| GET | `/v1/packaging/:id/identification` |
| POST | `/v1/packaging/:id/identification` |
| GET | `/v1/packaging/:id/importer-retention-records` |
| POST | `/v1/packaging/:id/importer-retention-records` |
| GET | `/v1/packaging/:id/industrial-compostability` |
| POST | `/v1/packaging/:id/industrial-compostability` |
| GET | `/v1/packaging/:id/innovative-notification` |
| POST | `/v1/packaging/:id/innovative-notification` |
| GET | `/v1/packaging/:id/market-quantities` |
| POST | `/v1/packaging/:id/market-quantities` |
| GET | `/v1/packaging/:id/markets` |
| POST | `/v1/packaging/:id/markets` |
| GET | `/v1/packaging/:id/minimisation` |
| GET | `/v1/packaging/:id/minimisation-assessments` |
| POST | `/v1/packaging/:id/minimisation-assessments` |
| GET | `/v1/packaging/:id/minimisation-criteria` |
| POST | `/v1/packaging/:id/minimisation-criteria` |
| GET | `/v1/packaging/:id/operator-verifications` |
| POST | `/v1/packaging/:id/operator-verifications` |
| GET | `/v1/packaging/:id/operators` |
| POST | `/v1/packaging/:id/operators` |
| GET | `/v1/packaging/:id/own-name-arrangements` |
| POST | `/v1/packaging/:id/own-name-arrangements` |
| GET | `/v1/packaging/:id/pfas-results` |
| POST | `/v1/packaging/:id/pfas-results` |
| GET | `/v1/packaging/:id/plant-production` |
| POST | `/v1/packaging/:id/plant-production` |
| GET | `/v1/packaging/:id/recipient-completeness-statements` |
| POST | `/v1/packaging/:id/recipient-completeness-statements` |
| GET | `/v1/packaging/:id/reuse-conditions` |
| POST | `/v1/packaging/:id/reuse-conditions` |
| GET | `/v1/packaging/:id/reuse-declarations` |
| POST | `/v1/packaging/:id/reuse-declarations` |
| GET | `/v1/packaging/:id/reuse-system-obligations` |
| GET | `/v1/packaging/:id/reuse-targets` |
| GET | `/v1/packaging/:id/statements` |
| POST | `/v1/packaging/:id/statements` |
| GET | `/v1/packaging/:id/substance-facts` |
| PATCH | `/v1/packaging/:id/substance-facts` |
| GET | `/v1/packaging/:id/substances-assessments` |
| POST | `/v1/packaging/:id/substances-assessments` |
| GET | `/v1/packaging/:id/substances-assessments/:assessmentId/items` |
| POST | `/v1/packaging/:id/substances-assessments/:assessmentId/items` |
| GET | `/v1/packaging/:id/technical-documentation` |
| POST | `/v1/packaging/:id/technical-documentation` |
| GET | `/v1/packaging/:id/transport-annual-units` |
| POST | `/v1/packaging/:id/transport-annual-units` |
| GET | `/v1/packaging/:id/transport-classifications` |
| POST | `/v1/packaging/:id/transport-classifications` |
| GET | `/v1/permissions` |
| GET | `/v1/reuse-counts/transport` |
| GET | `/v1/reuse-systems` |
| POST | `/v1/reuse-systems` |
| GET | `/v1/reuse-systems/:systemId/annex-vi-points` |
| GET | `/v1/reuse-systems/:systemId/confirmations` |
| POST | `/v1/reuse-systems/:systemId/confirmations` |
| GET | `/v1/reuse-systems/:systemId/facts` |
| POST | `/v1/reuse-systems/:systemId/facts` |
| GET | `/v1/reuse-systems/:systemId/markets` |
| POST | `/v1/reuse-systems/:systemId/markets` |
| GET | `/v1/reuse-systems/:systemId/requirements` |
| POST | `/v1/reuse-systems/:systemId/requirements` |
| GET | `/v1/rule-packages` |
| POST | `/v1/rule-packages` |
| GET | `/v1/rules` |
| POST | `/v1/rules/:ruleId/versions/:version/withdraw` |
| GET | `/v1/scan-jobs` |
| POST | `/v1/scan-jobs/:id/requeue` |
| GET | `/v1/session` |
| POST | `/v1/supplier-accounts/:id/block` |
| POST | `/v1/supplier-accounts/:id/renew` |
| GET | `/v1/suppliers/:supplierId/accounts` |
| POST | `/v1/suppliers/:supplierId/accounts` |
| GET | `/v1/suppliers/:supplierId/evidence-requests` |
| GET | `/v1/version` |

## `replaced`: Durch eine andere /v2-Route ersetzt (20)

| Methode | /v1-Route | /v2-Route | Grund |
| --- | --- | --- | --- |
| GET | `/v1/assessments` | `GET /v2/assessments` | Results carry the subject they are about, with a cursor. |
| POST | `/v1/assessments/run` | `POST /v2/assessment-runs` | The synchronous run is a queued run with progress and a result of its own. |
| GET | `/v1/bulk/exports` | `GET /v2/exports` | The list of exports. |
| GET | `/v1/bulk/exports/:resource` | `GET /v2/exports/:kind` | Exports are one route with a kind. |
| GET | `/v1/bulk/registers` | `GET /v2/imports/kinds` | The registers an import accepts are listed as the kinds of the import. |
| POST | `/v1/bulk/registers/:key/import` | `POST /v2/imports` | A register import is an import with the kind named in the request. |
| GET | `/v1/bulk/registers/:key/template.csv` | `GET /v2/imports/kinds/master-data/files/:file/template` | The template of one entity file of the master data import. |
| GET | `/v1/dossiers/:id/download` | `GET /v2/dossiers/:id/download` | The same artifact download under /v2. |
| GET | `/v1/gaps` | `GET /v2/gaps` | Gaps carry the subject they are about, with a cursor. |
| POST | `/v1/gaps/:id/assign` | `POST /v2/gaps/:id/assign` | The same operation on a gap of any subject. |
| POST | `/v1/gaps/:id/reassess` | `POST /v2/gaps/:id/reassess` | The same operation on a gap of any subject. |
| POST | `/v1/gaps/:id/remediate` | `POST /v2/gaps/:id/remediate` | The same operation on a gap of any subject. |
| POST | `/v1/imports` | `POST /v2/imports` | One import endpoint with a kind, replacing the four per-kind imports. |
| GET | `/v1/master-data/files` | `GET /v2/imports/kinds/master-data/files` | The entity files of the master data import, with their columns and limits. |
| GET | `/v1/master-data/files/:kind/template.csv` | `GET /v2/imports/kinds/:kind/template` | The template belongs to the kind of the import. |
| POST | `/v1/master-data/imports` | `POST /v2/imports` | Replaced by the single import endpoint of /v2. |
| GET | `/v1/review-snapshots` | `GET /v2/review-snapshots` | The frozen reviews with the version of their schema and the kinds of subject in them. |
| POST | `/v1/review-snapshots` | `POST /v2/review-freeze-runs` | Freezing is a run with a state of its own. |
| POST | `/v1/review-snapshots/:id/dossier` | `POST /v2/review-snapshots/:id/dossier` | The frozen reviews with the version of their schema and the kinds of subject in them. |
| POST | `/v1/working-reports` | `POST /v2/working-reports.pdf` | One route per format: POST /v2/working-reports.json, POST /v2/working-reports.pdf and POST /v2/working-reports.csv take the same body without the format field (locale, packagingIds, ruleIds) and answer with that format only. |

## `removed`: Entfernt; kein Gegenstück in /v2 (122)

| Methode | /v1-Route | | Grund |
| --- | --- | --- | --- |
| DELETE | `/v1/components/:id/kind-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/components/:id/kind-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/components/:id/recycled-origin` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/components/:id/recycled-origin` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/beverage-sales` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/beverage-sales` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/distribution-sites` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/distribution-sites` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/epr-authorisation-changes` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/epr-authorisation-changes` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/epr-authorisations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/epr-authorisations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/epr-data-transfers` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/epr-data-transfers` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/epr-end-user-information` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/epr-end-user-information` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/epr-mandates` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/epr-mandates` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/epr-report-submissions` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/epr-report-submissions` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/epr-status` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/epr-status` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/final-distributor-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/final-distributor-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/manufacturing-plants` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/manufacturing-plants` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/micro-enterprise-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/micro-enterprise-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/registration-change-notifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/registration-change-notifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/economic-operators/:id/site-duty-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/economic-operators/:id/site-duty-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/epr-simplified-thresholds` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/epr-simplified-thresholds` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/national-producer-registers` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/national-producer-registers` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/act-assessments` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/act-assessments` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/annex-vii-exclusions` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/annex-vii-exclusions` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/art91-formats` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/art91-formats` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/authority-requests` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/authority-requests` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/beverage-bottle-fact` |  | Always refused with 405 in /v1 (the fact is changed with PATCH only; a rewrite or a delete is not offered); /v2 does not carry a route that only refuses. |
| PUT | `/v1/packaging/:id/beverage-bottle-fact` |  | Always refused with 405 in /v1 (the fact is changed with PATCH only; a rewrite or a delete is not offered); /v2 does not carry a route that only refuses. |
| DELETE | `/v1/packaging/:id/chain-of-custody` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/chain-of-custody` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/change-log` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/change-log` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/corrective-measures` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/corrective-measures` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/deemed-manufacturer-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/deemed-manufacturer-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/directive-2019-904-classifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/directive-2019-904-classifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/epr-categories` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/epr-categories` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/epr-references` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/epr-references` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/exemption-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/exemption-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/format-classifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/format-classifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/format-derogations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/format-derogations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/heavy-metal-derogation-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/heavy-metal-derogation-facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/heavy-metal-results` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/heavy-metal-results` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/home-composting` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/home-composting` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/home-composting-requirements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/home-composting-requirements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/importer-retention-records` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/importer-retention-records` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/industrial-compostability` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/industrial-compostability` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/innovative-notification` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/innovative-notification` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/market-quantities` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/market-quantities` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/markets` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/markets` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/minimisation-assessments` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/minimisation-assessments` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/minimisation-criteria` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/minimisation-criteria` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/operator-verifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/operator-verifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/own-name-arrangements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/own-name-arrangements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/pfas-results` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/pfas-results` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/plant-production` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/plant-production` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/recipient-completeness-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/recipient-completeness-statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/reuse-conditions` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/reuse-conditions` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/reuse-declarations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/reuse-declarations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/statements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/substances-assessments` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/substances-assessments` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/substances-assessments/:assessmentId/items` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/substances-assessments/:assessmentId/items` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/transport-annual-units` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/transport-annual-units` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/packaging/:id/transport-classifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/packaging/:id/transport-classifications` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/reuse-systems` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/reuse-systems` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/reuse-systems/:systemId/confirmations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/reuse-systems/:systemId/confirmations` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/reuse-systems/:systemId/facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/reuse-systems/:systemId/facts` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/reuse-systems/:systemId/markets` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/reuse-systems/:systemId/markets` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| DELETE | `/v1/reuse-systems/:systemId/requirements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |
| PUT | `/v1/reuse-systems/:systemId/requirements` |  | Refusal-only route: the register is append-only and /v1 answers 405 RECORD_IMMUTABLE. /v2 omits it; a correction is a new entry naming the one it replaces. |

## `pending-s1`: Wartet auf Strang S1 (0)

-

## `deferred`: Noch nicht in /v2 (0)

-
