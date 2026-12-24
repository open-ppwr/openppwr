// SPDX-License-Identifier: Apache-2.0
//
// The request of the working report and the way its download is made. Pure functions: the screen holds no logic of its own.

export const WORKING_REPORT_FORMATS = Object.freeze(['pdf', 'json', 'csv']);

// The route of the report in a format: one route per format (`/v2/working-reports.pdf`, `.json`, `.csv`), a format the screen
// does not offer falls back to the PDF.
export function workingReportPath(format) {
  return `/v2/working-reports.${WORKING_REPORT_FORMATS.includes(format) ? format : 'pdf'}`;
}

// The body of the report route: the filters of the results screen become lists; an empty filter is no filter. The format is the
// route, not a field of the body. The report filters by packaging and rule only; the subject filters of the results table do not
// reach it (the API takes no subject there).
export const WORKING_REPORT_SUBJECT_KINDS = Object.freeze(['packaging', 'packaging_market']);

export function workingReportRequest({ locale, packagingId = '', ruleId = '', subjectKind = '', country = '' }) {
  const body = { locale };
  const packaging = String(packagingId).trim();
  const rule = String(ruleId).trim();
  if (packaging) body.packagingIds = [packaging];
  if (rule) body.ruleIds = [rule];
  // The report is made for packagings, so it takes the two kinds of subject that are about a packaging, and a country. A filter on
  // another kind (a producer, a plant) is not sent: the report would be narrowed to nothing, and the screen says it is not applied.
  if (WORKING_REPORT_SUBJECT_KINDS.includes(subjectKind)) body.subjectKinds = [subjectKind];
  const code = String(country).trim().toUpperCase();
  if (/^[A-Z]{2}$/u.test(code)) body.country = code;
  return body;
}

// True when the filters of the table narrow the report; a subject kind the report cannot take does not count.
export const workingReportFiltered = (filters) => Boolean(String(filters?.packagingId ?? '').trim() || String(filters?.ruleId ?? '').trim()
  || WORKING_REPORT_SUBJECT_KINDS.includes(filters?.subjectKind) || /^[A-Za-z]{2}$/u.test(String(filters?.country ?? '').trim()));

// The subject kind of a filter the report does not take, so the screen can say the report is wider than the table.
export const workingReportIgnoresKind = (filters) => Boolean(filters?.subjectKind) && !WORKING_REPORT_SUBJECT_KINDS.includes(filters.subjectKind);

// The name the server gives the file; a fallback only when the header is absent, and it keeps the word INCOMPLETE.
export function workingReportFileName(header, format) {
  const named = /filename="?([^";]+)"?/iu.exec(String(header ?? ''))?.[1];
  return named || `working-report-INCOMPLETE.${WORKING_REPORT_FORMATS.includes(format) ? format : 'pdf'}`;
}

// The word of the failure for the screen: the API's own code, never its text.
export function workingReportFailureKey(code) {
  return code === 'WORKING_REPORT_TOO_LARGE' ? 'wrTooLarge' : 'wrFailed';
}
