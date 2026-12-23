// Bulk export of the catalogue with its bill of materials, of the assessment results, of the gaps, of the registers of
// `bulk-registers.mjs` and of what suppliers still owe, as CSV or JSON.
//
//   streamBulkExport(pool, identity, resource, { format, limit, offset, supplierId, write })
//
// Properties held here (each with a negative control in `test/bulk-export.integration.test.mjs`):
//   * tenant isolation twice: every statement names `tenant_id` and runs in the tenant transaction under row-level security;
//   * a supplier account reads only what it owns. A resource that is not scoped to a supplier is refused to it with the
//     same 404 an unknown resource gets; the scoped ones add the same "packaging this supplier has a requirement for"
//     clause the list routes use (`GET /v1/assessments`), so "own" means one thing across the API;
//   * rows are read in keyset pages of 500 inside one transaction and handed to `write` as they come, so memory does not
//     grow with the size of the table; the whole export is refused up front (413) above `EXPORT_MAX_ROWS` unless the caller
//     pages it with `limit` and `offset`;
//   * a CSV cell a spreadsheet would read as a formula gets a leading apostrophe (`csvCell`); numeric cells are the
//     numbers the database wrote;
//   * the export itself is audited with its resource, format and row count, and with no data.

import { appendAudit, withTenantTransaction } from '@openppwr/database';
import { csvCell } from '../../../packages/packaging-master/src/epr.mjs';
import { bulkError } from './bulk-csv.mjs';
import {
  MISSING_EVIDENCE_COLUMNS, MISSING_EVIDENCE_FROM, MISSING_EVIDENCE_WHERE,
} from './supplier-access-service.mjs';

export const EXPORT_MAX_ROWS = 250_000;
export const EXPORT_PAGE_MAX = 50_000;
const CHUNK = 500;

const col = (key, extra = {}) => Object.freeze({ key, header: key, ...extra });
const num = (key) => col(key, { numeric: true });
const json = (key) => col(key, { json: true });

// The packaging a supplier owns: the one it supplies (`packaging.supplier_id`); a supplier of a component only owns its own requirements. Same definition as `ownPackagingClause` of
// the list routes in `app.mjs`; `$2` is the supplier.
// R2-09: results and gaps of a packaging are shown to its supplier from the time it took the packaging over (`supplier_since`).
const OWN_SINCE = (alias, timeColumn) => `EXISTS (SELECT 1 FROM packaging own_p WHERE own_p.tenant_id = $1 AND own_p.id = ${alias}.packaging_id AND own_p.supplier_id = $2 AND ${alias}.${timeColumn} >= own_p.supplier_since)`;
const OWN_PACKAGING = (alias) => `${alias}.packaging_id IN (SELECT id FROM packaging WHERE tenant_id = $1 AND supplier_id = $2)`;

// `inner(scope)` returns the statement without paging; `_k` is the text sort key the keyset pages walk. `scope` is
// `{ own: supplierId | null, supplierId: supplierId | null }`; the parameters are `$1` tenant, then `$2` when set.
export const EXPORT_RESOURCES = Object.freeze({
  'packaging-catalogue': Object.freeze({
    scoped: false,
    columns: Object.freeze([
      col('packaging_id'), col('packaging_name'), col('packaging_type'), col('country'), col('supplier_id'),
      num('recycled_content_pct'), col('status'),
      col('bom_id'), num('bom_version'), col('bom_status'),
      col('component_id'), col('component_name'), col('material_id'), col('material_name'), col('material_family'),
      num('component_mass_g'), col('component_supplier_id'), num('quantity'),
    ]),
    inner: () => ({
      sql: `SELECT p.id AS packaging_id, p.name AS packaging_name, p.packaging_type, p.country, p.supplier_id,
                   p.recycled_content_pct::text AS recycled_content_pct, p.status,
                   b.id AS bom_id, b.version AS bom_version, b.status AS bom_status,
                   c.id AS component_id, c.name AS component_name, m.id AS material_id, m.name AS material_name, m.family AS material_family,
                   c.mass_g::text AS component_mass_g, c.supplier_id AS component_supplier_id, bl.quantity::text AS quantity,
                   p.id || E'\\x1f' || coalesce(b.id, '') || E'\\x1f' || coalesce(bl.id::text, '') AS _k
              FROM packaging p
              LEFT JOIN boms b ON b.tenant_id = p.tenant_id AND b.packaging_id = p.id
              LEFT JOIN bom_lines bl ON bl.tenant_id = b.tenant_id AND bl.bom_id = b.id
              LEFT JOIN components c ON c.tenant_id = bl.tenant_id AND c.id = bl.component_id
              LEFT JOIN materials m ON m.tenant_id = c.tenant_id AND m.id = c.material_id
             WHERE p.tenant_id = $1`,
      params: [],
    }),
  }),
  assessments: Object.freeze({
    scoped: true,
    columns: Object.freeze([
      col('assessment_id'), col('packaging_id'), col('packaging_name'), col('rule_id'), col('rule_version'), col('status'),
      col('outcome'), col('evaluated_at'), json('missing_inputs'), json('missing_evidence'), json('evidence_ids'), json('explanation'),
    ]),
    // The current assessment of each packaging and rule: the one no later assessment supersedes.
    inner: ({ own }) => ({
      sql: `SELECT a.id::text AS assessment_id, a.packaging_id, p.name AS packaging_name, a.rule_id, a.rule_version, a.status,
                   r.outcome, a.evaluated_at, r.missing_inputs, r.missing_evidence, r.evidence_ids, r.explanation,
                   a.packaging_id || E'\\x1f' || a.rule_id || E'\\x1f' || a.id::text AS _k
              FROM assessments a
              JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
              LEFT JOIN packaging p ON p.tenant_id = a.tenant_id AND p.id = a.packaging_id
             WHERE a.tenant_id = $1
               AND NOT EXISTS (SELECT 1 FROM assessments later WHERE later.tenant_id = a.tenant_id AND later.supersedes_id = a.id)
               ${own === null ? '' : `AND ${OWN_SINCE('a', 'evaluated_at')}`}`,
      params: own === null ? [] : [own],
    }),
  }),
  gaps: Object.freeze({
    scoped: true,
    columns: Object.freeze([
      col('gap_id'), col('packaging_id'), col('packaging_name'), col('rule_id'), col('rule_version'), col('deduplication_key'),
      col('status'), col('owner_id'), col('remediation_notes'), col('outcome'), json('missing_inputs'), json('missing_evidence'),
      col('created_at'), col('updated_at'),
    ]),
    inner: ({ own }) => ({
      sql: `SELECT g.id AS gap_id, g.packaging_id, p.name AS packaging_name, g.rule_id, g.rule_version, g.deduplication_key,
                   g.status, g.owner_id::text AS owner_id,
                   ${own === null ? 'g.remediation_notes' : 'CASE WHEN g.created_at >= p.supplier_since THEN g.remediation_notes END'} AS remediation_notes, r.outcome, r.missing_inputs, r.missing_evidence,
                   g.created_at, g.updated_at, g.id AS _k
              FROM gaps g
              LEFT JOIN packaging p ON p.tenant_id = g.tenant_id AND p.id = g.packaging_id
              LEFT JOIN assessments ca ON ca.tenant_id = g.tenant_id AND ca.id = g.current_assessment_id
              LEFT JOIN assessment_results r ON r.tenant_id = g.tenant_id AND r.assessment_id = g.current_assessment_id
             WHERE g.tenant_id = $1 ${own === null ? '' : `AND ${OWN_SINCE('ca', 'evaluated_at')}`}`,
      params: own === null ? [] : [own],
    }),
  }),
  'missing-evidence': Object.freeze({
    scoped: true,
    columns: Object.freeze([
      col('supplier_id'), col('supplier_name'), col('packaging_id'), col('packaging_name'), col('evidence_type'),
      col('rule_id'), col('rule_version'), col('state'), col('requirement_id'),
    ]),
    // `supplierId` narrows for staff; `own` forces it for a supplier account.
    inner: ({ own, supplierId }) => {
      const only = own ?? supplierId;
      return {
        sql: `SELECT ${MISSING_EVIDENCE_COLUMNS}, r.supplier_id || E'\\x1f' || r.packaging_id || E'\\x1f' || r.evidence_type || E'\\x1f' || r.id::text AS _k
                FROM ${MISSING_EVIDENCE_FROM}
               WHERE r.tenant_id = $1 AND ${MISSING_EVIDENCE_WHERE} ${only === null ? '' : 'AND r.supplier_id = $2'}`,
        params: only === null ? [] : [only],
      };
    },
  }),
  'packaging-operators': Object.freeze({
    scoped: false,
    columns: Object.freeze([
      col('id'), col('packaging_id'), col('operator_id'), col('operator_name'), col('role'), col('valid_from'), col('valid_to'),
      col('designation_basis'), col('type_number'), col('batch_number'), col('serial_number'),
      col('manufacturer_details_location'), col('importer_details_location'), col('created_at'),
    ]),
    inner: () => ({
      sql: `SELECT l.id::text AS id, l.packaging_id, l.operator_id::text AS operator_id, o.legal_name AS operator_name, l.role,
                   l.valid_from::text AS valid_from, l.valid_to::text AS valid_to, l.designation_basis, l.type_number, l.batch_number,
                   l.serial_number, l.manufacturer_details_location, l.importer_details_location, l.created_at, l.id::text AS _k
              FROM packaging_operators l JOIN economic_operators o ON o.tenant_id = l.tenant_id AND o.id = l.operator_id
             WHERE l.tenant_id = $1`,
      params: [],
    }),
  }),
  'packaging-identification': Object.freeze({
    scoped: false,
    columns: Object.freeze([
      col('id'), col('packaging_id'), col('element'), col('element_kind'), col('medium'), col('accompanying_document_reason'), col('created_at'),
    ]),
    inner: () => ({
      sql: `SELECT i.id::text AS id, i.packaging_id, i.element, i.element_kind, i.medium, i.accompanying_document_reason, i.created_at, i.id::text AS _k
              FROM packaging_identification i WHERE i.tenant_id = $1`,
      params: [],
    }),
  }),
  'operator-verifications': Object.freeze({
    scoped: false,
    columns: Object.freeze([
      col('id'), col('packaging_id'), col('operator_id'), col('operator_role'), col('verification_kind'), col('verified_on'), col('outcome'),
      col('evidence_id'), col('supersedes_id'), col('superseded'), col('created_at'),
    ]),
    inner: () => ({
      sql: `SELECT v.id::text AS id, v.packaging_id, v.operator_id::text AS operator_id, v.operator_role, v.verification_kind,
                   v.verified_on::text AS verified_on, v.outcome, v.evidence_id::text AS evidence_id, v.supersedes_id::text AS supersedes_id,
                   EXISTS (SELECT 1 FROM operator_verifications s WHERE s.tenant_id = v.tenant_id AND s.supersedes_id = v.id) AS superseded,
                   v.created_at, v.id::text AS _k
              FROM operator_verifications v WHERE v.tenant_id = $1`,
      params: [],
    }),
  }),
  'chain-of-custody': Object.freeze({
    scoped: false,
    columns: Object.freeze([
      col('id'), col('packaging_id'), col('from_operator_id'), col('from_operator_name'), col('to_operator_id'), col('to_operator_name'),
      col('transferred_on'), col('document_reference'), col('reusability'), col('retain_until'), col('created_at'),
    ]),
    inner: () => ({
      sql: `SELECT c.id::text AS id, c.packaging_id, c.from_operator_id::text AS from_operator_id, f.legal_name AS from_operator_name,
                   c.to_operator_id::text AS to_operator_id, t.legal_name AS to_operator_name, c.transferred_on::text AS transferred_on,
                   c.document_reference, c.reusability, c.retain_until::text AS retain_until, c.created_at, c.id::text AS _k
              FROM packaging_chain_of_custody c
              JOIN economic_operators f ON f.tenant_id = c.tenant_id AND f.id = c.from_operator_id
              JOIN economic_operators t ON t.tenant_id = c.tenant_id AND t.id = c.to_operator_id
             WHERE c.tenant_id = $1`,
      params: [],
    }),
  }),
  'packaging-markets': Object.freeze({
    scoped: false,
    columns: Object.freeze([
      col('id'), col('packaging_id'), col('country_code'), col('market_role'), col('first_made_available_on'), col('withdrawn_on'),
      col('origin'), col('supersedes_id'), col('superseded'), col('created_at'),
    ]),
    inner: () => ({
      sql: `SELECT m.id::text AS id, m.packaging_id, m.country_code, m.market_role, m.first_made_available_on::text AS first_made_available_on,
                   m.withdrawn_on::text AS withdrawn_on, m.origin, m.supersedes_id::text AS supersedes_id,
                   EXISTS (SELECT 1 FROM packaging_markets s WHERE s.tenant_id = m.tenant_id AND s.supersedes_id = m.id) AS superseded,
                   m.created_at, m.id::text AS _k
              FROM packaging_markets m WHERE m.tenant_id = $1`,
      params: [],
    }),
  }),
});

export const exportResource = (key) => (Object.hasOwn(EXPORT_RESOURCES, key) ? EXPORT_RESOURCES[key] : null);

// ---------------------------------------------------------------------------------------------------
// Rendering

const isoOrText = (value) => (value instanceof Date ? value.toISOString() : value);

function csvLine(columns, row) {
  return `${columns.map((column) => {
    let value = isoOrText(row[column.key]);
    if (column.json) value = value === null || value === undefined ? null : JSON.stringify(value);
    return csvCell(value, { numeric: column.numeric === true });
  }).join(',')}\r\n`;
}

function jsonItem(columns, row) {
  const item = {};
  for (const column of columns) {
    const value = isoOrText(row[column.key]);
    item[column.key] = column.numeric && value !== null && value !== undefined && /^-?\d+(\.\d+)?$/u.test(String(value)) ? Number(value) : value ?? null;
  }
  return JSON.stringify(item);
}

// Placeholders of the paging statements come after the resource's own parameters.
function pageSql(innerSql, count) {
  return {
    count: `SELECT count(*)::int AS total FROM (${innerSql}) q`,
    first: `SELECT * FROM (${innerSql}) q ORDER BY q._k LIMIT $${count + 1} OFFSET $${count + 2}`,
    next: `SELECT * FROM (${innerSql}) q WHERE q._k > $${count + 1} ORDER BY q._k LIMIT $${count + 2}`,
  };
}

/**
 * @param {object} options
 * @param {'csv'|'json'} options.format
 * @param {number|null} [options.limit]    page the export instead of taking everything
 * @param {number} [options.offset]
 * @param {string|null} [options.supplierId]  narrows `missing-evidence` for staff
 * @param {(text: string) => Promise<void>} options.write   receives the output in pieces; may await back-pressure
 * @param {(headers: {contentType: string, filename: string}) => void} [options.begin]  called once, after the checks and before the first write
 * @returns {Promise<{rows: number}>}
 */
export async function streamBulkExport(pool, identity, resourceKey, { format, limit = null, offset = 0, supplierId = null, write, begin = () => {}, now = new Date(), writeTimeoutMs = EXPORT_WRITE_TIMEOUT_MS, maxConcurrent = EXPORT_MAX_CONCURRENT, maxPerTenant = EXPORT_MAX_PER_TENANT, maxPerAccount = identity.role === 'supplier_user' ? EXPORT_MAX_PER_SUPPLIER_ACCOUNT : EXPORT_MAX_PER_ACCOUNT, totalTimeoutMs = EXPORT_TOTAL_TIMEOUT_MS }) {
  const resource = exportResource(resourceKey);
  // A supplier account reaches only the resources scoped to it; every other one answers as an unknown resource does.
  if (resource === null || (identity.role === 'supplier_user' && (!resource.scoped || !identity.supplierId))) throw bulkError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
  if (!['csv', 'json'].includes(format)) throw bulkError('BULK_FORMAT_INVALID', 'Field "format" must be csv or json.', 400);

  const own = identity.role === 'supplier_user' ? identity.supplierId : null;
  const { sql: inner, params } = resource.inner({ own, supplierId });
  const baseParameters = [identity.tenantId, ...params];
  const paging = pageSql(inner, baseParameters.length);

  // R2-01: nothing below holds a database transaction while the client is being written to. The audit event is appended in a
  // short transaction of its own (the audit chain lock is released at its commit), each page is read in another short one, and
  // the bytes go out between them. A client that does not read is bounded by `writeTimeoutMs`, and the number of exports in
  // flight is bounded, so slow readers cannot occupy the connection pool or the audit chain.
  const slot = acquireExportSlot(identity, { maxConcurrent, maxPerTenant, maxPerAccount });
  const deadline = Date.now() + totalTimeoutMs;
  try {
    const { total, planned } = await withTenantTransaction(pool, identity, async (client) => {
      const counted = (await client.query(paging.count, baseParameters)).rows[0].total;
      const available = Math.max(0, counted - offset);
      const toSend = limit === null ? available : Math.min(limit, available);
      if (limit === null && counted > EXPORT_MAX_ROWS) {
        throw bulkError('BULK_EXPORT_TOO_LARGE', `The export has ${counted} rows, more than ${EXPORT_MAX_ROWS}; request it in pages with "limit" and "offset".`, 413);
      }
      await appendAudit(client, {
        action: 'bulk_export.generated', entityType: 'bulk_export', entityId: identity.actorId,
        payload: { resource: resourceKey, format, rows: toSend, paged: limit !== null },
      });
      return { total: counted, planned: toSend };
    });
    void total;

    // R2b-01: one write is bounded by `writeTimeoutMs`, and the whole export by `totalTimeoutMs`: a reader that takes a byte at a time,
    // always just in time, loses its place when the time is up.
    const put = (text) => withWriteTimeout(write(text), Math.max(1, Math.min(writeTimeoutMs, deadline - Date.now())));
    const stamp = now.toISOString().slice(0, 10);
    begin({ contentType: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8', filename: `openppwr-${resourceKey}-${stamp}.${format}` });
    if (format === 'csv') {
      await put(`${resource.columns.map((column) => csvCell(column.header)).join(',')}\r\n`);
    } else {
      await put(`{"resource":${JSON.stringify(resourceKey)},"generatedAt":${JSON.stringify(now.toISOString())},"rows":${planned},"items":[`);
    }

    let sent = 0;
    let last = null;
    while (sent < planned) {
      const size = Math.min(CHUNK, planned - sent);
      // Keyset paging (`_k`) is what makes the pages independent of one another: the next page needs the last key, not a snapshot.
      const rows = await withTenantTransaction(pool, identity, async (client) => (last === null
        ? await client.query(paging.first, [...baseParameters, size, offset])
        : await client.query(paging.next, [...baseParameters, last, size])).rows);
      if (rows.length === 0) break;
      const pieces = rows.map((row, index) => (format === 'csv'
        ? csvLine(resource.columns, row)
        : `${sent + index === 0 ? '' : ','}${jsonItem(resource.columns, row)}`));
      await put(pieces.join(''));
      sent += rows.length;
      last = rows.at(-1)._k;
    }
    if (format === 'json') await put(']}');
    return { rows: sent };
  } finally {
    slot.release();
  }
}

// Exports in flight in this process, and how long one write to the client may take. Both are deliberately small: an export is
// a convenience for a person, and a client that stops reading must not keep a connection, a buffer and a route slot for ever.
// R2b-01: the places are bounded in total, per tenant and per account, so that one account (a supplier that reads slowly on purpose)
// cannot take the whole pool: a supplier account holds at most one, a staff account two, a tenant three of the eight in the process.
export const EXPORT_MAX_CONCURRENT = 8;
export const EXPORT_MAX_PER_TENANT = 3;
export const EXPORT_MAX_PER_ACCOUNT = 2;
export const EXPORT_MAX_PER_SUPPLIER_ACCOUNT = 1;
// All supplier accounts of a tenant together leave one of its three places to its own staff (review R2c-03).
export const EXPORT_MAX_ALL_SUPPLIERS = 2;
export const EXPORT_WRITE_TIMEOUT_MS = 30_000;
export const EXPORT_TOTAL_TIMEOUT_MS = 120_000;
let exportsInFlight = 0;
const exportsByTenant = new Map();
const exportsByAccount = new Map();
const exportsBySuppliers = new Map();
const bump = (map, key, by) => { const next = (map.get(key) ?? 0) + by; if (next <= 0) map.delete(key); else map.set(key, next); };
function acquireExportSlot(identity, { maxConcurrent, maxPerTenant, maxPerAccount }) {
  const accountKey = `${identity.tenantId}:${identity.actorId}`;
  const busy = (message) => Object.assign(bulkError('BULK_EXPORT_BUSY', message, 429), { retryAfterSeconds: 10 });
  if (exportsInFlight >= maxConcurrent) throw busy('Too many exports are running; retry shortly.');
  if ((exportsByTenant.get(identity.tenantId) ?? 0) >= maxPerTenant) throw busy('This tenant already has the most exports it may run at once; retry shortly.');
  if ((exportsByAccount.get(accountKey) ?? 0) >= maxPerAccount) throw busy('This account already has the most exports it may run at once; retry shortly.');
  const supplier = identity.role === 'supplier_user';
  if (supplier && (exportsBySuppliers.get(identity.tenantId) ?? 0) >= EXPORT_MAX_ALL_SUPPLIERS) throw busy('Too many supplier accounts of this tenant are exporting; retry shortly.');
  if (supplier) bump(exportsBySuppliers, identity.tenantId, 1);
  exportsInFlight += 1; bump(exportsByTenant, identity.tenantId, 1); bump(exportsByAccount, accountKey, 1);
  let released = false;
  return { release() { if (!released) { released = true; if (supplier) bump(exportsBySuppliers, identity.tenantId, -1); exportsInFlight -= 1; bump(exportsByTenant, identity.tenantId, -1); bump(exportsByAccount, accountKey, -1); } } };
}
function withWriteTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(bulkError('BULK_EXPORT_CLIENT_TOO_SLOW', 'The client did not read the export in time.', 408)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
