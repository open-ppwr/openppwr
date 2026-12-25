// SPDX-License-Identifier: Apache-2.0
//
// The behaviour behind the register screens, kept apart from the component so that it can be tested without
// rendering anything: building the request body from what a person typed, refusing to send a field the API does
// not accept, pre-filling a correction, deriving rows, and choosing the explanation for a refused request.

import { nextCursorOf } from './paging.js';
import { fieldPaths, REGISTER_BY_ID, REGISTERS } from './registers-spec.js';

// ---------------------------------------------------------------------------------------------------
// Routes

export function fillRoute(route, params = {}) {
  return route.replace(/:([A-Za-z]+)/gu, (_match, name) => {
    const value = params[name];
    if (typeof value !== 'string' || value === '') throw new Error(`The route ${route} needs ${name}.`);
    return encodeURIComponent(value);
  });
}

// The names a route needs that a register screen has to collect before it can call it.
export function routeParams(route) {
  return [...route.matchAll(/:([A-Za-z]+)/gu)].map((match) => match[1]);
}

// ---------------------------------------------------------------------------------------------------
// Form values

export function emptyValues(fields) {
  const values = {};
  for (const item of fields) {
    if (item.type === 'group') values[item.name] = emptyValues(item.fields);
    else if (item.type === 'list') values[item.name] = [];
    else values[item.name] = '';
  }
  return values;
}

export function emptyRow(fields) {
  return emptyValues(fields);
}

const isShown = (item, root) => !item.showIf || item.showIf(root);

// The options a field offers right now. A field whose list depends on another (the verification kind depends on the
// role) offers only the values that belong with the chosen one, and none until it is chosen.
export function optionsOf(item, root) {
  if (!item.optionsBy) return item.options;
  const chosen = root[item.optionsBy];
  return (chosen && item.optionsMap[chosen]) || [];
}

const present = (value) => !(value === undefined || value === null || String(value).trim() === '');

// What a person typed, turned into what the API takes. Nothing is invented: an empty field is left out, which the
// API reads as "not established", never as zero or false. A three-valued field is true, false, or absent - and null
// only where a PATCH was asked to set a fact back to "not established".
//
// Returns the body plus what is wrong with it, so the screen can say so before spending a request:
//   missing - the paths of required fields that were left empty;
//   invalid - paths whose text is not a number or an integer.
export function buildPayload(write, values) {
  const missing = [];
  const invalid = [];
  const build = (fields, source, path, root) => {
    const body = {};
    for (const item of fields) {
      if (!isShown(item, root)) continue;
      const at = path ? `${path}.${item.name}` : item.name;
      const raw = source?.[item.name];
      switch (item.type) {
        case 'group': {
          const inner = build(item.fields, raw || {}, at, root);
          if (Object.keys(inner).length > 0) body[item.name] = inner;
          else if (item.required) missing.push(...item.fields.filter((child) => child.required && isShown(child, root)).map((child) => `${at}.${child.name}`));
          break;
        }
        case 'list': {
          const rows = [];
          (raw || []).forEach((row, index) => {
            const inner = build(item.fields, row, `${at}[${index}]`, root);
            if (Object.keys(inner).length > 0) rows.push(inner);
          });
          if (rows.length > 0) body[item.name] = rows;
          break;
        }
        case 'tri': {
          if (raw === 'true') body[item.name] = true;
          else if (raw === 'false') body[item.name] = false;
          else if (raw === 'null' && item.patch) body[item.name] = null;
          else if (item.required) missing.push(at);
          break;
        }
        case 'number':
        case 'integer': {
          if (!present(raw)) { if (item.required) missing.push(at); break; }
          const text = String(raw).trim();
          const shape = item.type === 'integer' ? /^\d+$/u : /^-?\d+(?:\.\d+)?$/u;
          if (!shape.test(text) || !Number.isFinite(Number(text))) { invalid.push(at); break; }
          const parsed = Number(text);
          if (item.min !== undefined && parsed < item.min) { invalid.push(at); break; }
          body[item.name] = parsed;
          break;
        }
        case 'enum': {
          if (item.patch && raw === 'null') { body[item.name] = null; break; }
          if (present(raw)) body[item.name] = item.asInteger ? Number(raw) : String(raw);
          else if (item.required) missing.push(at);
          break;
        }
        case 'languages': {
          const codes = String(raw ?? '').split(/[\s,;]+/u).map((code) => code.trim().toLowerCase()).filter(Boolean);
          if (codes.length > 0) body[item.name] = codes;
          else if (item.required) missing.push(at);
          break;
        }
        case 'country': {
          if (present(raw)) body[item.name] = String(raw).trim().toUpperCase();
          else if (item.required) missing.push(at);
          break;
        }
        case 'date': {
          if (item.patch && raw === 'null') { body[item.name] = null; break; }
          if (present(raw)) body[item.name] = String(raw).trim();
          else if (item.required) missing.push(at);
          break;
        }
        default: {
          if (present(raw)) body[item.name] = String(raw).trim();
          else if (item.required) missing.push(at);
        }
      }
    }
    return body;
  };
  const payload = build(write.fields, values, '', values);
  if (write.patch && Object.keys(payload).length === 0) missing.push('form');
  // A list row that has content must be whole: `drawings[0].reference` empty while `kind` is chosen.
  return { payload, missing: [...new Set(missing)], invalid };
}

// The names a body may carry, in the path notation of `fieldPaths`.
export function unknownPaths(write, payload) {
  const allowed = new Set(fieldPaths(write.fields));
  const found = [];
  const walk = (body, prefix) => {
    for (const [key, value] of Object.entries(body)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'object' && value[0] !== null && !Array.isArray(value[0])) {
        if (!allowed.has(`${path}[]`)) found.push(path);
        for (const row of value) walk(row, `${path}[]`);
      } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        if (!allowed.has(path)) found.push(path);
        walk(value, path);
      } else if (!allowed.has(path)) found.push(path);
    }
  };
  walk(payload, '');
  return found;
}

// The last line before a request leaves the browser. The description is the only source of fields, so this can only
// fail if the description is wrong - and then the failure is here, in the developer's hands, rather than a 422 in a
// user's.
export function assertSendable(write, payload) {
  const extra = unknownPaths(write, payload);
  if (extra.length > 0) throw new Error(`Refusing to send field(s) the register does not declare: ${extra.join(', ')}`);
  return payload;
}

// ---------------------------------------------------------------------------------------------------
// Corrections

// A row can be corrected while it still stands. A row that was replaced is history; a withdrawn claim is no longer
// made, and the API refuses to correct it ("record a new claim instead").
export function isStanding(row) {
  return row?.superseded !== true && row?.withdrawn !== true;
}

function toFormValue(item, value) {
  if (value === null || value === undefined) return '';
  if (item.type === 'tri') return value === true ? 'true' : value === false ? 'false' : '';
  if (item.type === 'languages') return Array.isArray(value) ? value.join(', ') : '';
  return String(value);
}

// The form for a correction: the standing entry's values, and the link that makes the result a correction. Only the
// top-level scalar fields are carried; a nested group or list is typed again, because a stale nested value copied
// silently into a new entry is how a correction repeats an error it was meant to fix.
export function prefillCorrection(write, row) {
  const values = emptyValues(write.fields);
  for (const item of write.fields) {
    if (item.type === 'group' || item.type === 'list' || item.hidden) continue;
    if (Object.hasOwn(row, item.name)) values[item.name] = toFormValue(item, row[item.name]);
  }
  if (write.fields.some((item) => item.name === 'supersedesId')) values.supersedesId = row.id;
  return values;
}

// ---------------------------------------------------------------------------------------------------
// Reading

// The rows a register shows, from the response its list route gave. Operator roles and mandates are not routes of
// their own: they are part of the operator, and are read from the operator list.
export function deriveRows(register, response, target) {
  const mode = register.list.derive;
  if (!mode) { const nextCursor = nextCursorOf(response); return { items: response?.items ?? [], hasMore: Boolean(nextCursor), nextCursor }; }
  if (mode === 'history') return { items: response?.history ?? [], hasMore: false, current: response?.current ?? null };
  const operatorRow = (response?.items ?? []).find((item) => item.id === target.operatorId);
  if (!operatorRow) return { items: [], hasMore: false };
  if (mode === 'roles') return { items: (operatorRow.roles ?? []).map((role) => ({ id: `${operatorRow.id}:${role}`, role })), hasMore: false };
  return { items: operatorRow.mandates ?? [], hasMore: false };
}

// What a register needs chosen before it can be read.
export function targetFor(register, selection) {
  const needs = register.scope;
  if (needs === 'tenant') return { ready: true, params: {}, key: 'tenant' };
  if (needs === 'operator') {
    return { ready: Boolean(selection.operatorId), params: { id: selection.operatorId }, operatorId: selection.operatorId, key: `operator:${selection.operatorId || ''}` };
  }
  if (needs === 'packaging') {
    return { ready: Boolean(selection.packagingId), params: { id: selection.packagingId }, key: `packaging:${selection.packagingId || ''}` };
  }
  // A component is chosen among those of the approved bill of materials of a chosen packaging.
  if (needs === 'component') {
    return { ready: Boolean(selection.packagingId && selection.componentId), params: { id: selection.componentId }, key: `component:${selection.packagingId || ''}:${selection.componentId || ''}` };
  }
  if (needs === 'reuseSystem') {
    return { ready: Boolean(selection.systemId), params: { systemId: selection.systemId }, key: `system:${selection.systemId || ''}` };
  }
  const parent = register.parent;
  return {
    ready: Boolean(selection.packagingId && selection.parentId),
    params: { id: selection.packagingId, [parent.param]: selection.parentId },
    key: `child:${selection.packagingId || ''}:${selection.parentId || ''}`,
  };
}

// ---------------------------------------------------------------------------------------------------
// Refusals

const KNOWN_FIELD_NAMES = (() => {
  const names = new Set();
  const walk = (fields) => {
    for (const item of fields) {
      names.add(item.name);
      if (item.fields) walk(item.fields);
    }
  };
  for (const register of REGISTERS) {
    walk(register.write?.fields || []);
    for (const action of register.actions || []) walk(action.fields);
  }
  return names;
})();

// The field a refusal is about. The service names it in quotes inside its message (`Field "validTo" ...`, or the
// localized form of that), and a name is an API identifier, so it is taken only when it is one the screens know -
// text from a response never reaches the page as anything but a lookup key.
export function fieldOfRefusal(message) {
  for (const match of String(message || '').matchAll(/[„“"']([A-Za-z][A-Za-z0-9_.]*)[”“"']/gu)) {
    const leaf = match[1].split('.').at(-1);
    if (KNOWN_FIELD_NAMES.has(leaf)) return leaf;
  }
  return null;
}

// Which explanation a refused request gets. The text is the interface's own, in the interface's language: the
// message the service returned is English or localized by the service and says nothing the code does not, so it is
// used only to find the field it is about. Nothing in the response is rendered.
export function refusalKey({ code, status } = {}) {
  const value = String(code || '');
  if (value === 'CLIENT_NETWORK_ERROR') return 'regErrNetwork';
  if (value === 'BULK_EXPORT_BUSY') return 'errExportBusy';
  if (value === 'BULK_EXPORT_CLIENT_TOO_SLOW') return 'errExportTooSlow';
  if (/_PARTIES_NOT_DISTINCT$/u.test(value)) return 'regErrPartiesDistinct';
  if (/_DATES_DO_NOT_MATCH_STATUS$|_DATE_DOES_NOT_MATCH_STATE$/u.test(value)) return 'regErrDatesStatus';
  if (/_KEPT_UNTIL_BEFORE_PERIOD_END$/u.test(value)) return 'regErrKeptUntil';
  if (/^IMPORTER_RETENTION_ROLE_NOT_HELD$/u.test(value)) return 'regErrRoleNotHeld';
  if (/_FIELD_REQUIRED$/u.test(value)) return 'regErrRequired';
  if (/_FIELD_UNKNOWN$/u.test(value)) return 'regErrUnknownField';
  if (/_DATE_IN_FUTURE$/u.test(value)) return 'regErrFuture';
  if (/_DATE_INVALID$|_PERIOD_INVALID$|_BEFORE_/u.test(value)) return 'regErrDate';
  if (/_FIELD_INVALID$|_ID_INVALID$|_VALUE_INVALID$|_UNIT_UNSUPPORTED$|_COUNTRY_INVALID$|_ROLE_INVALID$|REQUEST_BODY_INVALID$/u.test(value)) return 'regErrInvalid';
  if (/SUPERSEDES_MISMATCH$/u.test(value)) return 'regErrSupersedes';
  if (/_IMMUTABLE$/u.test(value)) return 'regErrImmutable';
  if (/_ALREADY_|_EXISTS$|_WITHDRAWN$|_IDENTICAL$|_SELF$/u.test(value)) return 'regErrExists';
  if (/NOT_FOUND$/u.test(value)) return 'regErrNotFound';
  if (/_SHAPE_INVALID$|_COMBINATION_INVALID$|_INCOMPLETE$|_REQUIRED$|_NOT_APPLICABLE$|_NEEDS_|MISMATCH$|_NOT_HELD$|_NOT_COVERING$|_NOT_IN_PACKAGING$|_UNSUPPORTED$/u.test(value)) return 'regErrShape';
  if (status === 401) return 'regErrSession';
  if (status === 403) return 'regErrPermission';
  if (status === 404) return 'regErrNotFound';
  if (status === 405) return 'regErrImmutable';
  if (status === 409) return 'regErrExists';
  if (status === 413) return 'regErrTooLarge';
  if (status === 422) return 'regErrShape';
  if (status === 429) return 'regErrRate';
  if (status === null) return 'regErrNetwork';
  return 'regErrServer';
}

// Everything the form needs to explain a refusal.
export function describeRefusal(error) {
  const code = error?.code || error?.body?.error?.code || null;
  const status = error?.status ?? null;
  return {
    key: refusalKey({ code, status: error?.code === 'CLIENT_NETWORK_ERROR' ? null : status }),
    field: fieldOfRefusal(error?.body?.error?.message || error?.message),
    code,
    status,
    correlationId: error?.correlationId || null,
  };
}

// A short, stable reference for an identifier in a table: enough to tell two rows apart and to quote, not the
// whole UUID.
export function shortId(value) {
  const text = String(value ?? '');
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/iu.test(text) ? `${text.slice(0, 8)}…` : text;
}

export { REGISTER_BY_ID };

// ---------------------------------------------------------------------------------------------------
// Choosers read every page

// A chooser (packaging, operators, parent entries, re-use systems) holds the whole collection or says that it does not.
// A chooser that silently stopped at the first page would leave item 501 unreachable with nothing on screen to explain it.
export const CHOOSER_PAGE_LIMIT = 500;
export const CHOOSER_MAX_PAGES = 20;

// Reads pages of `pathFor(cursor)` (the cursor is null for the first page) until the API sends no `nextCursor`, at most `maxPages` pages. `isActive` is asked
// after every page: when the dependencies changed meanwhile the loop stops and the result is discarded by the caller, so a slow
// earlier request cannot overwrite a later one. `truncated` is true only when the safety stop fired with more still on the server.
export async function loadAllPages(api, pathFor, { maxPages = CHOOSER_MAX_PAGES, isActive = () => true } = {}) {
  const items = [];
  let hasMore = false;
  let pages = 0;
  let cursor = null;
  do {
    const body = await api(pathFor(cursor));
    pages += 1;
    items.push(...(body?.items ?? []));
    cursor = nextCursorOf(body);
    hasMore = Boolean(cursor) && (body?.items ?? []).length > 0;
    if (!isActive()) return { items, hasMore, truncated: false, pages, aborted: true };
  } while (hasMore && pages < maxPages);
  return { items, hasMore, truncated: hasMore, pages, aborted: false };
}

// ---------------------------------------------------------------------------------------------------
// Choosers that replace a typed identifier. A person is never asked to paste a UUID: the value is chosen from what the
// API holds, and the identifier stays visible, shortened, in the label so two similar entries can be told apart.

// Whether any field of a register's form (at any depth) uses the chooser `type`.
export function registerUsesChooser(register, type) {
  const walk = (fields = []) => fields.some((item) => item.type === type || (item.fields ? walk(item.fields) : false));
  return walk(register?.write?.fields);
}

const day = (value) => (value ? String(value).slice(0, 10) : '');

// The packaging's recent assessments, newest first, for the change-log's "assessment made after the change".
export function assessmentChoices(items, fillText, labels) {
  return (items || []).map((item) => ({
    id: item.id,
    label: fillText(labels.option, {
      rule: item.ruleId,
      outcome: labels.outcome(item.outcome),
      date: day(item.evaluatedAt),
      id: shortId(item.id),
    }),
  }));
}

export function evidenceChoices(items, fillText, labels) {
  return (items || []).map((item) => ({
    id: item.id,
    label: fillText(labels.option, { type: item.evidence_type ?? '', version: item.version ?? '', file: item.normalized_filename ?? '', id: shortId(item.id) }),
  }));
}

// The recorded heavy-metal and PFAS results of the packaging, of the chosen kind.
export function substanceResultChoices({ heavyMetals = [], pfas = [] } = {}, resultKind = '') {
  const rows = resultKind === 'heavy_metal' ? heavyMetals : resultKind === 'pfas' ? pfas : [];
  return rows.filter((row) => !row.superseded).map((row) => ({
    id: row.id,
    label: [row.metal ?? row.analysisType, row.sampleId, row.componentId, day(row.measuredOn), `(${shortId(row.id)})`].filter(Boolean).join(' - '),
  }));
}

// Mandates are part of the operator list. Only mandates that are not ended are offered; the register that holds them
// states the dates.
export function mandateChoices(operatorItems, fillText, labels, { representedOperatorId = '' } = {}) {
  const seen = new Map();
  for (const operatorRow of operatorItems || []) {
    for (const mandate of operatorRow.mandates || []) {
      if (representedOperatorId && mandate.representedOperatorId !== representedOperatorId) continue;
      seen.set(mandate.id, {
        id: mandate.id,
        label: fillText(labels.option, { reference: mandate.writtenMandateReference, represented: mandate.representedOperatorName, id: shortId(mandate.id) }),
      });
    }
  }
  return [...seen.values()];
}
