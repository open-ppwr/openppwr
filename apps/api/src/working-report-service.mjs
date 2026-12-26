// SPDX-License-Identifier: Apache-2.0
//
// The working report: an incomplete, unfrozen overview of the data, the current results, the open gaps and what is still missing.
//
//   registerWorkingReportRoutes(app, deps)   a route module (`route-modules.mjs`)
//
//   POST /v1/working-reports   body { format: "pdf" | "json" | "csv", locale?, packagingIds?, ruleIds? }
//
// What it is not. It is not the dossier: it creates no review snapshot, no dossier artifact, no checksum manifest and no signature, stores
// nothing, and does not need the tenant to be ready for review (that is the point of it). Its kind is `working_report`, its file names end in
// `-INCOMPLETE`, and every page of the PDF says it is incomplete (`packages/dossier/src/working-report.mjs`).
//
// Properties held here (each with a negative control in `test/working-report.integration.test.mjs`):
//   * permission `read`: a supplier account holds only `read-own` and gets the 404 of an unknown resource;
//   * tenant isolation twice: every statement names `tenant_id` and runs in the tenant transaction under row-level security;
//   * work in batches: the packaging records are read BATCH_SIZE at a time, each batch in a short transaction of its own, so no transaction
//     stays open while the report is built, rendered or sent;
//   * bounded: concurrent reports are limited in total, per tenant and per account (the pattern of the exports), a report holds at most
//     MAX_RESULT_ROWS results, and a request names at most MAX_FILTER_VALUES identifiers of each kind;
//   * the audit event says that a report was made, in which format and language, and how many rows it holds. It carries no content.

import { randomUUID } from 'node:crypto';
import { appendAudit, withTenantTransaction } from '@openppwr/database';
import {
  buildWorkingReport, renderWorkingReportCsv, renderWorkingReportJson, workingReportFileName,
  WORKING_REPORT_FORMATS, WORKING_REPORT_LOCALES,
} from '@openppwr/dossier/working-report';
import { renderWorkingReportPdfIsolated } from '@openppwr/dossier/working-report-isolated';
import { csvCell } from '../../../packages/packaging-master/src/epr.mjs';
import { localizedTrace } from './dossier-service.mjs';
import { requestLocale } from './error-messages.mjs';
import { localizedMissingInputs } from './input-labels.mjs';
import { readinessError, reviewReadiness } from './review-readiness.mjs';
import { MISSING_EVIDENCE_COLUMNS, MISSING_EVIDENCE_FROM, MISSING_EVIDENCE_WHERE } from './supplier-access-service.mjs';
import { registerFor } from './working-report-registers.mjs';

export const WORKING_REPORT_BATCH_SIZE = 50;
export const WORKING_REPORT_MAX_RESULT_ROWS = 20_000;
export const WORKING_REPORT_MAX_FILTER_VALUES = 200;
export const WORKING_REPORT_MAX_CONCURRENT = 6;
export const WORKING_REPORT_MAX_PER_TENANT = 2;
export const WORKING_REPORT_MAX_PER_ACCOUNT = 1;
export const WORKING_REPORT_TOTAL_TIMEOUT_MS = 120_000;

const FIELDS = new Set(['format', 'locale', 'packagingIds', 'ruleIds', 'subjectKinds', 'country']);
// The subjects a report can be narrowed to. The report is a document about packagings, so the subjects it can list are the ones that have one:
// a packaging, and a packaging on one market (its country opens the explanation of the result).
export const WORKING_REPORT_SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market']);
const CONTENT_TYPES = Object.freeze({ pdf: 'application/pdf', json: 'application/json; charset=utf-8', csv: 'text/csv; charset=utf-8' });

function reportError(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }

// ---- places: the pattern of the exports (total, per tenant, per account) ------------------------------------------------------------
let inFlight = 0;
const byTenant = new Map();
const byAccount = new Map();
const bump = (map, key, by) => { const next = (map.get(key) ?? 0) + by; if (next <= 0) map.delete(key); else map.set(key, next); };
export function acquireWorkingReportSlot(identity, { maxConcurrent = WORKING_REPORT_MAX_CONCURRENT, maxPerTenant = WORKING_REPORT_MAX_PER_TENANT, maxPerAccount = WORKING_REPORT_MAX_PER_ACCOUNT } = {}) {
  const account = `${identity.tenantId}:${identity.actorId}`;
  const busy = (message) => Object.assign(reportError('WORKING_REPORT_BUSY', message, 429), { retryAfterSeconds: 10 });
  if (inFlight >= maxConcurrent) throw busy('Too many working reports are being made; retry shortly.');
  if ((byTenant.get(identity.tenantId) ?? 0) >= maxPerTenant) throw busy('This tenant already has the most working reports it may make at once; retry shortly.');
  if ((byAccount.get(account) ?? 0) >= maxPerAccount) throw busy('This account already has a working report in progress; retry shortly.');
  inFlight += 1; bump(byTenant, identity.tenantId, 1); bump(byAccount, account, 1);
  let released = false;
  return { release() { if (!released) { released = true; inFlight -= 1; bump(byTenant, identity.tenantId, -1); bump(byAccount, account, -1); } } };
}
export const workingReportsInFlight = () => inFlight;

// ---- the request ------------------------------------------------------------------------------------------------------------------
function identifierList(body, name) {
  const raw = body[name];
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > WORKING_REPORT_MAX_FILTER_VALUES) {
    throw reportError('WORKING_REPORT_FIELD_INVALID', `Field "${name}" must be a list of 1 to ${WORKING_REPORT_MAX_FILTER_VALUES} identifiers.`);
  }
  for (const value of raw) {
    if (typeof value !== 'string' || value === '' || value.length > 128 || /\p{Cc}/u.test(value)) throw reportError('WORKING_REPORT_FIELD_INVALID', `Field "${name}" holds an identifier that is not valid.`);
  }
  return [...new Set(raw)].sort();
}

export function readWorkingReportRequest(body, acceptLanguage) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) throw reportError('WORKING_REPORT_FIELD_INVALID', 'The request body must be a JSON object.');
  for (const key of Object.keys(body)) if (!FIELDS.has(key)) throw reportError('WORKING_REPORT_FIELD_UNKNOWN', `Field "${key}" is not accepted by this endpoint.`);
  const format = body.format ?? 'pdf';
  if (!WORKING_REPORT_FORMATS.includes(format)) throw reportError('WORKING_REPORT_FIELD_INVALID', 'Field "format" must be pdf, json or csv.');
  if (body.locale !== undefined && !WORKING_REPORT_LOCALES.includes(body.locale)) throw reportError('WORKING_REPORT_FIELD_INVALID', 'Field "locale" must be en, pl or de.');
  const request = { format, locale: body.locale ?? requestLocale(acceptLanguage), packagingIds: identifierList(body, 'packagingIds'), ruleIds: identifierList(body, 'ruleIds') };
  // The subject filter is optional and absent from the request when it is not asked for: a report made without it is the report of 1.4.0.
  if (body.subjectKinds !== undefined && body.subjectKinds !== null) {
    const kinds = body.subjectKinds;
    if (!Array.isArray(kinds) || kinds.length === 0 || kinds.length > WORKING_REPORT_SUBJECT_KINDS.length || kinds.some((kind) => !WORKING_REPORT_SUBJECT_KINDS.includes(kind))) {
      throw reportError('WORKING_REPORT_FIELD_INVALID', `Field "subjectKinds" must be a list of: ${WORKING_REPORT_SUBJECT_KINDS.join(', ')}.`);
    }
    request.subjectKinds = [...new Set(kinds)].sort();
  }
  if (body.country !== undefined && body.country !== null) {
    if (typeof body.country !== 'string' || !/^[A-Z]{2}$/u.test(body.country)) throw reportError('WORKING_REPORT_FIELD_INVALID', 'Field "country" must be a two-letter country code in capitals.');
    request.country = body.country;
  }
  return request;
}

// ---- gathering --------------------------------------------------------------------------------------------------------------------
// The calendar day of a DATE column: the driver returns local midnight, so the local components are the day.
function dayOf(value) {
  if (value instanceof Date) { const pad = (n) => String(n).padStart(2, '0'); return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`; }
  return value === null || value === undefined ? null : String(value).slice(0, 10);
}
const iso = (value) => (value instanceof Date ? value.toISOString() : value ?? null);
const chunks = (items, size) => { const out = []; for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size)); return out; };

// The reasons a result gives, as a person reads them: for FAIL and UNKNOWN the checks that did not pass, otherwise what was checked.
function reasonLines(trace) {
  const items = Array.isArray(trace) ? trace : [];
  return items.map((item) => item?.message).filter((line) => typeof line === 'string' && line !== '');
}
function reasonsFor(outcome, localized) {
  const failed = localized.filter((item) => item?.passed === false);
  return reasonLines(outcome === 'FAIL' || outcome === 'UNKNOWN' ? (failed.length ? failed : localized) : localized);
}

export async function gatherWorkingReport(pool, identity, { locale, packagingIds, ruleIds, subjectKinds = ['packaging'], country = null, at = new Date(), now = () => Date.now(), timeoutMs = WORKING_REPORT_TOTAL_TIMEOUT_MS, batchSize = WORKING_REPORT_BATCH_SIZE, maxResultRows = WORKING_REPORT_MAX_RESULT_ROWS }) {
  const deadline = now() + timeoutMs;
  const ruleFilter = ruleIds ? new Set(ruleIds) : null;
  const today = dayOf(at.toISOString ? new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString() : at);

  // Batch 0: the tenant, the readiness for the freeze and the rules. One short transaction; the readiness is the check the freeze itself makes.
  const head = await withTenantTransaction(pool, identity, async (client) => {
    const tenant = await client.query('SELECT name, disclaimer FROM tenants WHERE id = $1', [identity.tenantId]);
    const readiness = await reviewReadiness(client, { at });
    const rules = await client.query('SELECT rule_id, version, source_reference, effective_from, effective_to, lifecycle_status FROM rule_versions WHERE tenant_id = $1 ORDER BY rule_id, version', [identity.tenantId]);
    const found = await client.query(
      `SELECT id FROM packaging WHERE tenant_id = $1 ${packagingIds ? 'AND id = ANY($2::text[])' : ''} ORDER BY id`,
      packagingIds ? [identity.tenantId, packagingIds] : [identity.tenantId],
    );
    // The records of the registers (migration 133), by the function the freeze reads them with: statements of the operator, not results.
    const records = (await client.query('SELECT item FROM openppwr_current_register_records($1)', [locale])).rows.map((row) => row.item);
    return { tenant: tenant.rows[0] ?? {}, readiness, rules: rules.rows, records, ids: found.rows.map((row) => row.id) };
  });
  const { readiness } = head;
  const selected = new Set(head.ids);
  const inRuleFilter = (ruleId) => ruleFilter === null || ruleFilter.has(ruleId);

  const packaging = []; const results = []; const gaps = []; const evidenceOutstanding = [];
  for (const batch of chunks(head.ids, batchSize)) {
    if (now() > deadline) throw reportError('WORKING_REPORT_TOO_LARGE', 'The report took too long to make.', 413);
    // One batch, one short transaction: the connection goes back to the pool before the next batch and before anything is rendered or sent.
    const rows = await withTenantTransaction(pool, identity, async (client) => {
      const parameters = [identity.tenantId, batch, ...(ruleFilter ? [[...ruleFilter]] : [])];
      const rulePart = (column) => (ruleFilter ? `AND ${column} = ANY($3::text[])` : '');
      // The subject filter binds after the rule filter, so that the statements which do not use it keep their parameters.
      const subjectParameters = [...parameters, subjectKinds, country];
      const kindsAt = `$${subjectParameters.length - 1}::text[]`;
      const countryPart = (alias) => `AND ($${subjectParameters.length}::text IS NULL OR ${alias}.subject->>'country' = $${subjectParameters.length}::text)`;
      return {
        packaging: (await client.query(
          `SELECT p.id, p.name, p.packaging_type, p.country, p.supplier_id, s.name AS supplier_name
             FROM packaging p LEFT JOIN suppliers s ON s.tenant_id = p.tenant_id AND s.id = p.supplier_id
            WHERE p.tenant_id = $1 AND p.id = ANY($2::text[]) ORDER BY p.id`, [identity.tenantId, batch])).rows,
        results: (await client.query(
          `SELECT a.packaging_id, p.name AS packaging_name, a.rule_id, a.rule_version, a.evaluated_at, r.outcome, r.explanation, r.missing_inputs, r.missing_evidence,
                  (a.input_snapshot->>'derived.heavyMetalsSumExceedsLimit') = 'true' AS metals_sum_exceeds_limit, a.subject_kind, a.subject->>'country' AS subject_country
             FROM assessments a
             JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id
             LEFT JOIN packaging p ON p.tenant_id = a.tenant_id AND p.id = a.packaging_id
            WHERE a.tenant_id = $1 AND a.status IN ('completed', 'superseded') AND a.subject_kind = ANY(${kindsAt}) AND a.packaging_id = ANY($2::text[]) ${rulePart('a.rule_id')} ${countryPart('a')}
              AND NOT EXISTS (SELECT 1 FROM assessments later WHERE later.tenant_id = a.tenant_id AND later.supersedes_id = a.id)
            ORDER BY a.packaging_id, a.rule_id, a.rule_version, a.subject->>'country', a.id`, subjectParameters)).rows,
        gaps: (await client.query(
          `SELECT g.id, g.packaging_id, g.rule_id, g.rule_version, g.status, g.owner_id, g.updated_at
             FROM gaps g WHERE g.tenant_id = $1 AND g.subject_kind = ANY(${kindsAt}) AND g.packaging_id = ANY($2::text[]) AND g.status <> 'closed' ${rulePart('g.rule_id')} ${countryPart('g')}
            ORDER BY g.packaging_id, g.rule_id, g.subject->>'country', g.id`, subjectParameters)).rows,
        evidence: (await client.query(
          `SELECT ${MISSING_EVIDENCE_COLUMNS} FROM ${MISSING_EVIDENCE_FROM}
            WHERE r.tenant_id = $1 AND r.packaging_id = ANY($2::text[]) AND ${MISSING_EVIDENCE_WHERE} ${rulePart('r.rule_id')}
            ORDER BY r.packaging_id, r.evidence_type, r.rule_id, r.id`, parameters)).rows,
      };
    });
    for (const row of rows.packaging) packaging.push({ id: row.id, name: row.name, packagingType: row.packaging_type, country: row.country, supplierId: row.supplier_id, supplierName: row.supplier_name });
    for (const row of rows.results) {
      const standing = readiness.standingOf(row.rule_id, row.rule_version);
      const localized = localizedTrace(row.explanation, locale);
      results.push({
        packagingId: row.packaging_id, packagingName: row.packaging_name, ruleId: row.rule_id, ruleVersion: row.rule_version,
        standing: standing.standing === 'in_force' ? 'in_force' : 'historical', standingReason: standing.reason, outcome: row.outcome, evaluatedAt: iso(row.evaluated_at),
        explanation: [...(row.subject_kind === 'packaging_market' ? [row.subject_country] : []), ...reasonsFor(row.outcome, localized)],
        missingInputs: localizedMissingInputs(row.missing_inputs, locale, { metalsSumExceedsLimit: row.metals_sum_exceeds_limit === true }),
        missingEvidence: Array.isArray(row.missing_evidence) ? row.missing_evidence : [],
      });
    }
    if (results.length > maxResultRows) throw reportError('WORKING_REPORT_TOO_LARGE', 'The report would hold more rows than one report may.', 413);
    for (const row of rows.gaps) {
      gaps.push({ id: row.id, packagingId: row.packaging_id, ruleId: row.rule_id, ruleVersion: row.rule_version, status: row.status, ownerId: row.owner_id, standing: readiness.standingOf(row.rule_id, row.rule_version).standing === 'in_force' ? 'in_force' : 'historical', updatedAt: iso(row.updated_at) });
    }
    for (const row of rows.evidence) evidenceOutstanding.push({ packagingId: row.packaging_id, supplierId: row.supplier_id, supplierName: row.supplier_name, evidenceType: row.evidence_type, ruleId: row.rule_id, ruleVersion: row.rule_version, state: row.state });
  }

  // The lists of the readiness are tenant-wide; the report keeps the part that belongs to what it was asked for.
  const ofSelection = (item) => selected.has(item.packagingId) && inRuleFilter(item.ruleId);
  const missingAssessments = readiness.missing.filter(ofSelection);
  if (missingAssessments.length > maxResultRows) throw reportError('WORKING_REPORT_TOO_LARGE', 'The report would hold more rows than one report may.', 413);
  const stale = readiness.stale.filter((item) => selected.has(item.packagingId));
  const ruleRow = new Map(head.rules.map((row) => [`${row.rule_id}\u0000${row.version}`, row]));
  const rulesInForce = readiness.inForce.filter((rule) => inRuleFilter(rule.ruleId)).map((rule) => {
    const row = ruleRow.get(`${rule.ruleId}\u0000${rule.version}`);
    return { ruleId: rule.ruleId, version: rule.version, sourceReference: row?.source_reference ?? null, effectiveFrom: dayOf(row?.effective_from), effectiveTo: dayOf(row?.effective_to) };
  });
  // The dates from which rules start to apply: approved rule versions whose first day is after today.
  const upcomingRules = head.rules.filter((row) => row.lifecycle_status === 'approved' && inRuleFilter(row.rule_id) && dayOf(row.effective_from) > today)
    .map((row) => ({ ruleId: row.rule_id, version: row.version, sourceReference: row.source_reference, effectiveFrom: dayOf(row.effective_from) }));
  const foundIds = new Set(head.ids);
  // A report about named packaging holds the records about them; one about everything holds the records of the operators too.
  const operatorRecords = packagingIds ? head.records.filter((item) => foundIds.has(item.record.packagingId)) : head.records;
  if (operatorRecords.length > maxResultRows) throw reportError('WORKING_REPORT_TOO_LARGE', 'The report would hold more rows than one report may.', 413);

  return {
    organization: { name: head.tenant.name ?? null, disclaimer: head.tenant.disclaimer ?? null },
    packagingTotal: readiness.packagingCount,
    filters: { packagingIds, ruleIds, packagingIdsNotFound: (packagingIds ?? []).filter((id) => !foundIds.has(id)) },
    packaging, results, gaps, missingAssessments, stale, evidenceOutstanding, rulesInForce, upcomingRules, operatorRecords,
    freeze: {
      code: readinessError(readiness), packagingCount: readiness.packagingCount, rulesInForce: readiness.inForce.length, expectedAssessments: readiness.expectedAssessments,
      missingCount: readiness.missing.length, blockingCount: readiness.blockingOutcomes.length, openGapCount: readiness.openGaps.length, staleCount: (readiness.stale ?? []).length,
      noRulesInForce: readiness.noRulesInForce,
    },
  };
}

// ---- the report ---------------------------------------------------------------------------------------------------------------------
export async function makeWorkingReport(pool, identity, request, { at = new Date(), generatorVersion = process.env.OPENPPWR_VERSION || 'unknown', ...limits } = {}) {
  const slot = acquireWorkingReportSlot(identity, limits.slots);
  try {
    const reportId = randomUUID();
    const gathered = await gatherWorkingReport(pool, identity, { ...request, at, ...limits.gather });
    const report = buildWorkingReport({ ...gathered, reportId, generatedAt: at.toISOString(), generatorVersion, locale: request.locale, registerFor });
    // Rendered with no connection held (the transactions of the gathering have ended), and the PDF in a worker thread with a time and a memory
    // limit, so that the API answers other requests while it is drawn.
    const content = request.format === 'pdf' ? (await (limits.renderPdf ?? renderWorkingReportPdfIsolated)(report)).pdf
      : request.format === 'json' ? Buffer.from(renderWorkingReportJson(report))
        : Buffer.from(renderWorkingReportCsv(report, { cell: csvCell }));
    // The audit event, in a short transaction of its own, before anything is sent: said that a report was made, never what it holds.
    await withTenantTransaction(pool, identity, (client) => appendAudit(client, {
      tenantId: identity.tenantId, actorId: identity.actorId, action: 'working_report.generated', entityType: 'working_report', entityId: reportId,
      payload: { format: request.format, locale: request.locale, packaging: report.summary.packagingInReport, results: report.summary.results, openGaps: report.summary.openGaps, unknown: report.summary.unknown, filtered: request.packagingIds !== null || request.ruleIds !== null },
    }));
    return { reportId, report, content, contentType: CONTENT_TYPES[request.format], filename: workingReportFileName(report.generatedAt, request.format) };
  } finally {
    slot.release();
  }
}

export function registerWorkingReportRoutes(app, deps) {
  const { express, pool, rateLimit, asyncRoute, requirePermission } = deps;
  app.post('/v2/working-reports', rateLimit('workingReport'), express.json({ limit: '32kb' }), asyncRoute(async (request, response) => {
    // `read`, the permission of the results. A supplier account holds `read-own` only and is refused as an unknown resource is.
    requirePermission(request.identity, 'read');
    const wanted = readWorkingReportRequest(request.body, request.get('accept-language'));
    const made = await makeWorkingReport(pool, request.identity, wanted);
    response.set('Content-Type', made.contentType);
    response.set('Content-Disposition', `attachment; filename="${made.filename}"`);
    response.set('Cache-Control', 'no-store');
    response.set('X-OpenPPWR-Document-Kind', 'working_report');
    response.status(200).send(made.content);
  }));
}
