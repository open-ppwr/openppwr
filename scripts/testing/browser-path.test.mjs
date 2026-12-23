import test from 'node:test';
import assert from 'node:assert/strict';
import { browserPath } from './browser-path.mjs';

test('the installed browser of the platform is found, in a fixed order', () => {
  assert.equal(browserPath({ platform: 'linux', override: '', exists: (path) => path.includes('chrom') }), '/usr/bin/google-chrome');
  assert.match(browserPath({ platform: 'win32', override: '', exists: () => true }), /x86.*msedge\.exe$/u);
});

test('no browser and a named browser that is missing are errors, not a silent choice', () => {
  assert.throws(() => browserPath({ platform: 'linux', override: '', exists: () => false }), /OPENPPWR_BROWSER_PATH/u);
  assert.throws(() => browserPath({ platform: 'aix', override: '', exists: () => true }), /No browser found for aix/u);
  assert.throws(() => browserPath({ platform: 'linux', override: '/opt/none', exists: (path) => path !== '/opt/none' }), /does not exist/u);
});
