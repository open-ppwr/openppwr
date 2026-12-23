// Review R2c-01: work that waits for the review lock waits with a database connection in hand, so the number of such requests is
// bounded per tenant before a connection is taken.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { REVIEW_WORK_PER_TENANT, withReviewSlot } from '../src/assessment-service.mjs';
import { errorResponder } from '../src/app.mjs';

const gate = () => { let open; const wait = new Promise((resolve) => { open = resolve; }); return { wait, open }; };

test('the next unit of work of a tenant is refused at once, another tenant and gap decisions are not', async () => {
  const hold = gate();
  const running = Array.from({ length: REVIEW_WORK_PER_TENANT }, () => withReviewSlot({ tenantId: 'A' }, 'review', () => hold.wait));
  let touched = false;
  await assert.rejects(withReviewSlot({ tenantId: 'A' }, 'review', async () => { touched = true; }), (error) => error.code === 'REVIEW_WORK_BUSY' && error.status === 429 && error.retryAfterSeconds === 10);
  assert.equal(touched, false, 'refused before any work, so before a connection is taken');
  assert.equal(await withReviewSlot({ tenantId: 'B' }, 'review', async () => 'other tenant'), 'other tenant');
  assert.equal(await withReviewSlot({ tenantId: 'A' }, 'gap', async () => 'gap'), 'gap');
  hold.open('done');
  assert.deepEqual(await Promise.all(running), Array(REVIEW_WORK_PER_TENANT).fill('done'));
  assert.equal(await withReviewSlot({ tenantId: 'A' }, 'review', async () => 'free again'), 'free again');
});

test('a unit of work that fails gives its place back', async () => {
  for (let n = 0; n < REVIEW_WORK_PER_TENANT + 2; n += 1) await assert.rejects(withReviewSlot({ tenantId: 'C' }, 'review', async () => { throw new Error('failed'); }), /failed/u);
  assert.equal(await withReviewSlot({ tenantId: 'C' }, 'review', async () => 'ok'), 'ok');
});

test('a refusal with retryAfterSeconds carries the Retry-After header', async () => {
  const app = express();
  app.get('/busy', (_request, _response, next) => next(Object.assign(new Error('busy'), { code: 'REVIEW_WORK_BUSY', status: 429, retryAfterSeconds: 10 })));
  app.use(errorResponder);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/busy`);
  server.close();
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('retry-after'), '10');
});
