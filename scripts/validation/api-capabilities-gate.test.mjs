// SPDX-License-Identifier: Apache-2.0
// Negative controls of the capabilities gate: each loss of a format, a parameter, a media type or a header is a finding.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { inventory } from './api-inventory.mjs';
import { CAPABILITIES_PATH, TABLE_PATH, capabilityFindings } from './api-capabilities-gate.mjs';

const load = async () => ({
  capabilities: JSON.parse(await readFile(CAPABILITIES_PATH, 'utf8')).routes,
  table: JSON.parse(await readFile(TABLE_PATH, 'utf8')).routes,
  entries: inventory().entries,
});

const TECH = 'GET /v1/packaging/:id/technical-documentation';

test('positive control: the committed contract and capabilities agree', async () => {
  const { capabilities, table, entries } = await load();
  assert.deepEqual(capabilityFindings({ capabilities, table, entries }), []);
});

test('a route called same that loses a format variant is a finding', async () => {
  const { capabilities, table, entries } = await load();
  const without = entries.filter((entry) => entry.path !== '/v2/packaging/:id/technical-documentation.pdf');
  assert.ok(without.length < entries.length, 'the variant exists in the committed contract');
  const findings = capabilityFindings({ capabilities, table, entries: without });
  assert.ok(findings.some((line) => line.includes(TECH) && line.includes('application/pdf')), findings.join('\n'));
});

test('a route called same that loses a query parameter is a finding', async () => {
  const { capabilities, table, entries } = await load();
  const changed = entries.map((entry) => (entry.path === '/v2/packaging/:id/technical-documentation' && entry.method === 'get'
    ? { ...entry, request: { ...entry.request, query: { ...entry.request.query, properties: { locale: entry.request.query.properties.locale } } } }
    : entry));
  const findings = capabilityFindings({ capabilities, table, entries: changed });
  assert.ok(findings.some((line) => line.includes('"version"')), findings.join('\n'));
});

test('a route called same that loses a request media type or a header is a finding', async () => {
  const { capabilities, table, entries } = await load();
  const stripped = entries.map((entry) => {
    if (entry.path === '/v2/evidence' && entry.method === 'post') return { ...entry, requestContentTypes: undefined };
    if (entry.path === '/v2/bootstrap') return { ...entry, requestHeaders: undefined };
    return entry;
  });
  const findings = capabilityFindings({ capabilities, table, entries: stripped });
  assert.ok(findings.some((line) => line.includes('multipart/form-data')), findings.join('\n'));
  assert.ok(findings.some((line) => line.includes('x-openppwr-bootstrap-token')), findings.join('\n'));
});

test('a capability of a route the table calls something other than same is not checked, and an unknown route is a finding', async () => {
  const { capabilities, table, entries } = await load();
  const unknown = capabilityFindings({ capabilities: [...capabilities, { route: 'GET /v1/no-such-route' }], table, entries });
  assert.ok(unknown.some((line) => line.includes('not in the replacements table')));
});

test('a replaced route is held to what it offered: the file kind, the preview in the answer and the renamed parameter', async () => {
  const { capabilities, table, entries } = await load();
  const route = 'POST /v1/imports';
  // No preview in the /v2 answer.
  const noPreview = entries.map((entry) => (entry.method === 'post' && entry.path === '/v2/imports'
    ? { ...entry, response: { ...entry.response, schema: { ...entry.response.schema, properties: Object.fromEntries(Object.entries(entry.response.schema.properties).filter(([name]) => name !== 'preview')) } } }
    : entry));
  assert.ok(capabilityFindings({ capabilities, table, entries: noPreview }).some((line) => line.includes(route) && line.includes('"preview"')));
  // The renamed parameter is gone.
  const noMode = entries.map((entry) => (entry.method === 'post' && entry.path === '/v2/imports'
    ? { ...entry, request: { ...entry.request, query: { ...entry.request.query, properties: {} } } }
    : entry));
  assert.ok(capabilityFindings({ capabilities, table, entries: noMode }).some((line) => line.includes(route) && line.includes('"mode"')));
  // A kind the unified import does not take as CSV.
  const wanting = capabilities.map((item) => (item.route === route ? { ...item, importKinds: [{ kind: 'master-data', contentTypes: ['application/xml'] }] } : item));
  assert.ok(capabilityFindings({ capabilities: wanting, table, entries }).some((line) => line.includes('application/xml')));
});
