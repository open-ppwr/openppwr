// A single anonymous request killed the API process.
//
// body-parser 1.20.8 inflates a `Content-Encoding: gzip` body through a zlib stream and attached no error
// listener to it. A body holding one valid gzip member followed by extra bytes made the stream emit
// `error` after the parser had handed control on, the event had no listener, and Node ended the process
// (GHSA-27r3-jxmh-p828 / CVE-2026-111181, fixed in body-parser 1.20.9). `POST /v1/login` parses its body
// before it checks the demonstration flag, so the route was reachable without credentials on every
// deployment, whether or not demonstration sign-in was enabled.
//
// The application is started in a child process on purpose. The defect ends the process, and a test
// that ran it in-process would take the test runner down with it and report a crash instead of a
// failed assertion. The child is observed from outside: the request must be answered with a 4xx, and
// the process must still be alive and still answer a second request afterwards.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const APP_MODULE = fileURLToPath(new URL('../src/app.mjs', import.meta.url));

const CHILD_SOURCE = `
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
const { createApp } = await import(pathToFileURL(process.argv[1]).href);
const pass = () => (_request, _response, next) => next();
const pool = { query: async () => ({ rows: [], rowCount: 0 }) };
const server = createServer(createApp({ pool, bootstrapToken: 'unused', rateLimiterFactory: () => pass }));
server.listen(0, '127.0.0.1', () => console.log('PORT ' + server.address().port));
`;

function startChild() {
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_SOURCE, APP_MODULE], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  const port = new Promise((resolve, reject) => {
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const match = /PORT (\d+)/u.exec(buffer);
      if (match) resolve(Number(match[1]));
    });
    child.once('exit', () => reject(new Error('child exited before listening')));
  });
  return { child, exited, port };
}

function post(port, path, body, headers) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method: 'POST', headers: { 'content-length': body.length, ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('a gzip body with bytes after the member is refused and does not end the process', async () => {
  const { child, exited, port: portPromise } = startChild();
  try {
    const port = await portPromise;
    const member = gzipSync(Buffer.from(JSON.stringify({ email: 'a@example.invalid', password: 'x' })));
    const malformed = Buffer.concat([member, Buffer.from('trailing-bytes-after-the-gzip-member')]);
    const headers = { 'content-type': 'application/json', 'content-encoding': 'gzip' };

    // Positive control: the same route and the same encoding with a well-formed body is parsed, so a
    // refusal below is about the trailing bytes and not about gzip or the route being unavailable.
    const control = await post(port, '/v2/login', member, headers);
    assert.notEqual(control.status, 400, 'a well-formed gzip body must not be refused as malformed');

    const outcome = await Promise.race([
      post(port, '/v2/login', malformed, headers).then((response) => ({ response })),
      exited.then((exit) => ({ exit })),
    ]);
    assert.equal(outcome.exit, undefined, `the API process ended on a malformed gzip body: ${JSON.stringify(outcome.exit)}`);
    assert.ok(outcome.response.status >= 400 && outcome.response.status < 500, `expected a 4xx, received ${outcome.response.status}`);

    // The process must still serve afterwards.
    const after = await post(port, '/v2/login', member, headers);
    assert.notEqual(after.status, undefined);
    assert.equal(child.exitCode, null, 'the process is no longer running');
  } finally {
    child.kill();
  }
});

// The mechanism, asserted directly. The behavioural test above cannot always provoke the crash: whether
// trailing bytes surface as an unhandled `error` event after the body is parsed depends on how the
// running Node release's zlib reports them, and it did not reproduce on Node 24.18.1, 24.22.1 or 26.13
// with body-parser 1.20.8. The defect underneath is independent of that: once the body has been read,
// body-parser 1.20.8 leaves the request piped into the decompression stream, whose error listener has
// been removed. Any later error on that stream is an uncaught exception. 1.20.9 detaches and destroys
// the stream, so no `data` listener remains on the request once the parser has handed control on.
test('after the body is parsed the request is no longer piped into the decompression stream', async () => {
  const { default: express } = await import('express');
  const { createServer } = await import('node:http');
  const { deflateSync } = await import('node:zlib');
  const app = express();
  let listenersAfterParse = null;
  app.post('/', express.json({ limit: '4kb' }), (request, response) => {
    // The listener list is read after the parser has finished and handed control to this handler.
    listenersAfterParse = request.listenerCount('data');
    response.json({ ok: true });
  });
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const member = deflateSync(Buffer.from('{"a":1}'));
    // The member arrives first and the trailing bytes later, so the parser has finished while the
    // request is still open: the state in which the decompression stream is the only thing still reading.
    const reply = await new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: server.address().port, path: '/', method: 'POST', headers: { 'content-type': 'application/json', 'content-encoding': 'deflate', 'transfer-encoding': 'chunked' } }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode }));
      });
      req.on('error', reject);
      req.write(member);
      setTimeout(() => req.end(Buffer.from('trailing-bytes')), 150);
    });
    assert.equal(reply.status, 200, 'positive control: a well-formed deflate body is accepted');
    assert.equal(listenersAfterParse, 0, 'the request is still piped into the decompression stream after parsing');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
