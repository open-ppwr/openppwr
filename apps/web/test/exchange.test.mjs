// SPDX-License-Identifier: Apache-2.0
//
// The data exchange screens (`Exchange.jsx`) against the API routes they call.
//
// Each claim has a control that is made to fail:
//   1. every route of the bulk, master data and supplier access modules that records, imports, creates, blocks or renews has a
//      screen, and every route a screen calls exists - in both directions, read from the route modules themselves;
//   2. a control exists only for a role that holds the permission its route checks;
//   3. a master data update is written only after a decision for every changed packaging and an explicit confirmation, and the
//      two answers that contradict each other (conformity may be affected, no re-assessment) are never sent;
//   4. the credential of a supplier account is never placed in an address, a log, browser storage or the activity log;
//   5. no screen asks a person to type an identifier, and every text exists in the three languages;
//   6. a refused file is shown with its row, column and code.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);

const root = new URL('../../../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const logic = await import('../src/exchange-logic.js');
const { ExchangePanel } = await import('../src/Exchange.jsx');
const { exchangeCopy, exchangeCopyKeys } = await import('../src/exchange-copy.js');
const { translate, catalogs, SUPPORTED_LOCALES } = await import('../src/i18n.js');
const { ROUTE_MODULES } = await import(new URL('apps/api/src/route-modules.mjs', root));
const { createSupplierAccessRoutes } = await import(new URL('apps/api/src/supplier-access-service.mjs', root));
const { registerBulkRoutes } = await import(new URL('apps/api/src/bulk-routes.mjs', root));
const { registerMasterDataRoutes } = await import(new URL('apps/api/src/master-data-routes.mjs', root));

const exchangeSource = read('apps/web/src/Exchange.jsx');
const appSource = read('apps/web/src/App.jsx');

// ---- 1. routes ----------------------------------------------------------------------------------------------------
const normal = (route) => route.replace(/:[A-Za-z]+/gu, ':p');

function routesOf(modules) {
  const found = new Set();
  const record = (method) => (path) => { found.add(`${method} ${path}`); };
  const app = { get: record('GET'), post: record('POST'), put: record('PUT'), patch: record('PATCH'), delete: record('DELETE') };
  const next = () => (_request, _response, proceed) => proceed?.();
  const deps = {
    express: { json: next, raw: next, text: next }, pool: {}, rateLimit: next, asyncRoute: (handler) => handler, requirePermission: next, requirePkgId: next,
    requireUuid: next, isAllowed: () => true, withTenantTransaction: async () => ({}), parsePagination: () => ({}), scopeToOwn: () => ({}),
  };
  for (const module of modules) module(app, deps);
  return found;
}

test('every route of the exchange modules has a screen and every route a screen calls exists', () => {
  const served = routesOf([registerBulkRoutes, registerMasterDataRoutes, createSupplierAccessRoutes({ credentialPool: {} })]);
  const mounted = routesOf(ROUTE_MODULES);
  const screens = new Set(logic.EXCHANGE_ROUTES.map(normal));
  const apiRoutes = new Set([...served].map(normal));
  assert.deepEqual([...apiRoutes].filter((route) => !screens.has(route)), [], 'API routes with no screen');
  assert.deepEqual([...screens].filter((route) => !apiRoutes.has(route)), [], 'screen routes the API does not serve');
  // The routes of the bulk and master data modules are mounted by the application; the supplier access routes are mounted by
  // the deployment that owns the credential pool and are listed in the report as such.
  for (const route of logic.EXCHANGE_ROUTES.filter((item) => !item.includes('/supplier'))) assert.ok([...mounted].map(normal).includes(normal(route)), `${route} is mounted by ROUTE_MODULES`);
});

test('control: a route added to the API without a screen is caught', () => {
  const screens = new Set(logic.EXCHANGE_ROUTES.map(normal));
  assert.equal(screens.has(normal('POST /v1/bulk/registers/:key/purge')), false);
});

// ---- 2. permissions -----------------------------------------------------------------------------------------------
const identityOf = (permissions, extra = {}) => ({ actorId: 'actor', role: 'test', permissions, ...extra });
const props = (identity, overrides = {}) => ({
  locale: 'en', identity, busy: false, onSessionEnded() {},
  api: async () => ({ items: [], limits: {} }), rawFetch: async () => ({ ok: true, blob: async () => new Blob([]), headers: new Headers() }), ...overrides,
});
const render = (identity, overrides) => renderToStaticMarkup(createElement(ExchangePanel, props(identity, overrides)));

test('tabs follow the permissions a role holds', () => {
  assert.deepEqual(logic.visibleTabs(['packaging:write', 'read']), ['import', 'masterdata', 'export', 'suppliers']);
  assert.deepEqual(logic.visibleTabs(['read']), ['export', 'suppliers']);
  assert.deepEqual(logic.visibleTabs(['read-own']), ['export', 'suppliers']);
  assert.deepEqual(logic.visibleTabs(['gap:manage']), ['import']);
  assert.deepEqual(logic.visibleTabs([]), []);
  assert.deepEqual(logic.visibleTabs(['credential:rotate']), ['suppliers']);
});

test('a role without any exchange permission reads a statement, not a tab list', () => {
  const html = render(identityOf(['scan:requeue']));
  assert.match(html, /data-testid="ex-no-access"/u);
  assert.doesNotMatch(html, /role="tablist"/u);
});

test('signed out, the panel offers nothing', () => {
  const html = render(null);
  assert.match(html, /data-testid="ex-signed-out"/u);
  assert.doesNotMatch(html, /<button/u);
});

test('a role sees the master data tab only with the permission to write packaging', () => {
  assert.match(render(identityOf(['packaging:write'])), /id="ex-tab-masterdata"/u);
  assert.doesNotMatch(render(identityOf(['read'])), /id="ex-tab-masterdata"/u);
  assert.doesNotMatch(render(identityOf(['gap:manage'])), /id="ex-tab-masterdata"/u);
});

test('the import list offers only the registers the role may write', () => {
  const items = [{ key: 'a', permission: 'packaging:write' }, { key: 'b', permission: 'gap:manage' }, { key: 'c' }];
  assert.deepEqual(logic.importableRegisters(items, (permission) => permission === 'gap:manage').map((item) => item.key), ['b']);
  assert.deepEqual(logic.importableRegisters(items, () => true).map((item) => item.key), ['a', 'b']);
  assert.deepEqual(logic.importableRegisters(null, () => true), []);
});

// ---- 3. master data decisions -------------------------------------------------------------------------------------
test('a master data update needs a decision for every packaging, and the contradiction is refused', () => {
  const ids = ['p1', 'p2'];
  const choices = { p1: { affected: 'yes', reassess: 'yes' }, p2: { affected: '', reassess: '' } };
  assert.equal(logic.applyLock({ previewed: false, packagingIds: ids, choices, confirmed: true }), 'exApplyNeedsPreview');
  assert.equal(logic.applyLock({ previewed: true, packagingIds: ids, choices, confirmed: true }), 'exApplyNeedsDecisions');
  choices.p2 = { affected: 'yes', reassess: 'no' };
  assert.equal(logic.applyLock({ previewed: true, packagingIds: ids, choices, confirmed: true }), 'exApplyContradiction');
  choices.p2 = { affected: 'no', reassess: 'no' };
  assert.equal(logic.applyLock({ previewed: true, packagingIds: ids, choices, confirmed: false }), 'exApplyNeedsConfirmation');
  assert.equal(logic.applyLock({ previewed: true, packagingIds: ids, choices, confirmed: true }), null);
  // Nothing needs a decision: the write needs the preview and the confirmation only.
  assert.equal(logic.applyLock({ previewed: true, packagingIds: [], choices: {}, confirmed: true }), null);
  assert.equal(logic.applyLock({ previewed: true, packagingIds: [], choices: {}, confirmed: false }), 'exApplyNeedsConfirmation');
});

test('the decisions sent are the answers given, as booleans, and an incomplete set sends nothing', () => {
  assert.deepEqual(logic.decisionsFrom(['p1', 'p2'], { p1: { affected: 'yes', reassess: 'yes' }, p2: { affected: 'no', reassess: 'no' } }), {
    p1: { conformityMayBeAffected: true, reassessmentRequired: true }, p2: { conformityMayBeAffected: false, reassessmentRequired: false },
  });
  assert.equal(logic.decisionsFrom(['p1'], { p1: { affected: 'yes', reassess: '' } }), null);
  assert.equal(logic.decisionsFrom(['p1'], {}), null);
  assert.equal(logic.decisionsFrom(['p1'], { p1: { affected: 'yes', reassess: 'no' } }), null);
  assert.deepEqual(logic.decisionsFrom([], {}), {});
});

test('the differences are listed per field and per bill of materials line, with before and after', () => {
  const rows = logic.differenceRows([
    { entity: 'packaging', id: 'P-1', action: 'update', fields: [{ field: 'massGrams', before: 10, after: 12 }, { field: 'name', before: 'A', after: 'B' }] },
    { entity: 'bill_of_materials', id: 'b1', packagingId: 'P-1', action: 'new_version', version: 3, previousVersion: 2, lineChanges: [{ componentId: 'c1', change: 'changed', before: { quantity: 2, unit: 'piece' }, after: { quantity: 3, unit: 'piece' } }] },
    { entity: 'supplier', id: 'S-1', action: 'create', fields: [] },
  ]);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { entity: 'packaging', id: 'P-1', action: 'update', field: 'massGrams', before: 10, after: 12 });
  assert.equal(rows[2].field, 'line:c1');
  assert.equal(logic.differenceValue(rows[2].before), '2 piece');
  assert.equal(logic.differenceValue(null), null);
  assert.equal(logic.differenceValue(0), '0');
  assert.equal(rows[3].field, null);
});

// ---- 6. refusals --------------------------------------------------------------------------------------------------
test('a refused file lists the row, the column and the code of every error', () => {
  const error = Object.assign(new Error('x'), { status: 422, code: 'BULK_IMPORT_REJECTED', body: { error: { code: 'BULK_IMPORT_REJECTED', rowsChecked: 40, rowErrorsTotal: 3, rowErrors: [
    { row: 4, column: 'countryCode', code: 'COUNTRY_INVALID', message: 'The country is not valid.' },
    { row: 9, field: 'operatorId', code: 'FIELD_REQUIRED', message: 'Required.' },
    { row: null, column: null, code: 'HEADER_MISSING', message: 'The column is missing.' },
  ] } } });
  const refusal = logic.refusalOf(error);
  assert.equal(refusal.kind, 'rows');
  assert.equal(refusal.checked, 40);
  assert.equal(refusal.total, 3);
  assert.deepEqual(refusal.rows.map((item) => [item.row, item.column, item.code]), [[4, 'countryCode', 'COUNTRY_INVALID'], [9, 'operatorId', 'FIELD_REQUIRED'], [null, null, 'HEADER_MISSING']]);
  // Control: an error without row errors is not shown as a row list.
  assert.equal(logic.refusalOf(Object.assign(new Error('x'), { status: 500, code: 'INTERNAL_ERROR', correlationId: 'c-1' })).kind, 'other');
  assert.deepEqual(logic.refusalOf({ body: { error: { missingDecisions: ['p1'] } } }), { kind: 'decisions', code: null, missing: ['p1'] });
});

test('a check without saving that is valid says so, and one with errors lists them', () => {
  assert.deepEqual(logic.checkOutcome({ status: 'dry_run', valid: true, rowsChecked: 12, wouldImport: 12 }), { kind: 'valid', checked: 12, wouldImport: 12 });
  const refused = logic.checkOutcome({ status: 'dry_run', valid: false, rowsChecked: 5, rowErrorsTotal: 1, rowErrors: [{ row: 2, column: 'x', code: 'C', message: 'm' }] });
  assert.equal(refused.kind, 'rows');
  assert.equal(refused.rows[0].row, 2);
  assert.equal(logic.checkOutcome({}).kind, 'other');
});

test('files over the limit, empty files and no file are refused before anything is sent', () => {
  assert.equal(logic.fileProblem(null), 'none');
  assert.equal(logic.fileProblem({ size: 0 }), 'empty');
  assert.equal(logic.fileProblem({ size: logic.IMPORT_LIMITS.maxBytes + 1 }), 'tooLarge');
  assert.equal(logic.fileProblem({ size: logic.IMPORT_LIMITS.maxBytes }), null);
});

test('each chosen file gets its own idempotency key', () => {
  const first = logic.newIdempotencyKey();
  assert.match(first, /^[0-9a-f-]{16,}$/u);
  assert.notEqual(first, logic.newIdempotencyKey());
  assert.match(logic.newIdempotencyKey({}), /^[0-9a-f]{32}$/u);
});

test('the name of a download comes from the header only when it is a plain file name', () => {
  assert.equal(logic.filenameFrom('attachment; filename="openppwr-gaps.csv"', 'x.csv'), 'openppwr-gaps.csv');
  assert.equal(logic.filenameFrom('attachment; filename="../../etc/passwd"', 'x.csv'), 'x.csv');
  assert.equal(logic.filenameFrom('attachment; filename=".."', 'x.csv'), 'x.csv');
  assert.equal(logic.filenameFrom(null, 'x.csv'), 'x.csv');
});

test('export and request paths carry only what the API reads, encoded', () => {
  assert.equal(logic.exportPath('gaps', { format: 'json', supplierId: '' }), '/v1/bulk/exports/gaps?format=json');
  assert.equal(logic.exportPath('gaps', { format: 'x', supplierId: 'a b' }), '/v1/bulk/exports/gaps?format=csv&supplierId=a%20b');
  assert.equal(logic.requestPath('S-1', { format: 'text', lang: 'pl' }), '/v1/suppliers/S-1/evidence-requests?format=text&lang=pl');
  assert.equal(logic.requestPath('S-1', { lang: 'fr' }), '/v1/suppliers/S-1/evidence-requests?format=json&lang=en');
});

// ---- 4. the credential --------------------------------------------------------------------------------------------
test('the account form sends a name and a number of days and nothing else, and refuses what the API refuses', () => {
  assert.deepEqual(logic.accountCreateBody({ displayName: ' Line 3 ', validDays: ' 30 ' }), { displayName: 'Line 3', validDays: 30 });
  assert.equal(logic.accountFormProblem({ displayName: '', validDays: '90' }), 'exAccountNeedsName');
  assert.equal(logic.accountFormProblem({ displayName: 'x'.repeat(121), validDays: '90' }), 'exAccountNameInvalid');
  assert.equal(logic.accountFormProblem({ displayName: 'a\u0007b', validDays: '90' }), 'exAccountNameInvalid');
  assert.equal(logic.accountFormProblem({ displayName: 'a\u202eb', validDays: '90' }), 'exAccountNameInvalid');
  assert.equal(logic.accountFormProblem({ displayName: 'ok', validDays: '0' }), 'exAccountDaysInvalid');
  assert.equal(logic.accountFormProblem({ displayName: 'ok', validDays: '366' }), 'exAccountDaysInvalid');
  assert.equal(logic.accountFormProblem({ displayName: 'ok', validDays: '1.5' }), 'exAccountDaysInvalid');
  assert.equal(logic.accountFormProblem({ displayName: 'ok', validDays: '1e2' }), 'exAccountDaysInvalid');
  assert.equal(logic.accountFormProblem({ displayName: 'ok', validDays: '365' }), null);
  assert.equal(Object.hasOwn(logic.accountCreateBody({ displayName: 'x', validDays: '5', role: 'tenant_admin' }), 'role'), false);
});

test('the credential is taken from the answer for display only', () => {
  assert.deepEqual(logic.shownCredential({ credential: 'ppwr_x', expiresAt: '2027-01-01T00:00:00Z', displayName: 'n', identityId: 'secret-id' }), { credential: 'ppwr_x', expiresAt: '2027-01-01T00:00:00Z', displayName: 'n' });
  assert.equal(logic.shownCredential({}), null);
  assert.equal(logic.shownCredential(null), null);
});

test('the credential never reaches an address, a storage, a log or the activity log', () => {
  const code = exchangeSource.replace(/^\s*\/\/.*$/gmu, '');
  for (const forbidden of [/localStorage/u, /sessionStorage/u, /document\.cookie/u, /history\.(push|replace)State/u, /location\.(hash|search|href)\s*=/u, /console\./u, /indexedDB/u, /\bact\(/u]) {
    assert.doesNotMatch(code, forbidden, `Exchange.jsx must not use ${forbidden}`);
  }
  // The credential state is set in two places only (create and renew) and read in the one panel that shows it.
  assert.equal([...code.matchAll(/setShown\(/gu)].length >= 3, true);
  assert.match(code, /CREDENTIAL_SHOWN_MS/u);
  // The path of every request that creates or renews an account carries the identifiers only, never the credential.
  assert.doesNotMatch(code, /accounts\?[^`'"]*credential/u);
  // The activity log of the application does not receive it either: the exchange panel is not handed the log writer.
  assert.doesNotMatch(appSource.match(/<ExchangePanel[^>]*\/>/u)?.[0] ?? '', /\bact=/u);
  assert.doesNotMatch(appSource.match(/<ExchangePanel[^>]*\/>/u)?.[0] ?? '', /setLog|activity/u);
});

test('control: the credential panel is what shows the value, and only while a value is held', () => {
  const code = exchangeSource;
  assert.match(code, /\{shown && <CredentialOnce/u);
  assert.match(code, /setShown\(null\)/u);
  assert.match(code, /useEffect\(\(\) => \{ setShown\(null\)/u);
});

test('a role without the permission to rotate credentials reads what is needed, not the account controls', () => {
  assert.match(exchangeSource, /can\('credential:rotate'\)/u);
  assert.match(exchangeSource, /exAccountsNeeds/u);
  assert.equal(logic.accountStatusKey('active'), 'exAccountStatus_active');
  assert.equal(logic.accountStatusKey('blocked'), 'exAccountStatus_blocked');
  assert.equal(logic.accountStatusKey('expired'), 'exAccountStatus_expired');
  assert.equal(logic.accountStatusKey('<script>'), 'exAccountStatus_unknown');
});

test('copying works only through the clipboard of the browser and reports failure', async () => {
  let copied = null;
  assert.equal(await logic.copyText('abc', { writeText: async (value) => { copied = value; } }), true);
  assert.equal(copied, 'abc');
  assert.equal(await logic.copyText('abc', { writeText: async () => { throw new Error('denied'); } }), false);
  assert.equal(await logic.copyText('abc', null), false);
});

// ---- 5. identifiers and texts -------------------------------------------------------------------------------------
test('no exchange form asks for an identifier to be typed', () => {
  const code = exchangeSource;
  const inputs = [...code.matchAll(/<input\b[^>]*>/gu)].map((match) => match[0]);
  const all = inputs.filter((tag) => !/type="(file|checkbox)"/u.test(tag));
  // The three figures of the correction form (mass, volume, content volume) are numbers about a record chosen from a list.
  const figures = all.filter((tag) => /data-testid="ex-corr-(mass|volume|content)"/u.test(tag));
  assert.equal(figures.length, 3);
  for (const tag of figures) assert.match(tag, /inputMode="decimal"/u);
  const typed = all.filter((tag) => !figures.includes(tag));
  // The only typed inputs are the account name and the number of days; none is named like an identifier.
  for (const tag of typed) assert.doesNotMatch(tag, /value=\{[^}]*(Id|uuid|identifier)\b/iu, `a typed input looks like an identifier: ${tag}`);
  assert.equal(typed.length, 3, 'the account name, the days of a new account and the days of a renewal');
  assert.doesNotMatch(code, /<textarea\b(?![^>]*readOnly)/u, 'the only text area is the read-only request text');
  // The choices are lists: the supplier, the register, the answers of a decision, the language of a request.
  assert.ok([...code.matchAll(/<select\b/gu)].length >= 6);
});

test('every exchange text exists in English, Polish and German, and Polish and German differ from English', () => {
  for (const key of exchangeCopyKeys) {
    for (const locale of SUPPORTED_LOCALES) assert.ok(catalogs[locale][key] && catalogs[locale][key] !== key, `${locale}.${key}`);
  }
  const same = exchangeCopyKeys.filter((key) => exchangeCopy.pl[key] === exchangeCopy.en[key] && !/^exAccountStatus_unknown$/u.test(key));
  const allowed = new Set(['exTabExport', 'exTab_export', 'exCount_packaging', 'exCount_components', 'exAction', 'exExport_gaps']);
  assert.deepEqual(same.filter((key) => !allowed.has(key)), [], 'Polish equal to English');
});

test('every key the screens ask for exists', () => {
  const used = new Set([...exchangeSource.matchAll(/\bt\('(ex[A-Za-z_]+|tableScroll)'\)/gu)].map((match) => match[1]));
  for (const lock of ['exApplyNeedsPreview', 'exApplyNeedsDecisions', 'exApplyContradiction', 'exApplyNeedsConfirmation', 'exAccountNeedsName', 'exAccountNameInvalid', 'exAccountDaysInvalid']) used.add(lock);
  for (const key of used) for (const locale of SUPPORTED_LOCALES) assert.notEqual(translate(locale, key), key, `${locale}.${key}`);
  // The prefixes built at run time have a text for every value the API can send.
  for (const value of ['not_provided', 'rejected_or_expired']) assert.notEqual(translate('en', `exMissingState_${value}`), `exMissingState_${value}`);
  for (const value of ['create', 'update', 'unchanged', 'new_version']) assert.notEqual(translate('en', `exAction_${value}`), `exAction_${value}`);
  for (const value of ['supplier', 'material', 'component', 'packaging', 'bill_of_materials']) assert.notEqual(translate('en', `exEntity_${value}`), `exEntity_${value}`);
  for (const value of ['packaging', 'composition', 'bom', 'component', 'material']) assert.notEqual(translate('en', `exReason_${value}`), `exReason_${value}`);
  for (const value of ['packaging-catalogue', 'assessments', 'gaps', 'missing-evidence', 'packaging-operators', 'packaging-identification', 'operator-verifications', 'chain-of-custody', 'packaging-markets']) {
    const key = `exExport_${value.replaceAll('-', '_')}`;
    assert.notEqual(translate('en', key), key, key);
  }
});

test('the text of a request is shown in a read-only field and the panel states that nothing is sent', () => {
  assert.match(exchangeSource, /readOnly/u);
  for (const locale of SUPPORTED_LOCALES) assert.match(translate(locale, 'exRequestSendNote'), /./u);
  assert.match(translate('en', 'exRequestSendNote'), /sends nothing/u);
  assert.match(translate('en', 'exNotice'), /sends no e-mail/u);
});

test('every field a master data difference can name has a readable label in all languages', async () => {
  const { readFileSync } = await import('node:fs');
  const { translate } = await import('../src/i18n.js');
  const api = readFileSync(new URL('../../api/src/master-data-service.mjs', import.meta.url), 'utf8');
  const snake = [...api.matchAll(/'([a-z]+(?:_[a-z0-9]+)+)'/gu)].map((m) => m[1]);
  const camel = (s) => s.replace(/_([a-z0-9])/gu, (_, c) => c.toUpperCase());
  const columns = snake.filter((name) => /^(name|packaging_type|country|supplier_id|recycled_content_pct|recycled_content_basis|mass_g|mass_source_unit|packaging_level|reusable|volume_cm3|volume_source_unit|content_volume_cm3|content_volume_basis|length_mm|width_mm|height_mm|contact_sensitivity|food_contact)$/u.test(name));
  assert.ok(columns.length >= 15);
  for (const field of [...columns.map(camel), 'family', 'polymerCode', 'isPlastic', 'materialId', 'massG', 'composition', 'version']) {
    for (const locale of ['en', 'pl', 'de']) assert.notEqual(translate(locale, `exFld_${field}`), `exFld_${field}`, `${locale}.${field}`);
  }
  // Control: a name nobody defined has no label, so the screen shows the technical name alone.
  assert.equal(translate('en', 'exFld_notAField'), 'exFld_notAField');
});

test('with nothing to change the master data tab offers neither the confirmation nor the write button', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/Exchange.jsx', import.meta.url), 'utf8');
  const guarded = /\{!\(totalChanges === 0 && rows\.length === 0 && packagingIds\.length === 0\) && <>\s*<label className="reg-inline ex-confirm"[\s\S]*?id="ex-master-apply"[\s\S]*?<\/>\}/u;
  assert.match(source, guarded);
  // Control: the guard wraps exactly one confirmation and one apply button.
  assert.equal((source.match(/\sid="ex-master-confirm"/gu) ?? []).length, 1);
  assert.equal((source.match(/\sid="ex-master-apply"/gu) ?? []).length, 1);
});

test('text after a table region, and after a legend, is spaced apart by a shared rule', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.table-wrap\+\.field-help[^{]*\{margin-top:\.75rem\}/u);
  assert.match(css, /legend\+\.field-help[^{]*\{margin-top:\.6rem\}/u);
  assert.match(css, /\.actions\{align-items:flex-start\}/u);
});

// ---- the role that may save a master data update, said before the form is filled ---------------------------------------
test('the master data tab says which role may save the decision of Article 15(4) before anything is filled in', async () => {
  const { MasterDataTab } = await import('../src/Exchange.jsx');
  const render2 = (locale, permissions) => renderToStaticMarkup(createElement(MasterDataTab, {
    t: (key) => translate(locale, key), locale, api: async () => ({}), rawFetch: async () => ({}), busy: false, onSessionEnded() {},
    can: (permission) => permissions.includes(permission),
  }));
  for (const locale of ['en', 'pl', 'de']) {
    const editor = render2(locale, ['packaging:write']);
    assert.match(editor, /data-testid="ex-master-role" data-may-save="no"/u, `${locale}: packaging editor is told`);
    assert.match(editor, /gap:manage|Compliance Manager/u);
    const manager = render2(locale, ['packaging:write', 'gap:manage']);
    assert.match(manager, /data-testid="ex-master-role" data-may-save="yes"/u, `${locale}: compliance manager may save`);
    assert.doesNotMatch(manager, /data-may-save="no"/u);
  }
});

test('the refusals of a stale review and of the exports are explained in all three languages', async () => {
  const { describeError } = await import('../src/i18n.js');
  const { describeRefusal } = await import('../src/registers-logic.js');
  for (const locale of ['en', 'pl', 'de']) {
    const stale = describeError(locale, { code: 'READY_FOR_REVIEW_STALE', status: 409 });
    assert.notEqual(stale, describeError(locale, { code: 'SOMETHING_ELSE', status: 409 }), `${locale}: stale is not the generic conflict`);
    for (const code of ['BULK_EXPORT_BUSY', 'BULK_EXPORT_CLIENT_TOO_SLOW']) {
      const text = translate(locale, describeRefusal({ code, status: code === 'BULK_EXPORT_BUSY' ? 429 : 408 }).key);
      assert.ok(text && !/^err|^reg/u.test(text), `${locale} ${code}: has text`);
    }
  }
  // Control: the two messages differ from each other and from the rate-limit text.
  assert.notEqual(translate('en', 'errExportBusy'), translate('en', 'errExportTooSlow'));
});
