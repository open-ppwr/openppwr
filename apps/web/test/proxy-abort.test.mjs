// SPDX-License-Identifier: Apache-2.0
// A browser that drops a download must close the web -> API connection (R2-01). Before, `result.pipe(response)` left the upstream
// response open, so the API kept its database transaction for a reader that no longer existed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { test } from 'node:test';

async function listen(server) { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); }); return server.address().port; }
async function waitFor(url) { for (let attempt = 0; attempt < 100; attempt += 1) { try { const response = await fetch(url); if (response.ok) return response; } catch { /* not yet */ } await new Promise((resolve) => setTimeout(resolve, 50)); } throw new Error('web server did not start'); }
const until = async (predicate, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (predicate()) return true; await new Promise((resolve) => setTimeout(resolve, 25)); } return predicate(); };

test('dropping a download in the browser closes the connection to the API, for every route', async () => {
  let upstreamClosed = 0;
  let upstreamOpen = 0;
  const api = http.createServer((request, response) => {
    upstreamOpen += 1;
    response.writeHead(200, { 'content-type': 'text/csv' });
    const timer = setInterval(() => response.write('x'.repeat(1024)), 10);
    response.once('close', () => { clearInterval(timer); upstreamClosed += 1; });
  });
  const apiPort = await listen(api);
  const reservation = http.createServer();
  const webPort = await listen(reservation);
  await new Promise((resolve) => reservation.close(resolve));
  const child = spawn(process.execPath, ['server.mjs'], { cwd: new URL('..', import.meta.url), env: { ...process.env, OPENPPWR_WEB_HOST: '127.0.0.1', OPENPPWR_WEB_PORT: String(webPort), OPENPPWR_API_ORIGIN: `http://127.0.0.1:${apiPort}` }, stdio: 'ignore' });
  try {
    await waitFor(`http://127.0.0.1:${webPort}/health`);
    for (const path of ['/v1/bulk/exports/assessments', '/v1/evidence/x/download', '/v1/dossiers/x/download']) {
      const before = upstreamClosed;
      const socket = net.connect(webPort, '127.0.0.1');
      await new Promise((resolve) => socket.once('connect', resolve));
      socket.write(`GET ${path} HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer synthetic\r\n\r\n`);
      await new Promise((resolve) => socket.once('data', resolve));
      assert.ok(upstreamOpen > 0);
      socket.destroy(); // the browser drops the download
      assert.ok(await until(() => upstreamClosed > before), `${path}: the API connection stays open after the browser left`);
    }
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
    api.closeAllConnections?.();
    await new Promise((resolve) => api.close(resolve));
  }
});
