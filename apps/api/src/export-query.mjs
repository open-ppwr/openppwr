// The query of an export request, read strictly: one value per field, bounds on every number. Shared by `GET /v2/exports`.

import { bulkError } from './bulk-csv.mjs';
import { EXPORT_PAGE_MAX } from './bulk-export-service.mjs';

// One query value, strictly: an array or an object (`limit[]=1`) is refused rather than read as absent.
function queryValue(query, name) {
  const raw = query?.[name];
  if (raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') throw bulkError('BULK_FORMAT_INVALID', `Field "${name}" must be a single value.`);
  return raw;
}

function wholeNumber(query, name, { min, max }) {
  const raw = queryValue(query, name);
  if (raw === null) return null;
  const value = /^[0-9]{1,9}$/u.test(raw) ? Number(raw) : NaN;
  if (!(value >= min && value <= max)) throw bulkError('BULK_FORMAT_INVALID', `Field "${name}" must be a whole number between ${min} and ${max}.`);
  return value;
}

export function readExportQuery(query) {
  const format = queryValue(query, 'format') ?? 'csv';
  if (!['csv', 'json'].includes(format)) throw bulkError('BULK_FORMAT_INVALID', 'Field "format" must be csv or json.');
  const limit = wholeNumber(query, 'limit', { min: 1, max: EXPORT_PAGE_MAX });
  const offset = wholeNumber(query, 'offset', { min: 0, max: 100_000_000 }) ?? 0;
  const supplierId = queryValue(query, 'supplierId');
  if (supplierId !== null && (supplierId.length > 128 || /\p{Cc}/u.test(supplierId))) throw bulkError('BULK_FORMAT_INVALID', 'Field "supplierId" is not valid.');
  return { format, limit, offset, supplierId };
}
