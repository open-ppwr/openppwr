// SPDX-License-Identifier: Apache-2.0
//
// The /v2 jobs as the deployed end-to-end scripts see them: over HTTP only, with no assessor of their own.
//
// In 2.0.0 an assessment, a reassessment of a gap and a freeze of the review are jobs. The route answers 202 with the job, the assessor service of the
// deployment executes it, and the result is read from the job and its results. These functions post the job, poll it (every `intervalMs`, for at
// most `timeoutMs`), read every page of the results and give the answer the v1 scripts used to get in one call. Nothing is written beside the API.
//
// `send(path, { method, token, body, headers })` is supplied by the caller and resolves to `{ status, body }`; it keeps the caller's transport
// (edge headers, session tokens). `token` is whatever the caller's `send` understands (a role name or a bearer string).

const sleep = (milliseconds) => new Promise((resolveWait) => setTimeout(resolveWait, milliseconds));

export const outcomesOf = (results) => results.reduce((counts, item) => ({ ...counts, [item.outcome]: (counts[item.outcome] ?? 0) + 1 }), { PASS: 0, FAIL: 0, UNKNOWN: 0, NOT_APPLICABLE: 0 });

export async function waitForJob(send, path, { token, intervalMs = 1000, timeoutMs = 300_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await send(path, { token });
    if (last.status !== 200) throw new Error(`reading the job ${path} answered ${last.status}: ${JSON.stringify(last.body).slice(0, 300)}`);
    if (!['queued', 'running', 'verifying'].includes(last.body.status)) return last; // 'verifying': the verifier still has the run (2.0.0)
    await sleep(intervalMs);
  }
  throw new Error(`the job ${path} was still ${last?.body?.status ?? 'unread'} after ${timeoutMs} ms: is the assessor service running?`);
}

export async function readAllResults(send, runId, { token } = {}) {
  const results = [];
  let cursor = null;
  do {
    const page = await send(`/v2/assessment-runs/${runId}/results?limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, { token });
    if (page.status !== 200) throw new Error(`reading the results of ${runId} answered ${page.status}`);
    results.push(...page.body.items);
    cursor = page.body.nextCursor ?? null;
  } while (cursor);
  return results;
}

// A run accepted by the route (`accepted` is its 202 answer) is followed to its end: `status` 201 when it succeeded, 409 otherwise.
export async function finishRun(send, accepted, { token, ...options } = {}) {
  const done = await waitForJob(send, `/v2/assessment-runs/${accepted.body.id}`, { token, ...options });
  const results = await readAllResults(send, accepted.body.id, { token });
  const status = done.body.status === 'succeeded' ? 201 : 409;
  return { status, accepted, run: done.body, body: { results, outcomes: outcomesOf(results), run: done.body } };
}

export async function runAssessment(send, { token, body = { kind: 'full' }, ...options } = {}) {
  const accepted = await send('/v2/assessment-runs', { method: 'POST', token, body });
  return accepted.status === 202 ? finishRun(send, accepted, { token, ...options }) : accepted;
}

export async function reassessGap(send, gapId, { token, ...options } = {}) {
  const accepted = await send(`/v2/gaps/${gapId}/reassess`, { method: 'POST', token });
  return accepted.status === 202 ? finishRun(send, accepted, { token, ...options }) : accepted;
}

// The freeze: 201 with the snapshot (`body.id`, `body.snapshotSha256`; a snapshot carries no status of its own: it exists only once the review is ready),
// 409 with the code and the readiness report of the refusal, or the route's own answer when it did not accept the job.
export async function freezeReview(send, { token, locale, ...options } = {}) {
  const accepted = await send('/v2/review-freeze-runs', { method: 'POST', token, body: locale ? { locale } : {} });
  if (accepted.status !== 202) return accepted;
  const done = await waitForJob(send, `/v2/review-freeze-runs/${accepted.body.id}`, { token, ...options });
  if (done.body.status === 'refused') return { status: 409, accepted, run: done.body, body: { error: { code: done.body.refusal?.code, message: done.body.refusal?.message }, readinessJson: done.body.refusal?.readinessJson } };
  if (done.body.status !== 'succeeded') return { status: 500, accepted, run: done.body, body: { error: { code: done.body.lastErrorCode ?? done.body.status } } };
  const snapshot = await send(`/v2/review-snapshots/${done.body.snapshotId}`, { token });
  return { status: 201, accepted, run: done.body, body: { ...snapshot.body, id: done.body.snapshotId } };
}
