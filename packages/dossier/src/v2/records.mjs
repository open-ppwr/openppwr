// SPDX-License-Identifier: Apache-2.0
//
// One line per record of the operator, as the PDF of a dossier and of the working report draws it. The facts come from the record itself, so a
// register attached by a later release is drawn without a change here.

import { stableStringify } from '../v1/index.mjs';
import { RECORD_LABELS } from './record-labels.mjs';

export const PDF_VALUE_LENGTH = 200;
const HEADER_KEYS = new Set(['id', 'recordedAt', 'recordedBy', 'supersedesId']);

const shortValue = (value) => {
  const flat = (typeof value === 'object' ? stableStringify(value) : String(value)).replace(/\s+/gu, ' ');
  return flat.length > PDF_VALUE_LENGTH ? `${flat.slice(0, PDF_VALUE_LENGTH)}…` : flat;
};

/** `key=value; …` of the stated facts of a record, keys in code unit order; a field that is not stated is left out. */
export function recordFacts(record) {
  return Object.entries(record ?? {}).filter(([key, value]) => !HEADER_KEYS.has(key) && value !== null)
    .sort(([left], [right]) => (left < right ? -1 : 1)).map(([key, value]) => `${key}=${shortValue(value)}`).join('; ');
}

const own = (object, key) => (object && Object.hasOwn(object, key) ? object[key] : undefined);

/**
 * The same facts as schema 2.2.0 draws them: `Label: value; …`. An identifier the record carries a name for is drawn as that name, a value of a
 * closed list in the words of the catalog, a yes or no as a word. A field the catalog does not know keeps its name.
 */
export function namedRecordFacts(record, references, locale) {
  const labels = RECORD_LABELS[locale] ?? RECORD_LABELS.en;
  const words = (key, value) => {
    if (Array.isArray(value)) return value.map((item) => words(key, item)).join(', ');
    if (typeof value === 'boolean') return value ? labels.yes : labels.no;
    if (typeof value !== 'string') return value;
    return own(references, value) ?? own(own(labels.values, key), value) ?? value;
  };
  return Object.entries(record ?? {}).filter(([key, value]) => !HEADER_KEYS.has(key) && value !== null)
    .sort(([left], [right]) => (left < right ? -1 : 1)).map(([key, value]) => `${own(labels.fields, key) ?? key}: ${shortValue(words(key, value))}`).join('; ');
}

/** The names of fields as the catalog words them. */
export const fieldNames = (names, locale) => names.map((name) => own((RECORD_LABELS[locale] ?? RECORD_LABELS.en).fields, name) ?? name);
