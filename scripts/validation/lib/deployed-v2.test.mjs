// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { freezeReview, outcomesOf, runAssessment, waitForJob } from './deployed-v2.mjs';

const fake = (script) => async (path, options = {}) => script(path, options);

test('a run is posted, polled until it is no longer queued, and its results are read over every page', async () => {
  let polls = 0;
  const send = fake((path, options) => {
    if (path === '/v2/assessment-runs' && options.method === 'POST') return { status: 202, body: { id: 'r1', status: 'queued' } };
    if (path === '/v2/assessment-runs/r1') { polls += 1; return { status: 200, body: { id: 'r1', status: polls < 3 ? 'running' : 'succeeded' } }; }
    if (path === '/v2/assessment-runs/r1/results?limit=500') return { status: 200, body: { items: [{ outcome: 'PASS' }, { outcome: 'FAIL' }], nextCursor: 'c2' } };
    if (path === '/v2/assessment-runs/r1/results?limit=500&cursor=c2') return { status: 200, body: { items: [{ outcome: 'PASS' }], nextCursor: null } };
    throw new Error(`unexpected ${path}`);
  });
  const run = await runAssessment(send, { intervalMs: 1 });
  assert.equal(run.status, 201);
  assert.equal(polls, 3);
  assert.deepEqual(run.body.outcomes, { PASS: 2, FAIL: 1, UNKNOWN: 0, NOT_APPLICABLE: 0 });
});

test('control: a refused freeze is a 409 with the code of the refusal; a job that never ends is an error that names the assessor', async () => {
  const refused = fake((path) => (path === '/v2/review-freeze-runs' ? { status: 202, body: { id: 'f1' } } : { status: 200, body: { status: 'refused', refusal: { code: 'READY_FOR_REVIEW_BLOCKED', message: 'm', readinessJson: '{}' } } }));
  const answer = await freezeReview(refused, { intervalMs: 1 });
  assert.equal(answer.status, 409);
  assert.equal(answer.body.error.code, 'READY_FOR_REVIEW_BLOCKED');
  await assert.rejects(waitForJob(fake(() => ({ status: 200, body: { status: 'queued' } })), '/v2/assessment-runs/x', { intervalMs: 1, timeoutMs: 20 }), /assessor service running/u);
  assert.deepEqual(outcomesOf([]), { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 });
});

test('a run under verification is not finished: the job is polled until the verifier ends it', async () => {
  const states = ['running', 'verifying', 'verifying', 'succeeded'];
  let reads = 0;
  const done = await waitForJob(async () => ({ status: 200, body: { status: states[Math.min(reads++, states.length - 1)] } }), '/v2/assessment-runs/x', { intervalMs: 1, timeoutMs: 1000 });
  assert.equal(done.body.status, 'succeeded');
  assert.equal(reads, 4);
});
