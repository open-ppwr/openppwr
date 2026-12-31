// SPDX-License-Identifier: Apache-2.0
//
// The TLS sidecars run as nginx's own user, with no added capability, and the shipped configurations need nothing that user lacks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const community = resolve(import.meta.dirname, '..', '..', 'deploy', 'community');
const overlay = readFileSync(resolve(community, 'docker-compose.internal-tls.yml'), 'utf8').replaceAll('\r\n', '\n');
const SIDECARS = ['openppwr-api-tls', 'openppwr-web-tls', 'openppwr-clamd-tls', 'openppwr-clamd-client'];
const block = (name) => new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, 'mu').exec(overlay)?.[1] ?? '';

test('every sidecar of the overlay runs as uid 101, drops all capabilities and adds none', () => {
  assert.equal((overlay.match(/^ {4}image: nginx:/gmu) ?? []).length, SIDECARS.length, 'control: the sidecars listed here are all of them');
  for (const name of SIDECARS) {
    const body = block(name);
    assert.match(body, /^ {4}user: "101:101"$/mu, name);
    assert.match(body, /cap_drop:\n {6}- ALL/u, name);
    assert.doesNotMatch(body, /cap_add|privileged/u, name);
  }
});

test('the shipped nginx configurations listen above 1023 and write only under /tmp', () => {
  for (const name of SIDECARS) {
    const conf = readFileSync(resolve(community, 'tls', name, 'nginx.conf'), 'utf8').replace(/#.*$/gmu, '');
    const ports = [...conf.matchAll(/\blisten\s+(?:[\d.]+:)?(\d+)/gu)].map((match) => Number(match[1]));
    assert.ok(ports.length > 0 && ports.every((port) => port > 1023), `${name}: ${ports}`);
    assert.match(conf, /^\s*pid\s+\/tmp\//mu, name);
    assert.doesNotMatch(conf, /^\s*user\s/mu, name);
  }
});
