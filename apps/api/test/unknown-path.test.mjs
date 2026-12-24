// A path nothing answers is refused as JSON in the shape of every other refusal, with or without a credential, never as the HTML of the framework.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startApp } from './v2-mirror-harness.mjs';

test('an unknown /v2 path answers 404 JSON with RESOURCE_NOT_FOUND, for every method and with or without a credential', async () => {
  const running = await startApp();
  try {
    for (const path of ['/v2/does-not-exist', '/v2/assessments/run', '/v2/packaging/x/nothing/at/all', '/nowhere']) {
      for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
        for (const role of [null, 'tenant_admin']) {
          const answer = await running.request(method, path, { role, ...(method === 'POST' || method === 'PUT' ? { body: {} } : {}) });
          // Without a credential the authentication answers first (401, also JSON); with one the path is simply not there.
          assert.ok([401, 404].includes(answer.status), `${method} ${path} ${role}: ${answer.status}`);
          assert.match(answer.headers.get('content-type'), /^application\/json/u, `${method} ${path} ${role} answers JSON`);
          assert.equal(typeof answer.body?.error?.code, 'string', `${method} ${path} ${role}`);
          if (role) {
            assert.equal(answer.status, 404);
            assert.equal(answer.body.error.code, 'RESOURCE_NOT_FOUND');
            assert.deepEqual(Object.keys(answer.body), ['error']);
          }
        }
      }
    }
    // Negative control: a path that exists is not answered as not found.
    const exists = await running.request('GET', '/v2/gaps', { role: 'tenant_admin' });
    assert.notEqual(exists.body?.error?.code, 'RESOURCE_NOT_FOUND', 'a path that exists is served by its handler, not by the catch-all');
  } finally { await running.close(); }
});
