// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { tolerateServerShutdown } from './embedded-postgres.mjs';

const failure = (code) => Object.assign(new Error('terminating connection due to administrator command'), { code });

test('the loss of an idle connection at shutdown does not end the run; without the listener it does', () => {
  assert.throws(() => new EventEmitter().emit('error', failure('57P01')), { code: '57P01' });
  assert.doesNotThrow(() => tolerateServerShutdown(new EventEmitter()).emit('error', failure('57P01')));
});

test('any other error of an idle client is still raised', () => {
  assert.throws(() => tolerateServerShutdown(new EventEmitter()).emit('error', failure('XX000')), { code: 'XX000' });
});
