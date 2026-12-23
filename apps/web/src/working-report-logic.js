// SPDX-License-Identifier: Apache-2.0
//
// The request of the working report and the way its download is made. Pure functions: the screen holds no logic of its own.

export const WORKING_REPORT_FORMATS = Object.freeze(['pdf', 'json', 'csv']);

// The body of `POST /v1/working-reports`: the filters of the results screen become lists; an empty filter is no filter.
export function workingReportRequest({ format, locale, packagingId = '', ruleId = '' }) {
  const body = { format: WORKING_REPORT_FORMATS.includes(format) ? format : 'pdf', locale };
  const packaging = String(packagingId).trim();
  const rule = String(ruleId).trim();
  if (packaging) body.packagingIds = [packaging];
  if (rule) body.ruleIds = [rule];
  return body;
}

export const workingReportFiltered = (filters) => Boolean(String(filters?.packagingId ?? '').trim() || String(filters?.ruleId ?? '').trim());

// The name the server gives the file; a fallback only when the header is absent, and it keeps the word INCOMPLETE.
export function workingReportFileName(header, format) {
  const named = /filename="?([^";]+)"?/iu.exec(String(header ?? ''))?.[1];
  return named || `working-report-INCOMPLETE.${WORKING_REPORT_FORMATS.includes(format) ? format : 'pdf'}`;
}

// The word of the failure for the screen: the API's own code, never its text.
export function workingReportFailureKey(code) {
  return code === 'WORKING_REPORT_TOO_LARGE' ? 'wrTooLarge' : 'wrFailed';
}
