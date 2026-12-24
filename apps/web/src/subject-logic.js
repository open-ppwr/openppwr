// SPDX-License-Identifier: Apache-2.0
//
// The subject of a result or a gap: what the finding is about. A finding is about a packaging, a packaging in one country, a
// producer (economic operator), a producer in one country, a producer in one country and year, or a plant and year. The API sends
// the subject as `{ kind, packagingId?, operatorId?, country?, year? }`; this module turns it into a sentence, builds the filter
// query and keeps the list of kinds. It decides nothing about conformity.
//
// One finding is one row. A missing registration of a producer in one country is one item with the subject "producer and country",
// not one row per packaging of that producer: the screen shows exactly the items the API returned and never multiplies them.

import { translate } from './i18n.js';

export const SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market', 'operator', 'operator_market', 'operator_market_year', 'plant_year']);

// The query parameters both lists (`/v2/assessments`, `/v2/gaps`) accept for the subject.
export const SUBJECT_FILTER_KEYS = Object.freeze(['subjectKind', 'packagingId', 'operatorId', 'country', 'year', 'supplierId', 'q']);

export const EMPTY_SUBJECT_FILTER = Object.freeze({ subjectKind: '', packagingId: '', operatorId: '', country: '', year: '', supplierId: '', q: '' });

const COUNTRY = /^[A-Z]{2}$/u;

// The name of a country in the language of the screen; the code itself when the browser has no name for it.
export function countryName(locale, code) {
  if (!COUNTRY.test(String(code ?? ''))) return String(code ?? '');
  try {
    const name = new Intl.DisplayNames([locale], { type: 'region' }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

// Which of the filter fields apply to a kind, so the screen can say what a chosen kind is filtered by.
export function subjectFields(kind) {
  switch (kind) {
    case 'packaging': return ['packagingId'];
    case 'packaging_market': return ['packagingId', 'country'];
    case 'operator': return ['operatorId'];
    case 'operator_market': return ['operatorId', 'country'];
    case 'operator_market_year': return ['operatorId', 'country', 'year'];
    case 'plant_year': return ['operatorId', 'year'];
    default: return [];
  }
}

// The two parts a person reads in the "About" column: the kind of subject and the subject itself. The packaging name leads when the API sent one.
export function subjectLabel(locale, item) {
  const subject = item?.subject;
  if (!subject || typeof subject !== 'object') {
    return { kind: '', detail: item?.packagingName || item?.packagingId || '—' };
  }
  const kind = translate(locale, `subjectKind_${subject.kind}`);
  const parts = [];
  if (subject.packagingId) parts.push(item.packagingName && subject.packagingId === item.packagingId ? `${item.packagingName} (${subject.packagingId})` : subject.packagingId);
  if (subject.operatorId) parts.push(subject.operatorId);
  if (subject.country) parts.push(countryName(locale, subject.country));
  if (subject.year !== undefined && subject.year !== null) parts.push(String(subject.year));
  return { kind: kind === `subjectKind_${subject.kind}` ? String(subject.kind) : kind, detail: parts.join(' · ') };
}

// The filter as query parameters: empty values are dropped, a country is upper-cased, a year that is not a whole number is dropped.
// The second value says what was left out, so the screen can tell the person instead of silently widening the search.
export function subjectQuery(filter = {}) {
  const query = {};
  const ignored = [];
  const kind = String(filter.subjectKind ?? '').trim();
  if (kind) { if (SUBJECT_KINDS.includes(kind)) query.subjectKind = kind; else ignored.push('subjectKind'); }
  for (const key of ['packagingId', 'operatorId', 'supplierId', 'q']) {
    const value = String(filter[key] ?? '').trim();
    if (value) query[key] = value;
  }
  const country = String(filter.country ?? '').trim().toUpperCase();
  if (country) { if (COUNTRY.test(country)) query.country = country; else ignored.push('country'); }
  const year = String(filter.year ?? '').trim();
  if (year) { if (/^\d{4}$/u.test(year)) query.year = year; else ignored.push('year'); }
  return { query, ignored };
}
