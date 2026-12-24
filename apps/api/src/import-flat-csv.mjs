// The catalogue CSV of `POST /v1/imports` (one row per packaging, the header of schema 1.0, 1.1 or 1.2, `#` comment lines allowed, the
// sample files of the repository included) read for the unified import of version 2 (`POST /v2/imports?kind=master-data`, media type
// text/csv). The syntax and the rows are read by the very reader of `/v1` (`parseImportPayload`), so a file that imported in 1.4.0 is
// read the same way; what version 2 changed is what is done with three columns it no longer keeps on the packaging:
//
//   packagingType      -> packagingLevel, and `reusable: true` for the type "reusable" (the type of version 1 mixed the two)
//   country            -> not stored on the packaging; the Member States are the register of markets (register:packaging-markets)
//   recycledContentPct -> not stored on the packaging; it is worked out from the bill of materials
//
// The first is translated. The other two are left out and reported as a warning with the count of rows that stated them, so a person
// sees what the file said and was not stored, instead of the whole file being refused (the answer for a JSON file that states them).
//
// Pure: no database.

import { csvFindingsOf, parseImportPayload } from './import-service.mjs';

const PACKAGING_LEVELS = new Set(['sales', 'grouped', 'transport', 'ecommerce']);
const NOT_STORED = Object.freeze({
  country: 'The country column is not stored on the packaging in version 2. Record the Member States where the packaging is made available in the register of markets (register:packaging-markets).',
  recycledContentPct: 'The recycled content column is not stored on the packaging in version 2. The share is worked out from the bill of materials; state it on the materials and components.',
});

/**
 * @param {Buffer|string} raw
 * @returns {{ payload: object, warnings: {code: string, column: string, rows: number, message: string}[], findings: {row: number, source: string, column: string|null, code: string, message: string}[] }}
 */
export function readFlatCatalogueCsv(raw) {
  const parsed = parseImportPayload(raw, 'text/csv');
  const counted = { country: 0, recycledContentPct: 0, packagingType: 0 };
  const findings = [];
  const packaging = parsed.packaging.map((row, index) => {
    for (const finding of csvFindingsOf(row)) {
      findings.push({ row: index + 1, source: `packaging[${index}]`, column: finding.field ?? null, code: finding.code, message: finding.code });
    }
    const { packagingType, country, recycledContentPct, ...rest } = row;
    const next = { ...rest };
    // Columns a header of version 2 carries (packagingLevel, reusable) state the fact itself and win over the translation of the retired type.
    const stated = { packagingLevel: rest.packagingLevel, reusable: rest.reusable };
    if (typeof packagingType === 'string' && packagingType !== '') {
      counted.packagingType += 1;
      if (packagingType === 'reusable') next.reusable = true;
      else if (PACKAGING_LEVELS.has(packagingType)) next.packagingLevel = packagingType;
      else findings.push({ row: index + 1, source: `packaging[${index}]`, column: 'packagingType', code: 'PACKAGING_TYPE_INVALID', message: 'The packaging type is not one of sales, grouped, transport, ecommerce or reusable.' });
    }
    for (const [key, value] of Object.entries(stated)) if (value !== undefined) next[key] = value;
    if (typeof country === 'string' && country !== '') counted.country += 1;
    if (recycledContentPct !== null && recycledContentPct !== undefined && !Number.isNaN(recycledContentPct)) counted.recycledContentPct += 1;
    return next;
  });
  const warnings = Object.entries(NOT_STORED)
    .filter(([column]) => counted[column] > 0)
    .map(([column, message]) => ({ code: 'COLUMN_NOT_STORED', column, rows: counted[column], message }));
  return { payload: { ...parsed, packaging }, warnings, findings };
}
