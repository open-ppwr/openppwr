// SPDX-License-Identifier: Apache-2.0
//
// Test helpers that hold an answer of the API to the `ROUTE_CONTRACT` entry of its route.
//
//   import { assertMatchesContract } from '@openppwr/testing/contract';
//   const entry = ROUTE_CONTRACT.find((candidate) => candidate.method === 'get' && candidate.path === '/v2/example');
//   await assertMatchesContract(entry, await fetch(url, { headers }));
//
// A field outside the schema and a missing required field are both failures: the schemas of the contract are closed
// (`additionalProperties: false`), so the check is two-sided by construction. An answer with a status the entry does not
// declare, or an error answer whose body is not the error body of the contract, fails as well.

import assert from 'node:assert/strict';
import { ERROR_RESPONSE_SCHEMA } from '../../../apps/api/src/api-version.mjs';
import { schemaProblems, validateAgainstSchema } from '../../../apps/api/src/contract-schema.mjs';

const lowerHeaders = (headers) => {
  if (headers === undefined || headers === null) return {};
  if (typeof headers.get === 'function') return { 'content-type': headers.get('content-type') ?? undefined };
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
};

// `response` is a `fetch` Response or a plain `{ status, body, headers }`. A body that is a string is parsed as JSON when
// the entry's answer is JSON. Resolves to the parsed body, so a test can go on to assert values.
export async function assertMatchesContract(route, response) {
  assert.ok(route && typeof route === 'object' && route.response, 'assertMatchesContract needs a ROUTE_CONTRACT entry');
  const label = `${String(route.method).toUpperCase()} ${route.path}`;
  const status = response.status;
  const headers = lowerHeaders(response.headers);
  let body = response.body;
  if (typeof response.json === 'function') {
    const text = await response.text();
    try { body = text.length === 0 ? undefined : JSON.parse(text); } catch { body = text; }
  } else if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { /* left as text; the schema check below reports it */ }
  }
  const declared = [route.response, ...(route.otherResponses ?? [])].find((item) => item.status === status);
  if (declared !== undefined) {
    const contentType = declared.contentType ?? 'application/json';
    if (declared.status === 204) {
      assert.ok(body === undefined || body === '', `${label} answered 204 with a body`);
      return body;
    }
    if (contentType !== 'application/json') {
      if (headers['content-type'] !== undefined) assert.ok(String(headers['content-type']).startsWith(contentType), `${label} answered ${headers['content-type']}, the contract says ${contentType}`);
      return body;
    }
    const errors = validateAgainstSchema(declared.schema, body);
    assert.deepEqual(errors, [], `${label} answered a body that is not the contract:\n  ${errors.join('\n  ')}`);
    return body;
  }
  assert.ok(route.errors.includes(status), `${label} answered ${status}, which the contract does not list (${route.response.status}; errors ${route.errors.join(', ')})`);
  const errors = validateAgainstSchema(ERROR_RESPONSE_SCHEMA, body);
  assert.deepEqual(errors, [], `${label} answered ${status} with a body that is not the error body of the contract:\n  ${errors.join('\n  ')}`);
  return body;
}

// A request the test is about to send: its body and its query are checked against the entry, so a test cannot drift from
// the contract it claims to exercise.
export function assertMatchesRequestContract(route, { query, body } = {}) {
  const label = `${String(route.method).toUpperCase()} ${route.path}`;
  if (route.request.query !== undefined && query !== undefined) {
    const errors = validateAgainstSchema(route.request.query, query);
    assert.deepEqual(errors, [], `${label} request query is not the contract:\n  ${errors.join('\n  ')}`);
  }
  if (route.request.body !== undefined) {
    const errors = validateAgainstSchema(route.request.body, body);
    assert.deepEqual(errors, [], `${label} request body is not the contract:\n  ${errors.join('\n  ')}`);
  } else {
    assert.equal(body, undefined, `${label} has no request body in the contract`);
  }
}

// A schema in a contract can be written wrongly in a way only its own tests would show; this lets a module test state it.
export function assertSchemaIsInSubset(schema) {
  assert.deepEqual(schemaProblems(schema), []);
}

export { validateAgainstSchema };
