// SPDX-License-Identifier: Apache-2.0
//
// The guide for the four demonstration rules: its figures are the figures the API test of the whole path asserts, every gap has a
// way to close it on the screen, and the correction form builds the file the master data update reads.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { register } from 'node:module';

register('./jsx-loader.mjs', import.meta.url);

const { FOUR_RULES } = await import('../src/demo-figures.js');
const { fourRulesBlocks } = await import('../src/demo-four-rules-copy.js');
const logic = await import('../src/exchange-logic.js');
const { targetsFor, hasWayForward } = await import('../src/results-logic.js');
const apiTest = readFileSync(new URL('../../api/test/acme-full-rule-sets.integration.test.mjs', import.meta.url), 'utf8');

const tally = (text) => Object.fromEntries([...text.matchAll(/(PASS|FAIL|UNKNOWN|NOT_APPLICABLE):\s*(\d+)/gu)].map((m) => [m[1], Number(m[2])]));

test('the figures of the guide are the figures the API test of the whole path asserts', () => {
  const first = /const EXPECTED_FIRST = \{([^}]*)\}/u.exec(apiTest)?.[1];
  const final = /assert\.deepEqual\(tally, \{([^}]*)\}, 'after the gaps are closed'\)/u.exec(apiTest)?.[1];
  assert.deepEqual(tally(first), FOUR_RULES.first);
  assert.deepEqual(tally(final), FOUR_RULES.final);
  const gaps = [...(/const EXPECTED_OPEN_GAPS = \[([\s\S]*?)\];/u.exec(apiTest)?.[1] ?? '').matchAll(/'(ACME-PKG-\d+:[A-Z-]+)'/gu)].map((m) => m[1]).sort();
  assert.deepEqual(FOUR_RULES.gaps.map((gap) => `${gap.id}:${gap.rule}`).sort(), gaps);
  // Control: a wrong figure is detected by the comparison above.
  assert.notDeepEqual({ ...FOUR_RULES.first, PASS: FOUR_RULES.first.PASS + 1 }, tally(first));
});

test('the guide states the figures and the number of gaps in all three languages', () => {
  for (const locale of ['en', 'pl', 'de']) {
    const text = JSON.stringify(fourRulesBlocks(locale));
    for (const counts of [FOUR_RULES.first, FOUR_RULES.final]) {
      assert.ok(text.includes(`${counts.PASS} PASS, ${counts.FAIL} FAIL, ${counts.UNKNOWN} UNKNOWN, ${counts.NOT_APPLICABLE} NOT APPLICABLE`), `${locale}: ${JSON.stringify(counts)}`);
    }
    for (const gap of FOUR_RULES.gaps) assert.ok(text.includes(`${gap.id}, ${gap.rule}`), `${locale}: ${gap.id} ${gap.rule}`);
    assert.ok(text.includes(String(FOUR_RULES.gaps.length)));
  }
});

test('every rule of the four-rule path leads from its gap to the place that closes it', () => {
  for (const gap of FOUR_RULES.gaps) {
    assert.ok(hasWayForward(gap.rule), gap.rule);
    const target = targetsFor(gap.rule);
    if (gap.way === 'masterData' || gap.way === 'materials') assert.equal(target.masterData, true, gap.rule);
    if (gap.way === 'remediate') { assert.equal(target.remediate, true, gap.rule); assert.equal(target.evidence, true, gap.rule); }
  }
  // Control: a rule nobody mapped has no link.
  assert.equal(hasWayForward('NO-SUCH-RULE'), true); // the unknown-rule reason text
  assert.equal(targetsFor('NO-SUCH-RULE').masterData, false);
});

test('the correction form builds the packaging file the update reads, and refuses what it cannot state', () => {
  const rows = [
    { id: 'ACME-PKG-007', massValue: '50', massUnit: 'g', volumeValue: '', volumeUnit: 'cm3', contentVolumeCm3: '' },
    { id: 'ACME-PKG-021', massValue: '', massUnit: 'g', volumeValue: '2000', volumeUnit: 'cm3', contentVolumeCm3: '1400' },
  ];
  for (const row of rows) assert.equal(logic.correctionProblem(row), null);
  const lines = logic.correctionCsv(rows).trim().split('\r\n');
  assert.equal(lines[0], logic.PACKAGING_FILE_COLUMNS.join(','));
  const cols = logic.PACKAGING_FILE_COLUMNS;
  const cells = (line) => Object.fromEntries(line.split(',').map((value, index) => [cols[index], value]));
  assert.deepEqual([cells(lines[1]).id, cells(lines[1]).massValue, cells(lines[1]).massUnit, cells(lines[1]).volumeValue, cells(lines[1]).volumeUnit], ['ACME-PKG-007', '50', 'g', '', '']);
  assert.deepEqual([cells(lines[2]).massValue, cells(lines[2]).volumeValue, cells(lines[2]).volumeUnit, cells(lines[2]).contentVolumeCm3], ['', '2000', 'cm3', '1400']);
  assert.equal(lines.length, 3);
  // A second row for the same packaging replaces the first.
  assert.equal(logic.correctionCsv([rows[0], { ...rows[0], massValue: '51' }]).trim().split('\r\n').length, 2);
  // Controls: no packaging, no figure, a figure that is not a plain positive decimal.
  assert.equal(logic.correctionProblem({ ...rows[0], id: '' }), 'exCorrNeedsPackaging');
  assert.equal(logic.correctionProblem({ ...rows[0], massValue: '' }), 'exCorrNeedsValue');
  for (const bad of ['1e3', '0', '-5', '14,5', 'abc']) assert.equal(logic.correctionProblem({ ...rows[0], massValue: bad }), 'exCorrNumber', bad);
  assert.equal(logic.correctionProblem({ ...rows[0], massUnit: 'oz' }), 'exCorrNumber');
});

test('the demonstration rule package is offered beside the K1 draft', () => {
  const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /data-testid="rule-pack-demo-download"/u);
  const script = readFileSync(new URL('../scripts/export-rule-package.mjs', import.meta.url), 'utf8');
  assert.match(script, /demonstration-rule-package-2\.json/u);
  assert.match(script, /demonstration-guide-rule-package\.json/u);
  assert.match(app, /data-testid="rule-pack-guide-download"/u);
});
