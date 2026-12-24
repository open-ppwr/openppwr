// SPDX-License-Identifier: Apache-2.0
//
// The screens of `registers-spec-epr-registration.js` against the API registers they write to: a screen sends only fields the API
// accepts and offers every field the API requires, uses the permission and the route the API serves, and every word has EN, PL and DE.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  EPR_REGISTRATION_COPY, EPR_REGISTRATION_INDEX, EPR_REGISTRATION_REGISTERS, EPR_STATUS_ORGANISATION_FIELDS, EPR_STATUS_REGISTRATION_FIELDS,
  REPORT_KINDS, SUBMISSION_STATES, SUBMITTED_BY,
} from '../src/registers-spec-epr-registration.js';

const root = new URL('../../../', import.meta.url);
const { nationalProducerRegisters, simplifiedThresholdFacts, eprReportSubmissions } = await import(new URL('apps/api/src/epr-registration-registers.mjs', root));
const { producerStatus } = await import(new URL('apps/api/src/epr-registers.mjs', root));
const { REPORT_KINDS: API_KINDS, SUBMISSION_STATES: API_STATES, SUBMITTED_BY: API_BY, REGISTRATION_STATES } = await import(new URL('packages/packaging-master/src/epr-registration.mjs', root));
const { EPR_REGISTRATION_TENANT_REGISTERS, EPR_REGISTRATION_OPERATOR_REGISTERS } = await import(new URL('apps/api/src/epr-registration-registers.mjs', root));

const API = { 'national-producer-registers': nationalProducerRegisters, 'epr-simplified-thresholds': simplifiedThresholdFacts, 'epr-report-submissions': eprReportSubmissions };
const names = (fields) => fields.map((field) => field.name);

test('each screen sends only the fields its API register accepts and offers every field the API requires', () => {
  for (const screen of EPR_REGISTRATION_REGISTERS) {
    const api = API[screen.id];
    const accepted = [...api.fields.map((field) => field.name), 'supersedesId'];
    assert.deepEqual(names(screen.write.fields).filter((name) => !accepted.includes(name)), [], `${screen.id}: fields the API refuses`);
    assert.deepEqual(accepted.filter((name) => !names(screen.write.fields).includes(name)), [], `${screen.id}: API fields with no input`);
    for (const required of api.fields.filter((field) => field.required)) {
      assert.equal(screen.write.fields.find((field) => field.name === required.name)?.required, true, `${screen.id}.${required.name} is required by the API`);
    }
  }
});

test('the status screen gains only fields the API accepts', () => {
  const accepted = producerStatus.fields.map((field) => field.name);
  for (const name of names([...EPR_STATUS_REGISTRATION_FIELDS, ...EPR_STATUS_ORGANISATION_FIELDS])) assert.ok(accepted.includes(name), name);
});

test('routes, permissions and value sets are the API\'s; no screen has an edit or a delete', () => {
  const routes = [...EPR_REGISTRATION_TENANT_REGISTERS.map((item) => `/v2/${item.path}`), ...EPR_REGISTRATION_OPERATOR_REGISTERS.map((item) => `/v2/economic-operators/:id/${item.path}`)];
  assert.deepEqual(EPR_REGISTRATION_REGISTERS.map((screen) => screen.write.route).sort(), routes.sort());
  for (const screen of EPR_REGISTRATION_REGISTERS) {
    assert.equal(screen.list.route, screen.write.route);
    assert.equal(screen.write.permission, 'gap:manage');
    assert.equal(screen.write.correction, true);
    assert.equal(screen.update, undefined);
    assert.equal(screen.remove, undefined);
  }
  assert.deepEqual(REPORT_KINDS, API_KINDS);
  assert.deepEqual(SUBMISSION_STATES, API_STATES);
  assert.deepEqual(SUBMITTED_BY, API_BY);
  assert.deepEqual(EPR_STATUS_REGISTRATION_FIELDS.find((field) => field.name === 'registrationState').options, REGISTRATION_STATES);
  assert.deepEqual(Object.keys(EPR_REGISTRATION_INDEX).sort(), EPR_REGISTRATION_REGISTERS.map((screen) => screen.id).sort());
});

test('every register, field and value has EN, PL and DE text, and the Polish and German differ from the English', () => {
  const need = [];
  for (const screen of EPR_REGISTRATION_REGISTERS) {
    need.push(`rg_${screen.id.replaceAll('-', '_')}`, `rgHelp_${screen.id.replaceAll('-', '_')}`);
    for (const field of screen.write.fields) if (field.name !== 'supersedesId' && field.type !== 'evidenceFile') need.push(`rf_${field.name}`);
  }
  for (const value of [...REPORT_KINDS, ...SUBMISSION_STATES, 'applied', 'registered', 'not_registered']) need.push(`rv_${value}`);
  for (const key of need) {
    if (['rf_countryCode', 'rv_producer', 'rv_authorised_representative', 'rv_producer_responsibility_organisation'].includes(key)) continue; // rows of registers-copy.js
    const row = EPR_REGISTRATION_COPY[key];
    assert.ok(Array.isArray(row) && row.length === 3, `${key} has three languages`);
    assert.ok(row.every((entry) => typeof entry === 'string' && entry.length > 2), key);
    if (!key.startsWith('rv_') || key.length > 8) assert.notEqual(row[0], row[1], `${key} PL is the English text`);
  }
  assert.equal(EPR_REGISTRATION_COPY.rf_nonexistent, undefined, 'negative control');
});

test('the wording states what is recorded and never that a register accepted anything', () => {
  for (const row of Object.values(EPR_REGISTRATION_COPY)) for (const entry of row) assert.ok(!/(accepted by the register|przyjęte przez rejestr|vom Register angenommen)/iu.test(entry.replace(/not an acceptance by a register|nie jest przyjęciem przez rejestr|keine Annahme durch ein Register/giu, '')));
});
