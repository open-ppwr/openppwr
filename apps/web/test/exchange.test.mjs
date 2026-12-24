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

const exchangeSource = read('apps/web/src/Exchange.jsx');
const appSource = read('apps/web/src/App.jsx');

// ---- 1. routes ----------------------------------------------------------------------------------------------------
const normal = (route) => route.replace(/:[A-Za-z]+/gu, ':p').replace(/\{[A-Za-z]+\}/gu, ':p');
const contract = JSON.parse(read('docs/api/openapi-v2.json'));
const contractRoutes = () => new Set(Object.entries(contract.paths).flatMap(([path, item]) => Object.keys(item).filter((method) => /^(get|post|patch|put|delete)$/u.test(method)).map((method) => normal(`${method.toUpperCase()} ${path}`))));
const EXCHANGE_FAMILY = /^\/v2\/(?:imports|exports|suppliers\/\{\w+\}\/(?:accounts|evidence-requests)|supplier-accounts\/)/u;

test('every route of the exchange screens exists in the contract and every contract route of the family has a screen', () => {
  const served = contractRoutes();
  const screens = new Set(logic.EXCHANGE_ROUTES.map(normal));
  const family = new Set(Object.entries(contract.paths).filter(([path]) => EXCHANGE_FAMILY.test(path))
    .flatMap(([path, item]) => Object.keys(item).filter((method) => /^(get|post|patch|put|delete)$/u.test(method)).map((method) => normal(`${method.toUpperCase()} ${path}`))));
  assert.ok(family.size >= 8, 'the family was read from the contract');
  assert.deepEqual([...screens].filter((route) => !served.has(route)), [], 'screen routes the API does not serve');
  assert.deepEqual([...family].filter((route) => !screens.has(route)), [], 'API routes with no screen');
});

test('control: a route added to the API without a screen is caught', () => {
  const screens = new Set(logic.EXCHANGE_ROUTES.map(normal));
  assert.equal(screens.has(normal('POST /v2/imports/purge')), false);
  assert.equal(contractRoutes().has(normal('POST /v2/imports/purge')), false);
});

// ---- 2. permissions -----------------------------------------------------------------------------------------------
const identityOf = (permissions, extra = {}) => ({ actorId: 'actor', role: 'test', permissions, ...extra });
const props = (identity, overrides = {}) => ({
  locale: 'en', identity, busy: false, onSessionEnded() {},
  api: async () => ({ items: [], limits: {} }), rawFetch: async () => ({ ok: true, blob: async () => new Blob([]), headers: new Headers() }), ...overrides,
});
const render = (identity, overrides) => renderToStaticMarkup(createElement(ExchangePanel, props(identity, overrides)));

test('tabs follow the permissions a role holds', () => {
  assert.deepEqual(logic.visibleTabs(['packaging:write', 'read']), ['import', 'export', 'suppliers']);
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

test('there is no master data tab of its own: it is a kind of the one import screen', () => {
  for (const permissions of [['packaging:write'], ['read'], ['gap:manage']]) assert.doesNotMatch(render(identityOf(permissions)), /id="ex-tab-masterdata"/u);
  assert.equal(logic.TABS.some((tab) => tab.id === 'masterdata'), false);
  assert.equal(logic.MASTER_DATA_IMPORT_KIND, 'master-data');
});

test('the import list offers only the kinds the role may write', () => {
  const items = [{ kind: 'a', permission: 'packaging:write' }, { kind: 'b', permission: 'gap:manage' }, { permission: 'read' }, { kind: 'c' }];
  assert.deepEqual(logic.importableRegisters(items, (permission) => permission === 'gap:manage').map((item) => item.kind), ['b']);
  assert.deepEqual(logic.importableRegisters(items, () => true).map((item) => item.kind), ['a', 'b']);
  assert.deepEqual(logic.importableRegisters(null, () => true), []);
});

// ---- the import run of /v2: one screen, a trial, the list of refused rows ---------------------------------------------------
test('a trial and the import go to one route with the kind and the mode named', () => {
  assert.equal(logic.importRequest('market-quantities', 'validate'), '/v2/imports?kind=market-quantities&mode=validate');
  assert.equal(logic.importRequest('register:epr-status', 'apply'), '/v2/imports?kind=register%3Aepr-status&mode=apply');
  // Control: any mode that is not apply is a trial; nothing is saved by accident.
  assert.equal(logic.importRequest('x', 'anything'), '/v2/imports?kind=x&mode=validate');
  assert.equal(logic.importTemplatePath('master-data'), '/v2/imports/kinds/master-data/template');
  assert.equal(logic.importRunPath('r 1'), '/v2/imports/r%201');
});

test('a run is read into counts and the list of refused rows, and an accepted run says so', () => {
  const rejected = logic.runOutcome({ id: 'r1', mode: 'apply', status: 'rejected', rowCounts: { checked: 40, accepted: 37, rejected: 3 }, errorsTotal: 3, errorsTruncated: false, errors: [
    { row: 4, source: 'file', column: 'country', code: 'COUNTRY_INVALID', message: 'The country is not valid.' },
    { row: null, source: null, column: null, code: 'HEADER_MISSING', message: 'The column is missing.' },
  ] });
  assert.equal(rejected.kind, 'rows');
  assert.deepEqual([rejected.checked, rejected.accepted, rejected.rejected, rejected.total, rejected.shown], [40, 37, 3, 3, 2]);
  assert.deepEqual(rejected.rows.map((item) => [item.row, item.column, item.code]), [[4, 'country', 'COUNTRY_INVALID'], [null, null, 'HEADER_MISSING']]);
  assert.equal(logic.runOutcome({ status: 'validated', mode: 'validate', rowCounts: { checked: 12, accepted: 12, rejected: 0 }, errors: [] }).kind, 'valid');
  assert.equal(logic.runOutcome({ status: 'accepted', mode: 'apply', replayed: true, rowCounts: { checked: 12, accepted: 12, rejected: 0 }, errors: [] }).replayed, true);
  assert.equal(logic.runOutcome({ status: 'accepted', rowCounts: { checked: 1, accepted: 1, rejected: 0 }, errors: [] }).kind, 'done');
  // Control: a validated run that nevertheless lists errors is not shown as clean.
  assert.equal(logic.runOutcome({ status: 'validated', rowCounts: { checked: 2, accepted: 1, rejected: 1 }, errors: [{ row: 2, code: 'X', message: 'm' }] }).kind, 'rows');
});

test('the rows of a refused apply are read from the run the Location header names', () => {
  assert.equal(logic.runIdFromLocation('/v2/imports/3f2a-11'), '3f2a-11');
  assert.equal(logic.runIdFromLocation('https://x.example/v2/imports/abc/'), 'abc');
  assert.equal(logic.runIdFromLocation('/v2/gaps/abc'), null);
  assert.equal(logic.runIdFromLocation(null), null);
});

test('the decisions of Article 15(4) are asked for the packagings the run names, and travel with the document', () => {
  const run = { errors: [{ code: 'MASTER_DATA_DECISION_REQUIRED', column: 'P-1' }, { code: 'FIELD_REQUIRED', column: 'name' }, { code: 'MASTER_DATA_DECISION_REQUIRED', column: 'P-2' }, { code: 'MASTER_DATA_DECISION_REQUIRED', column: 'P-1' }] };
  assert.deepEqual(logic.decisionPackagingIds(run), ['P-1', 'P-2']);
  assert.deepEqual(logic.decisionPackagingIds({ errors: [{ code: 'FIELD_REQUIRED', column: 'name' }] }), []);
  assert.deepEqual(logic.rowsWithoutDecisions(run.errors).map((item) => item.code), ['FIELD_REQUIRED']);
  const decisions = { 'P-1': { conformityMayBeAffected: true, reassessmentRequired: true } };
  assert.deepEqual(JSON.parse(logic.importBody('master-data', '{"suppliers":[]}', decisions)), { payload: { suppliers: [] }, decisions });
  // Controls: no decisions, another kind, or text that is not JSON are sent as they are.
  assert.equal(logic.importBody('master-data', '{"a":1}', null), '{"a":1}');
  assert.equal(logic.importBody('market-quantities', 'a,b', decisions), 'a,b');
  assert.equal(logic.importBody('master-data', 'not json', decisions), 'not json');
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
  assert.equal(logic.exportPath('master-data'), '/v2/exports/master-data');
  assert.equal(logic.exportPath('a b'), '/v2/exports/a%20b');
  assert.equal(logic.requestPath('S-1', { format: 'text', lang: 'pl' }), '/v2/suppliers/S-1/evidence-requests.txt?lang=pl');
  assert.equal(logic.requestPath('S-1', { format: 'csv' }), '/v2/suppliers/S-1/evidence-requests.csv?lang=en');
  assert.equal(logic.requestPath('S-1', { lang: 'fr' }), '/v2/suppliers/S-1/evidence-requests?lang=en');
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
  // The choices are lists: the kind of file, the answers of a decision, the language of a request.
  assert.ok([...code.matchAll(/<select\b/gu)].length >= 5);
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

test('text after a table region, and after a legend, is spaced apart by a shared rule', async () => {
  const { readFileSync } = await import('node:fs');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.table-wrap\+\.field-help[^{]*\{margin-top:\.75rem\}/u);
  assert.match(css, /legend\+\.field-help[^{]*\{margin-top:\.6rem\}/u);
  assert.match(css, /\.actions\{align-items:flex-start\}/u);
});

// ---- the role that may save a master data update, said before the form is filled ---------------------------------------
test('the master data kind says which role may save the decision of Article 15(4) before anything is filled in', async () => {
  const { MasterRoleNote } = await import('../src/Exchange.jsx');
  const render2 = (locale, permissions) => renderToStaticMarkup(createElement(MasterRoleNote, {
    t: (key) => translate(locale, key), locale, can: (permission) => permissions.includes(permission),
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

// ---- master data: files of the entities, the correction form, the preview ----------------------------------------------------
test('the entity files travel as the files of one document, with the decisions only when there are some', () => {
  const body = JSON.parse(logic.masterFilesBody({ suppliers: 'a', packaging: 'b', other: 'c' }, { P1: { conformityMayBeAffected: true, reassessmentRequired: true } }));
  assert.deepEqual(Object.keys(body.files), ['suppliers', 'packaging'], 'only the five known entities are sent');
  assert.ok(body.decisions.P1);
  // Controls: no decisions, no key; an empty set is no key either.
  assert.equal('decisions' in JSON.parse(logic.masterFilesBody({ suppliers: 'a' })), false);
  assert.equal('decisions' in JSON.parse(logic.masterFilesBody({ suppliers: 'a' }, {})), false);
  assert.equal(logic.masterFileTemplatePath('bom-lines'), '/v2/imports/kinds/master-data/files/bom-lines/template');
  assert.equal(logic.MASTER_FILE_KINDS.length, 5);
});

test('the preview of a trial is read into totals, differences, decisions and the re-assessment it implies; other kinds have none', () => {
  const preview = logic.previewOf({ preview: {
    counts: { created: { suppliers: 1, packaging: 2 }, updated: { packaging: 3 }, unchanged: { suppliers: 4 }, bomVersionsCreated: 1 },
    differences: [{ entity: 'packaging', id: 'P1', action: 'update', fields: [{ field: 'massGrams', before: 10, after: 12 }] }], differencesTruncated: true, differencesTotal: 90,
    packagingNeedingDecision: [{ packagingId: 'P1', reasons: ['mass'] }], unusedDecisions: [], reassessment: { packagingAffected: 3, reassessmentRequired: 2, decisionsMissing: 1 }, warnings: [],
  } });
  assert.equal(preview.created, 3);
  assert.equal(preview.updated, 3);
  assert.equal(preview.differencesTotal, 90);
  assert.equal(preview.reassessment.decisionsMissing, 1);
  assert.equal(logic.runOutcome({ status: 'validated', rowCounts: { checked: 1, accepted: 1, rejected: 0 }, errors: [], preview: { counts: null, differences: [] } }).preview.differences.length, 0);
  assert.equal(logic.previewOf({}), null);
  assert.equal(logic.runOutcome({ status: 'validated', errors: [] }).preview, null);
  assert.equal(logic.differenceValue([{ packagingId: 'P1', quantity: 2 }, { packagingId: 'P2', quantity: 1 }]), 'P1: 2, P2: 1');
});

test('the master data kind offers the correction form and the entity files; every other kind offers neither', async () => {
  const { CorrectionForm } = await import('../src/Exchange.jsx');
  const html = renderToStaticMarkup(createElement(CorrectionForm, { t: (key) => translate('en', key), locale: 'en', api: async () => ({ items: [] }), rows: [{ id: 'P1', massValue: '10', massUnit: 'g', volumeValue: '', volumeUnit: 'cm3', contentVolumeCm3: '' }], onChange() {}, onSessionEnded() {} }));
  assert.match(html, /data-testid="ex-correction"/u);
  assert.match(html, /data-testid="ex-corr-remove-P1"/u);
  assert.match(exchangeSource, /isMaster && <>\s*<p className="field-help">\{t\(entityMode/u, 'the entity files and the form are drawn for the master data kind only');
  // Control: the source never draws the form outside that guard.
  assert.equal((exchangeSource.match(/<CorrectionForm /gu) ?? []).length, 1);
  assert.equal((exchangeSource.match(/<EntityFiles /gu) ?? []).length, 1);
});

test('one master data CSV is sent as text/csv, and with decisions of Article 15(4) as a JSON envelope that carries the CSV text', () => {
  const decisions = { '*': { conformityMayBeAffected: false } };
  const csv = { name: 'catalogue.csv', type: 'text/csv' };
  const json = { name: 'document.json', type: 'application/json' };
  assert.equal(logic.isCsvFile(csv), true);
  assert.equal(logic.isCsvFile({ name: 'x.CSV', type: '' }), true);
  assert.equal(logic.isCsvFile(json), false);
  assert.equal(logic.importContentType('master-data', 'application/json', csv, null), 'text/csv');
  assert.equal(logic.importContentType('master-data', 'application/json', csv, decisions), 'application/json');
  assert.equal(logic.importContentType('master-data', 'application/json', json, decisions), 'application/json');
  assert.equal(logic.importContentType('market-quantities', 'text/csv', csv, decisions), 'text/csv');
  assert.deepEqual(JSON.parse(logic.importBody('master-data', 'id,name\nP1,One\n', decisions, { csv: true })), { catalogueCsv: 'id,name\nP1,One\n', decisions });
  assert.equal(logic.importBody('master-data', 'id,name\nP1,One\n', null, { csv: true }), 'id,name\nP1,One\n');
});

test('the correction file quotes a field with a semicolon or a tab, so a spreadsheet in a Polish or German locale does not split it', async () => {
  const { cell } = await import('../src/exchange-logic.js');
  for (const text of ['x;=SUM(1)', 'a;b', 'a\tb', 'a,b', 'a"b', 'a\nb']) assert.ok(cell(text).startsWith('"') && cell(text).endsWith('"'), JSON.stringify(text));
  assert.equal(cell('x;=SUM(1)'), '"x;=SUM(1)"');
  assert.equal(cell('plain'), 'plain');
});
