// Exact decimal arithmetic for sums and averages over recorded quantities.
//
// A float sum drifts (0.1 + 0.2), and a total that is reported to an authority must equal the sum of the recorded rows
// digit for digit. Every value here is a non-negative decimal held as a BigInt count of 10^-SCALE units; a value with more
// than SCALE decimal places is refused, never rounded, so a sum is exact or it does not exist.

export const SCALE = 12;
const UNIT = 10n ** BigInt(SCALE);
const DECIMAL = /^(\d+)(?:\.(\d+))?$/u;

// Text, or a number printed in positional notation, to a scaled BigInt. `null` for anything that is not an exact,
// non-negative decimal within the scale.
export function parseDecimal(value) {
  let text;
  if (typeof value === 'bigint') return value >= 0n ? value * UNIT : null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return null;
    text = Math.abs(value) < 1e21 && !String(value).includes('e') ? String(value) : value.toFixed(SCALE);
  } else if (typeof value === 'string') {
    text = value.trim();
  } else {
    return null;
  }
  const match = DECIMAL.exec(text);
  if (match === null) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > SCALE) return null;
  return BigInt(match[1]) * UNIT + BigInt(fraction.padEnd(SCALE, '0') || '0');
}

// The shortest exact text of a scaled value ("12", "12.5").
export function formatDecimal(scaled) {
  const whole = scaled / UNIT;
  const fraction = (scaled % UNIT).toString().padStart(SCALE, '0').replace(/0+$/u, '');
  return fraction === '' ? whole.toString() : `${whole}.${fraction}`;
}

export const multiplyByInteger = (scaled, integer) => scaled * integer;

// Sum of scaled values: exact by construction.
export const sumScaled = (values) => values.reduce((sum, value) => sum + value, 0n);

const gcd = (a, b) => { let x = a; let y = b; while (y > 0n) { [x, y] = [y, x % y]; } return x === 0n ? 1n : x; };

// A ratio numerator/denominator as a percentage text with `places` decimals, rounded half up, together with the exact
// fraction it comes from. The caller keeps `exact` as the record; the text is the display.
export function percentOf(numerator, denominator, places = 6) {
  if (denominator <= 0n || numerator < 0n) return null;
  const factor = 10n ** BigInt(places);
  const scaled = (numerator * 100n * factor * 2n + denominator) / (denominator * 2n);
  const text = (scaled / factor).toString() + (places > 0 ? `.${(scaled % factor).toString().padStart(places, '0')}` : '');
  const divisor = gcd(numerator, denominator);
  return { text, value: Number(text), exact: { numerator: (numerator / divisor).toString(), denominator: (denominator / divisor).toString() } };
}
