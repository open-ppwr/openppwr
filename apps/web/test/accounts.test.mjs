// The accounts screen: three languages, the lock for a role without the permission, the one-time credential panel, the rules of the form.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);

const { Accounts } = await import('../src/Accounts.jsx');
const logic = await import('../src/accounts-logic.js');
const { accountsCopy, accountsCopyKeys, fill } = await import('../src/accounts-copy.js');
const { translate, SUPPORTED_LOCALES } = await import('../src/i18n.js');

const tFor = (locale) => (key) => accountsCopy[locale][key] ?? translate(locale, key);
const admin = { role: 'tenant_admin', actorId: 'a', permissions: ['read', 'credential:rotate'] };
const html = (locale, identity = admin) => renderToStaticMarkup(createElement(Accounts, { t: tFor(locale), identity, api: async () => ({ items: [], nextCursor: null }) }));

test('three languages: every key has three non-empty, different texts', () => {
  for (const key of accountsCopyKeys) {
    const texts = SUPPORTED_LOCALES.map((locale) => accountsCopy[locale][key]);
    assert.ok(texts.every((text) => text && text.length > 0), key);
    if (!['accTitle', 'accNavLabel', 'accNewName', 'accColName', 'accNewRole', 'accColRole'].includes(key)) assert.equal(new Set(texts).size, 3, key);
  }
  assert.match(html('en'), /New account/u);
  assert.match(html('pl'), /Nowe konto/u);
  assert.match(html('de'), /Neues Konto/u);
});

test('a role without the permission sees the explanation and no control; the administrator sees the form', () => {
  const staff = html('en', { role: 'compliance_manager', permissions: ['read'] });
  assert.match(staff, /data-testid="accounts-no-rights"/u);
  assert.doesNotMatch(staff, /accounts-create|accounts-name/u);
  const markup = html('en');
  assert.match(markup, /data-testid="accounts-create"/u);
  for (const role of logic.ACCOUNT_ROLES) assert.match(markup, new RegExp(`<option value="${role}"`, 'u'));
  assert.doesNotMatch(markup, /<option value="supplier_user"|<option value="worker"/u);
  // Signed out: the controls exist and say why they are locked.
  assert.match(html('en', null), /disabled/u);
});

test('rules of the form: role, name, days; the request carries exactly three fields', () => {
  assert.deepEqual(logic.createAccountRequest({ role: 'read_only_auditor', displayName: ' Ada ', validDays: '' }), { ok: true, body: { role: 'read_only_auditor', displayName: 'Ada', validDays: 90 } });
  const bad = [
    [{ role: 'supplier_user', displayName: 'x' }, 'accInvalidRole'], [{ role: 'x', displayName: 'x' }, 'accInvalidRole'],
    [{ role: 'tenant_admin', displayName: ' ' }, 'accInvalidName'], [{ role: 'tenant_admin', displayName: 'a\nb' }, 'accInvalidName'], [{ role: 'tenant_admin', displayName: 'x'.repeat(121) }, 'accInvalidName'],
    [{ role: 'tenant_admin', displayName: 'x', validDays: '0' }, 'accInvalidDays'], [{ role: 'tenant_admin', displayName: 'x', validDays: '366' }, 'accInvalidDays'], [{ role: 'tenant_admin', displayName: 'x', validDays: '1.5' }, 'accInvalidDays'],
  ];
  for (const [input, problem] of bad) assert.deepEqual(logic.createAccountRequest(input), { ok: false, problem }, JSON.stringify(input));
  assert.equal(logic.renewAccountRequest('0').ok, false);
});

test('refusals map to words; status, paging and the own-account mark', () => {
  assert.equal(logic.accountFailureKey({ code: 'STAFF_ACCESS_LAST_ADMIN' }), 'accLastAdmin');
  assert.equal(logic.accountFailureKey({ code: 'STAFF_ACCESS_LIMIT_REACHED' }), 'accLimit');
  assert.equal(logic.accountFailureKey({ code: 'RESOURCE_NOT_FOUND' }), 'accNotFound');
  assert.equal(logic.accountFailureKey({ status: 429 }), 'accRate');
  assert.equal(logic.accountFailureKey(new Error('x')), 'accFailed');
  const now = Date.parse('2026-12-23T00:00:00Z');
  assert.equal(logic.accountStatus({ active: false, credentialExpiresAt: '2027-01-01T00:00:00Z' }, now), 'blocked');
  assert.equal(logic.accountStatus({ active: true, credentialExpiresAt: '2026-12-01T00:00:00Z' }, now), 'expired');
  assert.equal(logic.accountStatus({ active: true, credentialExpiresAt: '2027-01-01T00:00:00Z' }, now), 'active');
  assert.deepEqual(logic.appendAccounts([{ id: '1' }], [{ id: '1' }, { id: '2' }]), [{ id: '1' }, { id: '2' }]);
  assert.equal(logic.accountsListPath('abc'), '/v2/accounts?limit=100&cursor=abc');
  assert.equal(logic.isOwnAccount({ actorId: 'a' }, { id: 'a' }), true);
  assert.equal(logic.isOwnAccount({ actorId: 'a' }, { id: 'b' }), false);
  assert.equal(logic.canManageAccounts({ permissions: ['read'] }), false);
  assert.equal(logic.canManageAccounts(admin), true);
});

test('the credential of a result goes into the one-time panel only; a name cannot inject a placeholder', () => {
  const created = logic.issuedFromCreate({ displayName: 'Ada', role: 'tenant_admin', credential: 'opp_stf_abc', expiresAt: '2027-01-01T00:00:00Z' });
  assert.equal(created.credential, 'opp_stf_abc');
  assert.equal(logic.issuedFromRenew({ credential: 'c', expiresAt: 'e', wasBlocked: true }, { displayName: 'A', role: 'tenant_admin' }).kind, 'renewedBlocked');
  assert.equal(fill('Block {name}? {count}', { name: '{count}', count: 3 }), 'Block {count}? 3');
  // The list answer is rendered without any credential column.
  assert.doesNotMatch(html('en'), /opp_stf_/u);
});
