import assert from 'node:assert/strict';
import { test } from 'node:test';
import express from 'express';
import { trustProxySetting } from '../src/trusted-proxy.mjs';

async function addressSeen(setting) {
  const app = express();
  app.set('trust proxy', setting);
  app.get('/', (request, response) => response.json({ ip: request.ip }));
  const server = await new Promise((done) => { const listening = app.listen(0, '127.0.0.1', () => done(listening)); });
  try {
    const answer = await fetch(`http://127.0.0.1:${server.address().port}/`, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    return (await answer.json()).ip;
  } finally { server.close(); }
}

test('without a setting one hop is trusted, as before', async () => {
  assert.equal(trustProxySetting(''), 1);
  assert.equal(await addressSeen(trustProxySetting('')), '203.0.113.7');
});

test('a named proxy is believed, another address is not', async () => {
  assert.equal(await addressSeen(trustProxySetting('127.0.0.1')), '203.0.113.7');
  assert.equal(await addressSeen(trustProxySetting('loopback, 198.51.100.0/24')), '203.0.113.7');
  assert.equal(await addressSeen(trustProxySetting('198.51.100.0/24')), '127.0.0.1', 'control: the caller is not in the list, its header is ignored');
});

test('an entry that is not understood stops the start', () => {
  for (const value of ['203.0.113.0/0', '203.0.113.0/33', 'example.org', '203.0.113.1/8/8', '*', ' , ']) assert.throws(() => trustProxySetting(value), /OPENPPWR_TRUSTED_PROXIES/u, value);
});
