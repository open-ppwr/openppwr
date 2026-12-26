// What the bulk import knows about each register: its CSV columns, which service function records one row, which
// permission the single-row route requires, and which columns name a record that must exist in the caller's tenant.
//
// The import never writes a table itself. `record` is the same function the single-row route calls, so the validation,
// the append-only rules, the permission and the audit event of a bulk row are exactly those of the one-by-one form.
// Adding a register here is adding a description, not a second write path.
//
// `permission` is the one the single-row POST route of the register checks (`apps/api/src/app.mjs`). A role that may not
// record one row may not import a file of them.

import { IDENTIFICATION_KINDS, IDENTIFICATION_MEDIA, recordIdentification } from './substance-service.mjs';
import {
  CUSTODY_REUSABILITY, DESIGNATION_BASES, IMPORTER_DETAILS_LOCATIONS, MANUFACTURER_DETAILS_LOCATIONS, OPERATOR_ROLES,
  linkPackagingOperator, recordChainOfCustody,
} from './operator-service.mjs';
import { OUTCOMES, VERIFICATION_KINDS, OPERATOR_ROLES as VERIFIED_ROLES, recordOperatorVerification } from './operator-duties-service.mjs';
import { MARKET_ROLES, recordPackagingMarket } from './packaging-markets-service.mjs';
import { COMPOSTABILITY_BULK_REGISTERS } from './compostability-service.mjs';
import { PLANT_BULK_REGISTERS } from './recycled-content-plants-service.mjs';
import { REUSE_COUNT_BULK_REGISTERS } from './reuse-counts-service.mjs';
import { appendOnlyBulk } from './bulk-register-adapter.mjs';
import {
  innovativePackagingDecisions, packagingLanguageRecords, packagingMarks, substanceResultReportLinks,
} from './declared-records-service.mjs';
import { AWAITING_ACT_REGISTERS } from './awaiting-act-records-service.mjs';
import { RECORDED_INFRINGEMENT_BULK_REGISTER } from './recorded-infringements.mjs';
import { ACT_INDEPENDENT_REGISTERS } from './act-independent-records-service.mjs';

const column = (name, field, type, extra = {}) => Object.freeze({ name, field, type, ...extra });
const packagingColumn = column('packaging_id', 'packagingId', 'text', { required: true, description: 'Identifier of the packaging record, as in the catalogue.' });

export const BULK_REGISTERS = Object.freeze([
  Object.freeze({
    key: 'packaging-operators',
    title: 'Operators of the packaging (Article 15, 18, 19, 21)',
    permission: 'packaging:write',
    columns: Object.freeze([
      packagingColumn,
      column('operator_id', 'operatorId', 'uuid', { required: true, ref: 'economic_operators' }),
      column('role', 'role', 'enum', { required: true, values: OPERATOR_ROLES }),
      column('valid_from', 'validFrom', 'date', { required: true }),
      column('valid_to', 'validTo', 'date'),
      column('designation_basis', 'designationBasis', 'enum', { values: DESIGNATION_BASES }),
      column('type_number', 'typeNumber', 'text'),
      column('batch_number', 'batchNumber', 'text'),
      column('serial_number', 'serialNumber', 'text'),
      column('manufacturer_details_location', 'manufacturerDetailsLocation', 'enum', { values: MANUFACTURER_DETAILS_LOCATIONS }),
      column('importer_details_location', 'importerDetailsLocation', 'enum', { values: IMPORTER_DETAILS_LOCATIONS }),
    ]),
    record: (pool, identity, packagingId, body) => linkPackagingOperator(pool, identity, packagingId, body),
  }),
  Object.freeze({
    key: 'packaging-identification',
    title: 'Identification of the packaging (Article 15(5))',
    permission: 'packaging:write',
    columns: Object.freeze([
      packagingColumn,
      column('element', 'element', 'text', { required: true }),
      column('element_kind', 'elementKind', 'enum', { required: true, values: IDENTIFICATION_KINDS }),
      column('medium', 'medium', 'enum', { required: true, values: IDENTIFICATION_MEDIA }),
      column('accompanying_document_reason', 'accompanyingDocumentReason', 'text'),
    ]),
    record: (pool, identity, packagingId, body) => recordIdentification(pool, identity, packagingId, body),
  }),
  Object.freeze({
    key: 'operator-verifications',
    title: 'Verifications by importers and distributors (Article 18(2), 19(2))',
    permission: 'gap:manage',
    columns: Object.freeze([
      packagingColumn,
      column('operator_id', 'operatorId', 'uuid', { required: true, ref: 'economic_operators' }),
      column('operator_role', 'operatorRole', 'enum', { required: true, values: VERIFIED_ROLES }),
      column('verification_kind', 'verificationKind', 'enum', { required: true, values: VERIFICATION_KINDS }),
      column('verified_on', 'verifiedOn', 'date', { required: true }),
      column('outcome', 'outcome', 'enum', { required: true, values: OUTCOMES }),
      column('evidence_id', 'evidenceId', 'uuid', { ref: 'evidence_files' }),
      column('supersedes_id', 'supersedesId', 'uuid'),
    ]),
    record: (pool, identity, packagingId, body, options) => recordOperatorVerification(pool, identity, packagingId, body, options),
  }),
  Object.freeze({
    key: 'chain-of-custody',
    title: 'Transfers in the supply chain (Article 22)',
    permission: 'packaging:write',
    columns: Object.freeze([
      packagingColumn,
      column('from_operator_id', 'fromOperatorId', 'uuid', { required: true, ref: 'economic_operators' }),
      column('to_operator_id', 'toOperatorId', 'uuid', { required: true, ref: 'economic_operators' }),
      column('transferred_on', 'transferredOn', 'date', { required: true }),
      column('document_reference', 'documentReference', 'text'),
      column('reusability', 'reusability', 'enum', { values: CUSTODY_REUSABILITY }),
    ]),
    record: (pool, identity, packagingId, body) => recordChainOfCustody(pool, identity, packagingId, body),
  }),
  Object.freeze({
    key: 'packaging-markets',
    title: 'Markets of the packaging (Article 44, 15(8), 18(6), 19(5))',
    permission: 'gap:manage',
    columns: Object.freeze([
      packagingColumn,
      column('country_code', 'countryCode', 'country', { required: true }),
      column('market_role', 'marketRole', 'enum', { values: MARKET_ROLES }),
      column('first_made_available_on', 'firstMadeAvailableOn', 'date'),
      column('withdrawn_on', 'withdrawnOn', 'date'),
      column('supersedes_id', 'supersedesId', 'uuid'),
    ]),
    record: (pool, identity, packagingId, body, options) => recordPackagingMarket(pool, identity, packagingId, body, options),
  }),
  // Registers of migrations 093-095: each is described next to the register it imports into.
  ...COMPOSTABILITY_BULK_REGISTERS,
  ...PLANT_BULK_REGISTERS,
  ...REUSE_COUNT_BULK_REGISTERS,
  // Registers of migrations 120-129. A register of `defineRegister` needs one entry here and nothing else
  // (`bulk-register-adapter.mjs`): import, template, exchange export and screen follow from it.
  appendOnlyBulk({ key: 'substance-report-links', title: 'Test reports of the substance results (Article 5(6))', register: substanceResultReportLinks }),
  appendOnlyBulk({ key: 'language-records', title: 'Languages understood, required and used (Article 16(1), 39(2))', register: packagingLanguageRecords }),
  appendOnlyBulk({ key: 'innovative-decisions', title: 'Decisions of authorities on innovative packaging (Article 6(10))', register: innovativePackagingDecisions }),
  appendOnlyBulk({ key: 'packaging-marks', title: 'Marks on the packaging (Article 12(8))', register: packagingMarks }),
  RECORDED_INFRINGEMENT_BULK_REGISTER,
  appendOnlyBulk({ key: 'recycling-design-statements', title: 'Design for recycling: stated parameters (Annex II, Table 4)', register: AWAITING_ACT_REGISTERS.recyclingDesignStatements }),
  appendOnlyBulk({ key: 'recycling-process-statements', title: 'Recycling of the plastic part: stated facts (Article 7(3), 7(9))', register: AWAITING_ACT_REGISTERS.recyclingProcessStatements }),
  appendOnlyBulk({ key: 'beverage-sales-parts', title: 'Beverage sales by part (Article 29(6), 29(7))', register: AWAITING_ACT_REGISTERS.beverageSalesParts }),
  appendOnlyBulk({ key: 'distributor-pools', title: 'Pools of final distributors (Article 29(12))', register: AWAITING_ACT_REGISTERS.distributorPools }),
  appendOnlyBulk({ key: 'distributor-pool-members', title: 'Members of pools of final distributors (Article 29(12))', register: AWAITING_ACT_REGISTERS.distributorPoolMembers }),
  appendOnlyBulk({ key: 'reuse-report-submissions', title: 'Submissions of the re-use report (Article 31(1))', register: AWAITING_ACT_REGISTERS.reuseReportSubmissions }),
  appendOnlyBulk({ key: 'producer-draft-particulars', title: 'Producer particulars of the DRAFT format of Article 44(14), Ares(2026)7688068', register: AWAITING_ACT_REGISTERS.producerDraftParticulars }),
  appendOnlyBulk({ key: 'draft-report-categories', title: 'Report categories of the DRAFT format of Article 44(14), Ares(2026)7688068', register: AWAITING_ACT_REGISTERS.draftReportCategories }),
  // Registers of migrations 130-132.
  appendOnlyBulk({ key: 'component-separability', title: 'Components separable under mechanical stress (Article 6(9))', register: ACT_INDEPENDENT_REGISTERS.componentSeparabilityStatements }),
  appendOnlyBulk({ key: 'label-statements', title: 'Labels on the packaging (Article 12)', register: ACT_INDEPENDENT_REGISTERS.packagingLabelStatements }),
  appendOnlyBulk({ key: 'data-carriers', title: 'Data carriers of the packaging (Article 12)', register: ACT_INDEPENDENT_REGISTERS.packagingDataCarriers }),
  appendOnlyBulk({ key: 'sales-area-exemptions', title: 'Exempted sales areas (Article 29(11))', register: ACT_INDEPENDENT_REGISTERS.salesAreaExemptionStatements }),
]);

const BY_KEY = new Map(BULK_REGISTERS.map((spec) => [spec.key, spec]));
export const bulkRegister = (key) => BY_KEY.get(key) ?? null;

// What a client needs to build a form or a template without hard-coding the columns: the column order, which are
// required, the permitted values of an enumeration. No SQL, no function names.
export function describeBulkRegister(spec) {
  return {
    key: spec.key,
    title: spec.title,
    permission: spec.permission,
    columns: spec.columns.map((item) => ({
      name: item.name, type: item.type, required: item.required === true,
      ...(item.values ? { values: [...item.values] } : {}),
    })),
  };
}
