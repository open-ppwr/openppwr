// SPDX-License-Identifier: Apache-2.0
//
// The computed views (`/v2/views/*`) and the impact of a rule package (`/v2/rule-packages/:id/impact`): which request a choice sends and which
// cells a row shows. The numbers come from the API; this module sums, divides and decides nothing. Every view is information only.

export const VIEW_SPECS = Object.freeze([
  { id: 'quantities', route: '/v2/views/quantities-by-operator-market-year', filters: ['operatorId', 'country', 'year'], columns: ['operatorId', 'countryCode', 'calendarYear', 'quantityUnit', 'totalQuantity', 'packagingCount', 'reason'] },
  { id: 'reuse', route: '/v2/views/reuse-units-by-operator-market-year', filters: ['operatorId', 'country', 'year'], columns: ['operatorId', 'countryCode', 'calendarYear', 'target', 'reusableInSystemUnits', 'otherUnits', 'totalUnits', 'packagingCount', 'reason'] },
  { id: 'recycled', route: '/v2/views/recycled-share-by-plant-year', filters: ['plantCode', 'year', 'q'], columns: ['plantCode', 'calendarYear', 'groups', 'undeterminedCount', 'excludedCount', 'complete', 'reason'] },
]);

export const viewSpec = (id) => VIEW_SPECS.find((item) => item.id === id) ?? VIEW_SPECS[0];

const FILTER_PATTERN = { year: /^\d{4}$/u, country: /^[A-Za-z]{2}$/u };

// The path of one page of a view. An empty or invalid filter is left out (the second value names what was left out); a cursor asks for the next page.
export function viewPath(id, filters = {}, { cursor = null, limit = 50 } = {}) {
  const spec = viewSpec(id);
  const query = [`limit=${limit}`];
  const ignored = [];
  for (const name of spec.filters) {
    const raw = String(filters[name] ?? '').trim();
    if (!raw) continue;
    const pattern = FILTER_PATTERN[name];
    if (pattern && !pattern.test(raw)) { ignored.push(name); continue; }
    query.push(`${name}=${encodeURIComponent(name === 'country' ? raw.toUpperCase() : raw)}`);
  }
  if (cursor) query.push(`cursor=${encodeURIComponent(cursor)}`);
  return { path: `${spec.route}?${query.join('&')}`, ignored };
}

// One cell as text. A missing value is a dash; the groups of the recycled share are listed as `category: percent`.
export function viewCell(name, value, row = {}) {
  if (name === 'groups') {
    return (Array.isArray(value) ? value : []).map((group) => `${group.category}: ${group.averagePercent === null || group.averagePercent === undefined ? '—' : `${group.averagePercent} %`} (${group.units})`).join(' · ') || '—';
  }
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  void row;
  return String(value);
}

export function impactPath(packageId, { version = '', cursor = null, limit = 100 } = {}) {
  const query = [`limit=${limit}`];
  if (version) query.push(`packageVersion=${encodeURIComponent(version)}`);
  if (cursor) query.push(`cursor=${encodeURIComponent(cursor)}`);
  return `/v2/rule-packages/${encodeURIComponent(packageId)}/impact?${query.join('&')}`;
}

// One line of the impact as a person reads it: the counts before and after per outcome, and the reason a rule could not be compared.
export function impactCounts(side) {
  if (!side || typeof side !== 'object') return null;
  return ['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE'].map((outcome) => [outcome, side[outcome] ?? 0]);
}
export const impactChanged = (item) => Boolean(item.subjectChange) || (item.comparison ? item.comparison.changed + item.comparison.onlyBefore + item.comparison.onlyAfter > 0 : false);
