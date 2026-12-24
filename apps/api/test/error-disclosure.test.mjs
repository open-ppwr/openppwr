import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { errorResponder, unexpectedErrorFacts } from '../src/app.mjs';

// Regression tests for a finding from the Stage 3 live negative-test run.
//
// `GET /v1/dossiers/{id}/download` and `POST /v1/review-snapshots/{id}/dossier` accepted any string
// as an identifier and passed it to a query that casts to uuid. PostgreSQL raised 22P02, which became
// a 500 — and the error handler echoed `22P02` back to the caller as `error.code`.
//
// Two defects in one response. The SQLSTATE told an attacker the backend is PostgreSQL and that their
// input reached a query. And the 500 itself was an oracle: everywhere else a caller gets 404 whether
// a resource is missing or merely not theirs, deliberately, so that error codes cannot be used to map
// what exists. A 500 meaning "malformed" broke that symmetry.

// Why this suite mounts `errorResponder` directly instead of building an application.
//
// It used to construct a bare express app, build a second application over a pool that throws, and then
// push the last frame of that application's router stack onto the bare one. Two things were wrong with
// that. It asserted on `app._router`, an Express 4 internal that Express 5 does not have — the four tests
// below died with `TypeError: Cannot read properties of undefined (reading 'stack')` the moment a
// dependency update proposed express 5, which is a test failing on the framework rather than on the
// product. And "the last frame" is a position, not an identity: any middleware added after the handler
// would have made the graft silently lift the wrong function and the tests would still have passed.
//
// Mounting the exported handler is the same object the application mounts, named rather than located.
function requestTo(app, method, path, headers = {}) {
  return new Promise((resolve) => {
    const server = app.listen(0, async () => {
      const { port } = server.address();
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers });
      const text = await response.text();
      server.close();
      let body;
      try { body = JSON.parse(text); } catch { body = { text }; }
      resolve({ status: response.status, body });
    });
  });
}

test('a database error code is never echoed to the caller', async () => {
  const app = express();
  app.get('/boom', (_request, _response, next) => {
    next(Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' }));
  });
  app.use(errorResponder);

  const result = await requestTo(app, 'GET', '/boom');
  assert.equal(result.status, 500);
  assert.equal(result.body.error.code, 'INTERNAL_ERROR', 'a driver SQLSTATE reached the caller');
  assert.doesNotMatch(JSON.stringify(result.body), /22P02|invalid input syntax|uuid/iu, 'the response describes the database');
});

test('a deliberate error code still reaches the caller', async () => {
  // The hardening must not flatten the codes this codebase raises on purpose — the interface reads
  // them to explain a failure in the user's language.
  const app = express();
  app.get('/refused', (_request, _response, next) => {
    next(Object.assign(new Error('Resource not found.'), { code: 'RESOURCE_NOT_FOUND', status: 404 }));
  });
  app.use(errorResponder);

  const result = await requestTo(app, 'GET', '/refused');
  assert.equal(result.status, 404);
  assert.equal(result.body.error.code, 'RESOURCE_NOT_FOUND');
});

test('a lowercase or numeric code is not treated as deliberate', async () => {
  // The rule is shape-based, so it has to be checked against things that are not SQLSTATEs too.
  for (const code of ['22P02', 'econnrefused', 'ETIMEDOUT ', '42P01']) {
    const app = express();
    app.get('/x', (_request, _response, next) => next(Object.assign(new Error('boom'), { code, status: 500 })));
    app.use(errorResponder);
    const result = await requestTo(app, 'GET', '/x');
    assert.equal(result.body.error.code, 'INTERNAL_ERROR', `${code} was echoed back`);
  }
});

test('a deliberate code with a 500 status still reaches the caller', async () => {
  // EVIDENCE_INTEGRITY_MISMATCH is raised with status 500 on purpose: stored bytes no longer match
  // their persisted metadata, and the caller is meant to see which failure that was. An earlier
  // version of the disclosure rule keyed on the status band and flattened it, hiding a real integrity
  // signal in order to hide a driver's vocabulary. The discriminator is an explicit status, not a low
  // one.
  const app = express();
  app.get('/integrity', (_request, _response, next) => {
    next(Object.assign(new Error('Evidence integrity verification failed.'), { code: 'EVIDENCE_INTEGRITY_MISMATCH', status: 500 }));
  });
  app.use(errorResponder);
  const result = await requestTo(app, 'GET', '/integrity');
  assert.equal(result.status, 500);
  assert.equal(result.body.error.code, 'EVIDENCE_INTEGRITY_MISMATCH');
});

test('every route taking an :id validates it', async () => {
  // The class, not the instance.
  //
  // The original disclosure was found on two routes and fixed on two routes. A route-by-route audit then found six
  // more taking an :id without validating it, three of which still returned 500 on a malformed value
  // — the same not-found oracle, in the same release, after the "fix".
  //
  // This asserts the property across the whole surface, so a new route cannot reintroduce it by
  // being written the way every existing one was.
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const source = (await Promise.all(['app'].map((name) => readFile(fileURLToPath(new URL(`../src/${name}.mjs`, import.meta.url)), 'utf8')))).join('\n');
  const lines = source.split('\n');
  const routes = [];
  for (const [index, line] of lines.entries()) {
    const match = /(?:app|registry)\.(get|post|put|patch|delete)\('([^']+)'/u.exec(line);
    if (match) routes.push({ line: index, path: match[2] });
  }
  // Every `:id` route validates before the value reaches a query. Which validator applies depends on the
  // column type: a `uuid` key uses `requireUuid`, and the gap routes use `requireGapId`, because
  // `gaps.id` is `text` and requiring a UUID there refuses every legitimate identifier.
  //
  // The gap routes were excluded from this audit entirely until 2026-07-30, on the reasoning that a `text`
  // column takes no cast, so a malformed value produces an ordinary empty result and the existing 404
  // rather than the 500 the uuid-keyed routes produced. That is true and beside the point: nothing broke,
  // and an unvalidated attacker-controlled value still reached a query, a log line and an audit record.
  // Which validator applies is derived from the route, not from a list of exceptions. The list used to be
  // three gap routes written out by hand, and it went stale the moment routes appeared under
  // /v1/packaging/:id - twenty of them, every one correctly validating with requirePkgId, and every one
  // reported by this test as unvalidated because the list said :id means uuid. A test that cries wolf about
  // correct code is worse than no test: the next person makes it pass by adding another exception, and the
  // exception list is the thing that rots.
  //
  // The key type follows from the resource, so read it from the path:
  //   /v1/packaging/:id/...  packaging.id is text in a documented format  -> requirePkgId
  //   /v1/gaps/:id/...       gaps.id is text; requiring a uuid would refuse every real identifier
  //   everything else        a uuid primary key                           -> requireUuid
  const validatorFor = (path) => {
    if (path.startsWith('/v2/packaging/:id')) return 'requirePkgId';
    if (path.startsWith('/v2/gaps/:id')) return 'requireGapId'; // the gap routes now live in assessments-v2-routes.mjs, which names its own validator and is tested there
    return 'requireUuid';
  };
  const unvalidated = [];
  for (const [index, route] of routes.entries()) {
    if (!route.path.includes(':id')) continue;
    const end = routes[index + 1]?.line ?? lines.length;
    if (!lines.slice(route.line, end).join('\n').includes(validatorFor(route.path))) unvalidated.push(route.path);
  }
  assert.deepEqual(unvalidated, [], `these routes pass an unvalidated identifier to a query: ${unvalidated.join(', ')}`);

  // The audit has to be capable of failing. A route written without validation must be caught, and the
  // right validator for one key type must not satisfy another - that second part is what the derivation
  // above could get wrong silently.
  const probe = (snippet) => {
    const probeLines = snippet.split('\n');
    const probeRoutes = [];
    for (const [index, line] of probeLines.entries()) {
      const match = /(?:app|registry)\.(get|post|put|patch|delete)\('([^']+)'/u.exec(line);
      if (match) probeRoutes.push({ line: index, path: match[2] });
    }
    return probeRoutes.filter((route, index) => {
      if (!route.path.includes(':id')) return false;
      const end = probeRoutes[index + 1]?.line ?? probeLines.length;
      return !probeLines.slice(route.line, end).join('\n').includes(validatorFor(route.path));
    }).map((route) => route.path);
  };
  assert.deepEqual(probe("app.get('/v2/suppliers/:id', async (req, res) => {\n  const row = await query(req.params.id);\n});"),
    ['/v2/suppliers/:id'], 'the audit failed to catch a route with no validation at all');
  assert.deepEqual(probe("app.get('/v2/packaging/:id/x', async (req, res) => {\n  const id = requireUuid(req.params.id);\n});"),
    ['/v2/packaging/:id/x'], 'a uuid check was accepted on a text-format packaging identifier');
  assert.deepEqual(probe("app.get('/v2/packaging/:id/x', async (req, res) => {\n  const id = requirePkgId(req.params.id);\n});"),
    [], 'the correct validator for a packaging identifier was rejected');
  assert.ok(routes.some((route) => route.path.includes(':id')), 'the audit found no :id routes at all, so it proved nothing');
  // Both text-keyed families must still be present, or the derivation above is checking a shape that no
  // longer exists and this test has quietly become decoration.
  for (const prefix of ['/v2/packaging/:id']) {
    assert.ok(routes.some((route) => route.path.startsWith(prefix)), `no route under ${prefix} remains — revisit the derivation`);
  }
  // And a text-keyed route must not check its text key as a UUID: that refuses every legitimate identifier,
  // which is what happened when the original fix was applied to every :id route indiscriminately.
  //
  // The subject is the `:id` segment, not the route. This assertion used to forbid `requireUuid(` anywhere in
  // the body of such a route, which was right only for as long as every route had one parameter. The first
  // route with two — `/v1/packaging/:id/environmental-claims/:claimId/withdrawal`, whose packaging key is text
  // and whose claim key really is a UUID — failed it while being correct. Per route rather than per parameter
  // is the same mistake the route validation gate carried, found on the same day and in the same shape.
  for (const [index, route] of routes.entries()) {
    if (validatorFor(route.path) === 'requireUuid' || !route.path.includes(':id')) continue;
    const end = routes[index + 1]?.line ?? lines.length;
    assert.ok(
      !lines.slice(route.line, end).join('\n').includes('requireUuid(request.params.id)'),
      `${route.path} keys on text and must not require a UUID for its :id segment`,
    );
  }

  // Presence is not enough, and this assertion exists because the weaker one passed while the defect
  // was still live: the evidence-download route called requireUuid three lines *below* a query that
  // had already received the raw value. Within any :id route, the raw parameter must never be used
  // unwrapped.
  const bare = [];
  for (const [index, route] of routes.entries()) {
    if (!route.path.includes(':id')) continue;
    const end = routes[index + 1]?.line ?? lines.length;
    const validator = validatorFor(route.path);
    for (const offset of lines.slice(route.line, end).keys()) {
      const line = lines[route.line + offset];
      if (line.trimStart().startsWith('//')) continue;
      for (const match of line.matchAll(/request\.params\.id/gu)) {
        const preceding = line.slice(Math.max(0, match.index - 14), match.index);
        if (!preceding.includes(`${validator}(`)) bare.push(`${route.path} line ${route.line + offset + 1}`);
      }
    }
  }
  assert.deepEqual(bare, [], `an unvalidated identifier is used at:\n${bare.join('\n')}`);
});

test('the server log can name an unexpected failure without quoting a value', () => {
  const failure = Object.assign(new Error('duplicate key value violates unique constraint "secret-value"'), {
    name: 'error', code: '23505', table: 'packaging', column: 'name', constraint: 'packaging_pkey', detail: 'Key (id)=(ACME-PKG-001) already exists.',
  });
  const facts = unexpectedErrorFacts(failure);
  assert.deepEqual(facts, { errorName: 'error', errorCode: '23505', databaseTable: 'packaging', databaseColumn: 'name', databaseConstraint: 'packaging_pkey' });
  assert.doesNotMatch(JSON.stringify(facts), /ACME|secret-value/u);
  assert.equal(unexpectedErrorFacts({ code: 'x y', constraint: 'a=b' }).errorCode, null);
  assert.equal(unexpectedErrorFacts({ constraint: "a'b" }).databaseConstraint, null);
  assert.equal(unexpectedErrorFacts(undefined).errorCode, null);
});
