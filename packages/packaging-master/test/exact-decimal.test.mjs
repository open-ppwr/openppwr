import assert from 'node:assert/strict';
import test from 'node:test';
import { SCALE, formatDecimal, parseDecimal, percentOf, sumScaled } from '../src/exact-decimal.mjs';

test('a sum of decimals is exact where a float sum drifts', () => {
  assert.notEqual(0.1 + 0.2, 0.3);
  const total = sumScaled([parseDecimal('0.1'), parseDecimal('0.2')]);
  assert.equal(formatDecimal(total), '0.3');
  assert.equal(formatDecimal(sumScaled([parseDecimal(0.1), parseDecimal(0.2)])), '0.3');
});

test('a value that is not an exact non-negative decimal within the scale is refused, never rounded', () => {
  for (const bad of ['-1', '1e3', '', 'abc', '1.1234567890123', NaN, Infinity, -0.5, null, undefined, {}]) assert.equal(parseDecimal(bad), null, String(bad));
  assert.equal(parseDecimal(`1.${'1'.repeat(SCALE)}`) !== null, true, 'control: the full scale is accepted');
});

test('formatDecimal round-trips and drops trailing zeros', () => {
  for (const text of ['0', '5', '12.5', '0.000001', '123456789.123456789']) assert.equal(formatDecimal(parseDecimal(text)), text);
});

test('percentOf keeps the exact fraction and rounds half up only in the display', () => {
  const third = percentOf(1n, 3n, 6);
  assert.equal(third.text, '33.333333');
  assert.deepEqual(third.exact, { numerator: '1', denominator: '3' });
  assert.equal(percentOf(1n, 8n, 2).text, '12.50');
  assert.equal(percentOf(1n, 800n, 2).text, '0.13', 'half up: 0.125 -> 0.13');
  assert.equal(percentOf(0n, 5n, 3).text, '0.000');
  assert.equal(percentOf(1n, 0n), null, 'a zero denominator is no average');
});
