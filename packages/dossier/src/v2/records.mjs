// SPDX-License-Identifier: Apache-2.0
//
// One line per record of the operator, as the PDF of a dossier and of the working report draws it. The facts come from the record itself, so a
// register attached by a later release is drawn without a change here.

import { stableStringify } from '../v1/index.mjs';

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
