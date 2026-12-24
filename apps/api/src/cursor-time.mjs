// SPDX-License-Identifier: Apache-2.0
//
// The instant a page cursor carries. A database timestamp has microseconds and a JavaScript date has milliseconds, so a cursor made from the
// date of the last row names an instant a little before that row: in a list sorted newest first, the rows that share the last row's instant
// but sort after it are then compared against a smaller instant and skipped. A bulk write records one instant for all its rows, so the
// skipped rows are exactly the ones a page boundary tends to cut. The cursor takes the instant from the database as text, whole.

// SQL for `column` as the text of the cursor: ISO 8601 in UTC with microseconds.
export const cursorTimeSql = (column, alias = 'cursor_time') => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ${alias}`;

export const CURSOR_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/u;

// The instant of a cursor as it may be handed to the database: the shape above AND a day that exists. A date outside the calendar (month 13, 31 February,
// hour 25) has the shape, passes `Date.parse` in some engines and reaches `::timestamptz`, where it is an error of the database and so an answer 500; it is a
// cursor that is not valid, an answer 400. One reader for every list.
export function isCursorTime(value) {
  if (typeof value !== 'string' || !CURSOR_TIME_PATTERN.test(value)) return false;
  const [date, time] = value.slice(0, -1).split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute, second] = time.split('.')[0].split(':').map(Number);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return false;
  return day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}
