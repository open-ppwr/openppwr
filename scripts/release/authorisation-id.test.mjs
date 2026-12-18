// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { authorisationProblem } from './authorisation-id.mjs';

// Every identifier below is synthetic (year 2099); none exists in any real register.
const register = [
  '# Decisions', '',
  '### D-2099-01 — publikacja of the synthetic release', '', 'text', '',
  '### D-2099-02 — a decision about something else', '', 'text', '',
  '### AR-2099-01 — publikacja-sounding risk acceptance', '', 'text', '',
].join('\n');

test('a publication decision that heads a register entry is accepted', () => {
  assert.equal(authorisationProblem('D-2099-01', register), null);
});

test('control: empty, malformed, unknown and prefix-only identifiers are refused', () => {
  assert.match(authorisationProblem('', register), /no decision identifier/u);
  assert.match(authorisationProblem('yes-please', register), /shape/u);
  assert.match(authorisationProblem('D-2099-03', register), /not an entry/u);
  assert.match(authorisationProblem('D-2099-0', register), /not an entry/u, 'a prefix of a real identifier is not that identifier');
  assert.match(authorisationProblem('D-2099-01', 'D-2099-01 mentioned in prose only'), /not an entry/u);
});

test('control: an entry that is not a publication decision, or not a D- decision, is refused', () => {
  assert.match(authorisationProblem('D-2099-02', register), /not a publication decision/u);
  assert.match(authorisationProblem('AR-2099-01', register), /D-/u);
});
