// SPDX-License-Identifier: Apache-2.0
//
// Whose X-Forwarded-For the API believes. Without a setting it is one hop, whoever that is: in the shipped composition only `web` reaches the
// API, and `web` sets the header itself. OPENPPWR_TRUSTED_PROXIES names the addresses instead, for a network where something else can reach the
// API: a comma-separated list of addresses, CIDR ranges or the names Express knows (loopback, linklocal, uniquelocal).
import { isIP } from 'node:net';

const NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isEntry(entry) {
  if (NAMES.has(entry)) return true;
  const [address, length, ...rest] = entry.split('/');
  const family = isIP(address);
  if (!family || rest.length) return false;
  if (length === undefined) return true;
  // A length of 0 would trust every address, which is what naming addresses is meant to end.
  return /^\d{1,3}$/u.test(length) && Number(length) >= 1 && Number(length) <= (family === 4 ? 32 : 128);
}

/** The value of Express's `trust proxy`. A list with an entry that is not understood stops the start: a silent fallback would trust more than was asked. */
export function trustProxySetting(value = process.env.OPENPPWR_TRUSTED_PROXIES) {
  const text = String(value ?? '').trim();
  if (text === '') return 1;
  const entries = text.split(',').map((entry) => entry.trim()).filter(Boolean);
  if (entries.length === 0) throw new Error('OPENPPWR_TRUSTED_PROXIES is set and names nothing.');
  const unknown = entries.filter((entry) => !isEntry(entry));
  if (unknown.length) throw new Error(`OPENPPWR_TRUSTED_PROXIES holds ${unknown.length} entry(ies) that are not an address, a CIDR range or one of ${[...NAMES].join(', ')}.`);
  return entries;
}
