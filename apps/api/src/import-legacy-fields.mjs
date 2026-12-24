// The fields of a packaging that version 2 no longer takes in a file, and what replaces each.
//
//   packagingType          -> packagingLevel and reusable (the type of version 1 mixed the two)
//   country                -> the register of markets (`register:packaging-markets`), one row per Member State
//   recycledContentPct     -> the share worked out from the bill of materials; a figure typed on the packaging has no
//   recycledContentBasis      basis a rule can check
//
// A file of the unified import (`POST /v2/imports`) that carries one of them is refused row by row with `FIELD_REMOVED`, and the
// message names the successor. The old routes (`POST /v1/imports`, `POST /v1/master-data/imports`) keep taking them unchanged.
// The old values stay in the database and are shown read-only in the `legacy` block of an export; a `legacy` block in a file
// that is imported is ignored, so an exported file is read back as it is.
//
// Pure: no database.

export const REMOVED_PACKAGING_FIELDS = Object.freeze({
  packagingType: 'Use "packagingLevel" and "reusable" instead of "packagingType".',
  country: 'Record the Member States where the packaging is made available in the register of markets (register:packaging-markets) instead of "country".',
  recycledContentPct: 'The recycled content of a packaging is worked out from its bill of materials; state it on the materials and components instead of "recycledContentPct" on the packaging.',
  recycledContentBasis: 'The basis of a recycled content figure goes with the figure on the materials and components; "recycledContentBasis" on the packaging is not taken.',
});

const CSV_COLUMN_OF = Object.freeze({ packagingType: 'packagingType', country: 'country', recycledContentPct: 'recycledContentPct', recycledContentBasis: 'recycledContentBasis' });

/**
 * @param {object} payload  a catalogue document
 * @param {{ sources?: WeakMap<object, {file: string, line: number}> | null }} [options]
 * @returns {{ row: number|null, source: string|null, column: string, code: 'FIELD_REMOVED', message: string }[]}
 */
export function removedFieldErrors(payload, { sources = null } = {}) {
  const errors = [];
  if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.packaging)) return errors;
  payload.packaging.forEach((row, index) => {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) return;
    const origin = sources?.get(row) ?? null;
    for (const [field, message] of Object.entries(REMOVED_PACKAGING_FIELDS)) {
      if (!Object.prototype.hasOwnProperty.call(row, field)) continue;
      errors.push({
        row: origin ? origin.line : index + 1,
        source: origin ? origin.file : `packaging[${index}]`,
        column: CSV_COLUMN_OF[field],
        code: 'FIELD_REMOVED',
        message,
      });
    }
  });
  return errors;
}

/** The catalogue document without the read-only `legacy` block of the exported rows (a copy; the input is not changed). */
export function withoutLegacyBlocks(payload) {
  if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.packaging)) return payload;
  return {
    ...payload,
    packaging: payload.packaging.map((row) => {
      if (row === null || typeof row !== 'object' || Array.isArray(row) || !Object.prototype.hasOwnProperty.call(row, 'legacy')) return row;
      const { legacy: _legacy, ...rest } = row;
      return rest;
    }),
  };
}
