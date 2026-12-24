// The one set of limits of every file import, and the one counting of the rows of a catalogue document.
//
// Before this module the same numbers were written in five places (the bulk register import, the master data import, the
// catalogue import, the quantity import and the body limit of the master data route). A limit that lives in five places is
// raised in four of them. They now read from here:
//
//   * `bulk-csv.mjs` derives `BULK_LIMITS` (register files, master data CSV files, the catalogue import) from `IMPORT_LIMITS`;
//   * `import-unified-service.mjs` (`POST /v2/imports`) reads `IMPORT_LIMITS` directly;
//   * `epr-service.mjs` still declares `IMPORT_LIMITS` for the quantity import of `/v1`; a test
//     (`test/import-unified.test.mjs`) fails if that copy differs from this one, so the two cannot drift apart unseen.
//
// Pure: no database, no HTTP.

export const MIB = 1024 * 1024;

export const IMPORT_LIMITS = Object.freeze({
  // Rows of a CSV file; rows of each list of a catalogue document; and, for a catalogue document, the lines carried inside
  // the rows (bill of materials lines, composition entries) counted together.
  maxRows: 5000,
  // A CSV file.
  csvMaxBytes: 2 * MIB,
  // A catalogue document (JSON), the size the master data route has always accepted.
  jsonMaxBytes: 12 * MIB,
  // Errors listed in the report of one run of `/v2`. The runs of `/v1` list 200.
  maxReportedErrors: 500,
  legacyMaxReportedErrors: 200,
});

// The body limit string the raw body parser needs: the largest of the limits above, so that one route can take any kind and
// the per-kind limit is then applied to the bytes received.
export const IMPORT_BODY_LIMIT = `${Math.max(IMPORT_LIMITS.csvMaxBytes, IMPORT_LIMITS.jsonMaxBytes) / MIB}mb`;

const CATALOGUE_LISTS = Object.freeze(['suppliers', 'materials', 'components', 'packaging']);

/**
 * The rows of a catalogue document: each list, and the lines nested inside the rows, in total.
 * @returns {{ lists: Record<string, number>, nested: number }}
 */
export function countCatalogueRows(payload) {
  const lists = {};
  let nested = 0;
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return { lists, nested };
  for (const key of CATALOGUE_LISTS) {
    const list = payload[key];
    if (!Array.isArray(list)) continue;
    lists[key] = list.length;
    for (const row of list) {
      if (row === null || typeof row !== 'object') continue;
      for (const value of Object.values(row)) {
        if (Array.isArray(value)) nested += value.length;
        else if (value !== null && typeof value === 'object') for (const inner of Object.values(value)) if (Array.isArray(inner)) nested += inner.length;
      }
    }
  }
  return { lists, nested };
}

/**
 * Refuses a catalogue document with too many rows, before any work that is costly in the number of lines. The refusal is a 413.
 * The nested lines are checked row by row so that a document is refused as soon as the total is passed.
 */
export function assertCatalogueRowLimits(payload, { maxRows = IMPORT_LIMITS.maxRows, code = 'MASTER_DATA_TOO_MANY_ROWS' } = {}) {
  const tooMany = (message) => Object.assign(new Error(message), { code, status: 413 });
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return;
  let nested = 0;
  for (const key of CATALOGUE_LISTS) {
    const list = payload[key];
    if (!Array.isArray(list)) continue;
    if (list.length > maxRows) throw tooMany(`Field "${key}" has more than ${maxRows} rows.`);
    for (const row of list) {
      if (row === null || typeof row !== 'object') continue;
      for (const value of Object.values(row)) {
        if (Array.isArray(value)) nested += value.length;
        else if (value !== null && typeof value === 'object') for (const inner of Object.values(value)) if (Array.isArray(inner)) nested += inner.length;
      }
      if (nested > maxRows) throw tooMany(`The records carry more than ${maxRows} nested lines (bill of materials lines) in total.`);
    }
  }
}
