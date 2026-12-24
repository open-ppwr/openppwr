// The order of two records is decided on the microsecond the database stored, never on a JavaScript Date.
//
// PostgreSQL keeps `timestamptz` to the microsecond and the driver hands it over as a `Date`, which holds milliseconds: two writes a
// microsecond apart (or in the same millisecond) become equal or swap places, and a rule that asks "was this recorded after that review"
// answers PASS where the honest answer is "cannot tell". The queries therefore also select `(extract(epoch from <column>) * 1000000)::bigint::text`
// as `<column>_us`, and the comparisons use `instantMicros`. A tie is not an order: callers treat it as "not shown to be later/earlier" in
// the direction that errs towards UNKNOWN.
//
// Accepted: a bigint, a string of digits (epoch microseconds, as the SQL above renders it), an ISO 8601 or PostgreSQL text with up to six fractional
// digits and an offset, a number or a Date (milliseconds, so the microsecond part is zero). Anything else is null.

const TEXT = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/u;

export function instantMicros(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'bigint') return value;
  if (value instanceof Date) return Number.isFinite(value.valueOf()) ? BigInt(value.valueOf()) * 1000n : null;
  if (typeof value === 'number') return Number.isFinite(value) ? BigInt(Math.trunc(value)) * 1000n : null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^-?\d{10,}$/u.test(text)) return BigInt(text);
  const match = TEXT.exec(text);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, fraction = '', zone = 'Z'] = match;
  const milliseconds = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
  if (!Number.isFinite(milliseconds)) return null;
  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const digits = zone.slice(1).replace(':', '');
    offsetMinutes = (zone[0] === '-' ? -1 : 1) * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0));
  }
  return (BigInt(milliseconds) - BigInt(offsetMinutes) * 60000n) * 1000n + BigInt(fraction.padEnd(6, '0'));
}

// The instant of a record: the microsecond figure the SQL supplied if there is one, else the value itself.
export function recordInstant(record, camel, snake = null) {
  const keys = [`${camel}Us`, `${snake ?? camel}_us`, camel, snake ?? camel];
  for (const key of keys) {
    const instant = instantMicros(record?.[key]);
    if (instant !== null) return instant;
  }
  return null;
}
