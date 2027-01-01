// SPDX-License-Identifier: Apache-2.0
//
// Consent to visit counting. Nothing is loaded before an explicit yes; the answer is remembered in this browser only.

export const CONSENT_KEY = 'openppwr.analytics';
export const SCRIPT_PATH = '/stats/script.js';

// 'yes', 'no' or null (not answered). A browser that refuses storage counts as not answered and is asked again.
export function readConsent(storage) {
  try { const value = storage?.getItem(CONSENT_KEY); return value === 'yes' || value === 'no' ? value : null; } catch { return null; }
}

export function writeConsent(storage, value) {
  try { storage?.setItem(CONSENT_KEY, value); } catch { /* the choice then lasts for this page only */ }
}

// Adds the tracker once. The query string and the fragment of an address are never sent.
export function loadTracker(doc, siteId) {
  if (!siteId || doc.querySelector('script[data-website-id]')) return false;
  const script = doc.createElement('script');
  script.defer = true;
  script.src = SCRIPT_PATH;
  script.setAttribute('data-website-id', siteId);
  script.setAttribute('data-exclude-search', 'true');
  script.setAttribute('data-exclude-hash', 'true');
  doc.head.appendChild(script);
  return true;
}
