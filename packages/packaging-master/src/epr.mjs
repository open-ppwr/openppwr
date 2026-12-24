// SPDX-License-Identifier: Apache-2.0
//
// Extended producer responsibility (EPR) reporting arithmetic: pure functions, no I/O, no database.
//
// Regulation (EU) 2025/40, official English text from the Publications Office:
//
//   Article 3(1), point (15)  'producer' - a manufacturer, importer or distributor to whom one of points (a) to (e) applies
//                             (the Member State of first making available, direct sales to end users, unpacking).
//   Article 44(7)             "by 1 June for each full preceding calendar year" - Annex IX Part B point 1: quantities BY
//                             WEIGHT of the packaging categories of Table 1 of Annex II.
//   Article 44(8)             a quantity of packaging of "less than 10 tonnes during one calendar year" in the Member State:
//                             Annex IX Part B point 2, Table 1 - seven materials (glass, plastic, paper/cardboard, ferrous
//                             metal, aluminium, wood, other). A Member State may set a lower threshold for a calendar year.
//   Article 44(14)            the implementing act that fixes the format of registration and reporting. NOT ADOPTED as of
//                             2026-12-22. Everything this file produces is therefore a WORKING FORMAT of this product, and
//                             national registers and deadlines remain separate.
//   Article 29(13)            "not more than 1 000 kg of packaging available on the territory of a Member State" - one of
//                             the two conditions of an exemption from the re-use targets; the other is micro-enterprise status.
//   Article 45(3)             a producer under 3(1)(15)(c) or (d) appoints an authorised representative for EPR in each other
//                             Member State. A regulation suspending this for EU producers under one tonne is adopted but
//                             NOT PUBLISHED in the Official Journal (2026-12-22): it is not coded here as in force.
//   Article 55(1)             information for end users, points (a) to (f); point (d) from 12 August 2028 or the application
//                             of the relevant provision of Article 12, whichever is the latest.
//
// What this file guarantees:
//
//   * Exact decimal arithmetic. Masses are summed as integers (BigInt); the only rounding is the half-up rounding of an
//     aggregate when it is written out, to the milligram (kg with 6 decimals, t with 9 decimals - the same digits).
//   * Missing is never zero. A packaging without an approved bill of materials, a line without a mass, a volume line (this
//     model holds no density) and a material family this file cannot place in Annex IX are reported as an UNRESOLVED item
//     with a named reason, and they never add zero to a total.
//   * The thresholds of Article 44(8) and 29(13) are information: true, false or null (not determinable), never a verdict.

import { computeEprAuthorisationInputs } from './obligation-records.mjs';

// ---------------------------------------------------------------------------------------------------
// Closed vocabularies

export const EPR_WORKING_FORMAT = 'openppwr-epr-working-format-1';
export const EPR_NOTICE = Object.freeze({
  en: 'Working format of OpenPPWR. The implementing act of Article 44(14) of Regulation (EU) 2025/40 is not adopted; national registers, formats and deadlines remain separate. Not a declaration of compliance.',
  pl: 'Format roboczy OpenPPWR. Akt wykonawczy z art. 44 ust. 14 rozporządzenia (UE) 2025/40 nie został przyjęty; krajowe rejestry, formaty i terminy pozostają odrębne. Nie jest deklaracją zgodności.',
  de: 'Arbeitsformat von OpenPPWR. Der Durchführungsrechtsakt nach Artikel 44 Absatz 14 der Verordnung (EU) 2025/40 ist nicht erlassen; nationale Register, Formate und Fristen bleiben davon getrennt. Keine Konformitätserklärung. REQUIRES HUMAN DE REGULATORY REVIEW.',
});

// Annex IX, Part B, point 2, Table 1: the seven materials.
export const ANNEX_IX_MATERIALS = Object.freeze(['glass', 'plastic', 'paper_cardboard', 'ferrous_metal', 'aluminium', 'wood', 'other']);

// Annex II, Table 1: the 22 categories (number, predominant material, packaging type). The words are the Annex's.
export const ANNEX_II_CATEGORIES = Object.freeze([
  [1, 'Glass', 'Glass and composite packaging, of which the majority is glass'],
  [2, 'Paper/cardboard', 'Paper/cardboard packaging'],
  [3, 'Paper/cardboard', 'Composite packaging of which the majority is paper/cardboard'],
  [4, 'Metal', 'Steel and composite packaging of which the majority is steel'],
  [5, 'Metal', 'Aluminium and composite packaging of which the majority is aluminium - rigid'],
  [6, 'Metal', 'Aluminium and composite packaging of which the majority is aluminium - semi-rigid and flexible'],
  [7, 'Plastic', 'PET - rigid (bottles and flasks)'],
  [8, 'Plastic', 'PET - rigid (formats other than bottles and flasks)'],
  [9, 'Plastic', 'PET - flexible'],
  [10, 'Plastic', 'PE - rigid'],
  [11, 'Plastic', 'PE - flexible'],
  [12, 'Plastic', 'PP - rigid'],
  [13, 'Plastic', 'PP - flexible'],
  [14, 'Plastic', 'HDPE and PP - rigid'],
  [15, 'Plastic', 'PS and XPS - rigid'],
  [16, 'Plastic', 'EPS - rigid'],
  [17, 'Plastic', 'Other rigid plastics including multi-materials - rigid'],
  [18, 'Plastic', 'Other flexible plastics including multi-materials - flexible'],
  [19, 'Plastic', 'Biodegradable plastics - rigid and flexible'],
  [20, 'Wood, cork', 'Wooden packaging, including cork'],
  [21, 'Textile', 'Natural and synthetic textile fibres'],
  [22, 'Ceramics or porcelain stoneware', 'Clay, stone'],
].map(([number, material, packagingType]) => Object.freeze({ number, material, packagingType })));

export const ANNEX_II_CATEGORY_NUMBERS = Object.freeze(ANNEX_II_CATEGORIES.map((category) => category.number));

export const EPR_THRESHOLDS = Object.freeze({
  // Article 44(8): "less than 10 tonnes". A Member State may set a lower maximum for a specific calendar year.
  art44_8_tonnes: 10,
  // Article 29(13)(a): "not more than 1 000 kg". Condition (b), micro-enterprise status, is a separate fact.
  art29_13_kg: 1000,
});

export const UNRESOLVED_REASONS = Object.freeze([
  'bom_not_approved',
  'bom_has_no_lines',
  'line_unit_not_stated',
  'line_mass_missing',
  'volume_line_without_density',
  'material_family_unmapped',
  'material_family_conflict',
  'packaging_mass_not_positive',
  'quantity_not_a_number',
]);

// ---------------------------------------------------------------------------------------------------
// Exact decimals

const TEN = 10n;
export const pow10 = (n) => TEN ** BigInt(n);

// A decimal given as a string ("12.345") or a finite number becomes an integer scaled by 10^scale. More decimals than
// the scale is refused rather than truncated: truncation would change a number silently.
export function parseDecimal(value, scale) {
  if (value === null || value === undefined || value === '') return null;
  let text;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = value.toFixed(scale);
  } else if (typeof value === 'bigint') {
    return value * pow10(scale);
  } else {
    text = String(value).trim();
  }
  const match = /^(-)?(\d+)(?:\.(\d+))?$/u.exec(text);
  if (!match) return null;
  const fraction = match[3] ?? '';
  if (fraction.length > scale && /[1-9]/u.test(fraction.slice(scale))) return null;
  const digits = `${match[2]}${fraction.slice(0, scale).padEnd(scale, '0')}`;
  const magnitude = BigInt(digits);
  return match[1] ? -magnitude : magnitude;
}

// Half-up division of non-negative integers.
function divideRoundHalfUp(numerator, denominator) {
  return (numerator * 2n + denominator) / (denominator * 2n);
}

// Mass kept as grams x 10^15 (an integer). Output: milligrams, rounded half up, as kg (6 decimals) and t (9 decimals).
const GRAM_SCALE = 15;
export function formatMass(gramsScaled) {
  if (gramsScaled === null || gramsScaled === undefined) return { kg: null, t: null };
  const milligrams = divideRoundHalfUp(gramsScaled, pow10(GRAM_SCALE - 3));
  const kgInteger = milligrams / 1_000_000n;
  const kgFraction = String(milligrams % 1_000_000n).padStart(6, '0');
  const tInteger = milligrams / 1_000_000_000n;
  const tFraction = String(milligrams % 1_000_000_000n).padStart(9, '0');
  return { kg: `${kgInteger}.${kgFraction}`, t: `${tInteger}.${tFraction}` };
}

// ---------------------------------------------------------------------------------------------------
// Materials: the free-text `materials.family` placed in the seven materials of Annex IX Part B Table 1

const FAMILY_TO_MATERIAL = Object.freeze({
  glass: 'glass',
  plastic: 'plastic', plastics: 'plastic',
  paper: 'paper_cardboard', cardboard: 'paper_cardboard', paperboard: 'paper_cardboard', paper_cardboard: 'paper_cardboard', board: 'paper_cardboard',
  steel: 'ferrous_metal', tinplate: 'ferrous_metal', iron: 'ferrous_metal', ferrous_metal: 'ferrous_metal',
  aluminium: 'aluminium', aluminum: 'aluminium',
  wood: 'wood',
  // The seven materials end in "Other"; these are named so that "other" is a statement and not a guess.
  other: 'other', textile: 'other', ceramic: 'other', ceramics: 'other', porcelain: 'other', cork: 'other', rubber: 'other',
});

const normaliseFamily = (family) => String(family ?? '').trim().toLowerCase().replace(/[\s\-/]+/gu, '_');

// Returns { material, reason }: exactly one is non-null. A family this table does not name is NOT placed in "other":
// "metal" may be steel or aluminium and "composite" must be split by material (Article 53(4) rule), so they are unresolved.
export function mapMaterialFamily(family, isPlastic = null) {
  const mapped = FAMILY_TO_MATERIAL[normaliseFamily(family)] ?? null;
  if (isPlastic === true) {
    if (mapped !== null && mapped !== 'plastic') return { material: null, reason: 'material_family_conflict' };
    return { material: 'plastic', reason: null };
  }
  if (isPlastic === false && mapped === 'plastic') return { material: null, reason: 'material_family_conflict' };
  if (mapped === null) return { material: null, reason: 'material_family_unmapped' };
  return { material: mapped, reason: null };
}

// ---------------------------------------------------------------------------------------------------
// The mass of one packaging unit from the approved bill of materials

// `lines`: [{ componentId, quantityKind: 'count'|'mass'|'volume'|null, quantityBase, componentMassG, materialFamily, isPlastic }]
// or null when the packaging has no approved bill of materials. Mirrors `computeMassBalance` (index.mjs): a count line is
// quantityBase x the component mass per piece, a mass line is the quantity itself in grams, a volume line has no mass.
// Result lines carry `massGs` (grams x 10^12) or null with a reason, and the material or a reason.
export function computeUnitComposition(lines) {
  if (lines === null || lines === undefined) return { lines: [], unitMassGs: null, reason: 'bom_not_approved' };
  if (!Array.isArray(lines) || lines.length === 0) return { lines: [], unitMassGs: null, reason: 'bom_has_no_lines' };
  const out = [];
  let complete = true;
  let total = 0n;
  for (const line of lines) {
    const componentId = line?.componentId ?? null;
    const kind = line?.quantityKind ?? null;
    const base = parseDecimal(line?.quantityBase ?? null, 6);
    const componentMass = parseDecimal(line?.componentMassG ?? null, 6);
    const material = mapMaterialFamily(line?.materialFamily, line?.isPlastic ?? null);
    let massGs = null;
    let massReason = null;
    if (kind === 'mass' && base !== null && base > 0n) massGs = base * pow10(6);
    else if (kind === 'count' && base !== null && base > 0n && componentMass !== null && componentMass > 0n) massGs = base * componentMass;
    else if (kind === 'volume') massReason = 'volume_line_without_density';
    else if (kind === null || base === null) massReason = 'line_unit_not_stated';
    else massReason = 'line_mass_missing';
    if (massGs === null) complete = false; else total += massGs;
    out.push({ componentId, massGs, massReason, material: material.material, materialReason: material.reason });
  }
  return { lines: out, unitMassGs: complete ? total : null, reason: complete ? null : (out.find((line) => line.massReason)?.massReason ?? 'line_mass_missing') };
}

// The masses a quantity row contributes, line by line. Returns { resolved: [{ material, componentId, gs }], unresolved:
// [{ componentId, reason, knownGs }] }. `quantityScaled` is the quantity x 10^3.
//   piece: every unit weighs the sum of the lines; a line without a mass is unresolved for the whole quantity.
//   kg:    the quantity is a mass already; it is split by the shares of the lines, which needs every line mass.
export function distributeQuantity({ quantityScaled, unit, composition }) {
  const resolved = [];
  const unresolved = [];
  if (composition.lines.length === 0) {
    unresolved.push({ componentId: null, reason: composition.reason, knownGs: null });
    return { resolved, unresolved };
  }
  if (unit === 'piece') {
    for (const line of composition.lines) {
      if (line.massGs === null) { unresolved.push({ componentId: line.componentId, reason: line.massReason, knownGs: null }); continue; }
      const gs = quantityScaled * line.massGs; // grams x 10^(3+12)
      if (line.material === null) unresolved.push({ componentId: line.componentId, reason: line.materialReason, knownGs: gs });
      else resolved.push({ material: line.material, componentId: line.componentId, gs });
    }
    return { resolved, unresolved };
  }
  // unit === 'kg'
  if (composition.unitMassGs === null || composition.unitMassGs <= 0n) {
    unresolved.push({ componentId: null, reason: composition.unitMassGs === null ? composition.reason : 'packaging_mass_not_positive', knownGs: null });
    return { resolved, unresolved };
  }
  const totalGs = quantityScaled * pow10(15); // kg x 10^3 == g x 10^3 x 10^... : g = kg x 1000, so g x 10^15 = (q/10^3) x 1000 x 10^15 = q x 10^15
  for (const line of composition.lines) {
    const gs = divideRoundHalfUp(totalGs * line.massGs, composition.unitMassGs);
    if (line.material === null) unresolved.push({ componentId: line.componentId, reason: line.materialReason, knownGs: gs });
    else resolved.push({ material: line.material, componentId: line.componentId, gs });
  }
  return { resolved, unresolved };
}

// ---------------------------------------------------------------------------------------------------
// Dates and periods

const isoDay = (value) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10));
const dayNumber = (iso) => Math.floor(Date.parse(`${iso}T00:00:00.000Z`) / 86_400_000);

export function periodsOverlap(a, b) {
  return isoDay(a.periodStart) <= isoDay(b.periodEnd) && isoDay(b.periodStart) <= isoDay(a.periodEnd);
}

// Days of `year` covered by the union of the periods (inclusive on both ends).
export function coveredDays(periods, year) {
  const first = dayNumber(`${year}-01-01`);
  const last = dayNumber(`${year}-12-31`);
  const spans = periods
    .map((period) => [Math.max(dayNumber(isoDay(period.periodStart)), first), Math.min(dayNumber(isoDay(period.periodEnd)), last)])
    .filter(([from, to]) => from <= to)
    .sort((x, y) => x[0] - y[0]);
  let days = 0;
  let cursor = null;
  for (const [from, to] of spans) {
    const start = cursor === null ? from : Math.max(from, cursor + 1);
    if (to >= start) days += to - start + 1;
    cursor = cursor === null ? to : Math.max(cursor, to);
  }
  return { coveredDays: days, daysInYear: last - first + 1 };
}

// ---------------------------------------------------------------------------------------------------
// The annual statement

// quantities: standing rows [{ id, packagingId, countryCode, periodStart, periodEnd, quantity, quantityUnit, source }]
// packaging:  { [packagingId]: { lines: [...]|null, annexIICategory: number|null, bomUndetermined?: boolean } }
//              `bomUndetermined`: the bill of materials of the period cannot be told (none existed by the end of the period, or the
//              composition changed within it), so the mass is an open item and not the mass of some other version
// marketed:    [{ countryCode, packagingId }] packaging on a market in the year; one with no quantity row in the year is listed as open
//              (reason `no_quantity_recorded_for_year`), because a year without a quantity is not a year without packaging
// year:       the calendar year; only rows whose period lies in it are used (a period never crosses a year, migration 067).
// countryCode: optional filter.
export function computeAnnualStatement({ year, countryCode = null, quantities = [], packaging = {}, marketed = [] } = {}) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw Object.assign(new Error('year must be a whole number between 2000 and 2100.'), { code: 'EPR_YEAR_INVALID' });
  const rows = quantities
    .filter((row) => isoDay(row.periodStart).startsWith(`${year}-`) && (countryCode === null || row.countryCode === countryCode))
    .sort((a, b) => (a.countryCode + isoDay(a.periodStart) + a.packagingId + a.id).localeCompare(b.countryCode + isoDay(b.periodStart) + b.packagingId + b.id));
  const cells = new Map(); // country|material|category -> { gs, rows:Set }
  const unresolved = [];
  const compositions = new Map();
  const byPair = new Map(); // country|packaging -> periods
  let includesEstimates = false;
  for (const row of rows) {
    const info = packaging[row.packagingId] ?? { lines: null, annexIICategory: null };
    if (!compositions.has(row.packagingId)) compositions.set(row.packagingId, info.bomUndetermined === true ? { lines: [], unitMassGs: null, reason: 'bom_for_period_not_determined' } : computeUnitComposition(info.lines ?? null));
    const composition = compositions.get(row.packagingId);
    const quantityScaled = parseDecimal(row.quantity, 3);
    const pairKey = `${row.countryCode}|${row.packagingId}`;
    if (!byPair.has(pairKey)) byPair.set(pairKey, []);
    byPair.get(pairKey).push(row);
    if (row.source === 'estimate') includesEstimates = true;
    if (quantityScaled === null) {
      unresolved.push({ countryCode: row.countryCode, packagingId: row.packagingId, quantityId: row.id, componentId: null, reason: 'quantity_not_a_number', knownMassKg: null, knownMassT: null });
      continue;
    }
    if (quantityScaled === 0n) continue; // a recorded zero adds nothing and is not unresolved
    const { resolved, unresolved: open } = distributeQuantity({ quantityScaled, unit: row.quantityUnit, composition });
    const category = info.annexIICategory ?? null;
    for (const item of resolved) {
      const key = `${row.countryCode}|${item.material}|${category ?? ''}`;
      const cell = cells.get(key) ?? { countryCode: row.countryCode, materialGroup: item.material, annexIICategory: category, gs: 0n, quantityRows: new Set() };
      cell.gs += item.gs;
      cell.quantityRows.add(row.id);
      cells.set(key, cell);
    }
    for (const item of open) {
      unresolved.push({ countryCode: row.countryCode, packagingId: row.packagingId, quantityId: row.id, componentId: item.componentId, reason: item.reason, knownMassKg: item.knownGs === null ? null : formatMass(item.knownGs).kg, knownMassT: item.knownGs === null ? null : formatMass(item.knownGs).t });
    }
  }

  for (const item of marketed) {
    if (countryCode !== null && item.countryCode !== countryCode) continue;
    if (byPair.has(`${item.countryCode}|${item.packagingId}`)) continue;
    unresolved.push({ countryCode: item.countryCode, packagingId: item.packagingId, quantityId: null, componentId: null, reason: 'no_quantity_recorded_for_year', knownMassKg: null, knownMassT: null });
  }

  const ordered = [...cells.values()].sort((a, b) => (a.countryCode + a.materialGroup + String(a.annexIICategory ?? 'zz').padStart(3, '0')).localeCompare(b.countryCode + b.materialGroup + String(b.annexIICategory ?? 'zz').padStart(3, '0')));
  const rowsOut = ordered.map((cell) => ({ countryCode: cell.countryCode, materialGroup: cell.materialGroup, annexIICategory: cell.annexIICategory, ...massPair(cell.gs), quantityRows: cell.quantityRows.size }));

  const sumBy = (keyOf, shape) => {
    const sums = new Map();
    for (const cell of ordered) {
      const key = keyOf(cell);
      const entry = sums.get(key) ?? { shape: shape(cell), gs: 0n };
      entry.gs += cell.gs;
      sums.set(key, entry);
    }
    return [...sums.values()].map((entry) => ({ ...entry.shape, ...massPair(entry.gs) }));
  };
  const byMaterial = sumBy((cell) => `${cell.countryCode}|${cell.materialGroup}`, (cell) => ({ countryCode: cell.countryCode, materialGroup: cell.materialGroup }));
  const byCategory = sumBy((cell) => `${cell.countryCode}|${cell.annexIICategory ?? ''}`, (cell) => ({ countryCode: cell.countryCode, annexIICategory: cell.annexIICategory }));
  const totals = new Map();
  for (const cell of ordered) totals.set(cell.countryCode, (totals.get(cell.countryCode) ?? 0n) + cell.gs);

  const coverage = [...byPair.entries()].map(([key, periods]) => {
    const [country, packagingId] = key.split('|');
    const days = coveredDays(periods, year);
    return { countryCode: country, packagingId, ...days, fullYear: days.coveredDays === days.daysInYear };
  });

  const countries = [...new Set([...rows.map((row) => row.countryCode), ...unresolved.map((item) => item.countryCode)])].sort();
  const indicators = countries.map((country) => {
    const resolvedGs = totals.get(country) ?? 0n;
    const open = unresolved.filter((item) => item.countryCode === country);
    const gaps = coverage.filter((item) => item.countryCode === country && !item.fullYear);
    const knownOpenGs = open.reduce((sum, item) => sum + (item.knownMassKg === null ? 0n : (parseDecimal(item.knownMassKg, 6) ?? 0n) * pow10(GRAM_SCALE - 3)), 0n);
    // A lower bound for the country: what is resolved plus what is known of the unresolved items.
    const lowerBoundGs = resolvedGs + knownOpenGs;
    return indicatorsFor({ countryCode: country, lowerBoundGs, hasUnresolved: open.length > 0, hasCoverageGap: gaps.length > 0 });
  });

  return {
    format: EPR_WORKING_FORMAT,
    notice: { ...EPR_NOTICE },
    year,
    countryCode,
    rows: rowsOut,
    byMaterial,
    byCategory,
    totalsByCountry: [...totals.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([country, gs]) => ({ countryCode: country, ...massPair(gs) })),
    unresolved,
    coverage,
    includesEstimates,
    indicators,
    quantityRowsUsed: rows.length,
    // A year with no quantity at all is not complete: nothing was recorded, which says nothing about what was made available.
    complete: rows.length > 0 && unresolved.length === 0 && coverage.every((item) => item.fullYear),
    noQuantityRecorded: rows.length === 0,
  };
}

function massPair(gs) {
  const { kg, t } = formatMass(gs);
  return { massKg: kg, massT: t };
}

// Information, not a verdict. `lowerBoundGs` is a floor of the real mass: unresolved items can only add to it.
function indicatorsFor({ countryCode, lowerBoundGs, hasUnresolved, hasCoverageGap }) {
  const tenTonnesGs = BigInt(EPR_THRESHOLDS.art44_8_tonnes) * 1_000_000n * pow10(GRAM_SCALE);
  const thousandKgGs = BigInt(EPR_THRESHOLDS.art29_13_kg) * 1_000n * pow10(GRAM_SCALE);
  const undetermined = hasUnresolved ? 'unresolved_masses_present' : (hasCoverageGap ? 'period_not_fully_covered' : null);
  // Article 44(8): "less than 10 tonnes" - strict. Article 29(13)(a): "not more than 1 000 kg" - inclusive.
  const below = (limitGs, inclusive) => {
    const over = inclusive ? lowerBoundGs > limitGs : lowerBoundGs >= limitGs;
    if (over) return { value: false, reason: null };
    if (undetermined !== null) return { value: null, reason: undetermined };
    return { value: true, reason: null };
  };
  const art44 = below(tenTonnesGs, false);
  const art29 = below(thousandKgGs, true);
  return {
    countryCode,
    resolvedLowerBoundKg: formatMass(lowerBoundGs).kg,
    art44_8_lessThanTenTonnes: art44.value,
    art44_8_reason: art44.reason,
    art29_13_atMostOneThousandKg: art29.value,
    art29_13_reason: art29.reason,
    scope: 'recorded_quantities_of_the_request_only',
  };
}

// ---------------------------------------------------------------------------------------------------
// CSV (RFC 4180) with protection against spreadsheet formulas

const FORMULA_START = /^[=+\-@\t\r]/u;
// A field that holds a comma, a semicolon (the separator of a spreadsheet set to a Polish or German locale), a tab, a quote or a line
// break is always quoted: unquoted, `x;=SUM(1)` is two cells there and the second one is a formula.
const NEEDS_QUOTES = /[",;\t\r\n]/u;

// The one place a CSV field is quoted. Every writer of this repository (this module, the exchange export, the correction file of the
// web application) follows this rule.
export function quoteCsvField(text) {
  return NEEDS_QUOTES.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
}

// A cell that a spreadsheet would read as a formula gets a leading apostrophe, so that opening the file never executes
// text an operator typed. `numeric` columns carry only a number this module wrote and are left as they are.
export function csvCell(value, { numeric = false } = {}) {
  if (value === null || value === undefined) return '';
  let text = typeof value === 'boolean' ? (value ? 'true' : 'false') : String(value);
  if (!(numeric && /^\d+(\.\d+)?$/u.test(text)) && FORMULA_START.test(text)) text = `'${text}`;
  return quoteCsvField(text);
}

// columns: [{ key, header, numeric? }]. Records end in CRLF, including the last one.
export function toCsv(columns, rows) {
  const lines = [columns.map((column) => csvCell(column.header)).join(',')];
  for (const row of rows) lines.push(columns.map((column) => csvCell(row[column.key], { numeric: column.numeric === true })).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

// Strict RFC 4180 reader. Returns { records: [{ line, fields }], errors: [{ line, code }] } and never throws on content.
// Accepted: a leading BOM, CRLF or LF, quoted fields with embedded commas, quotes ("") and line breaks. Refused: an
// unterminated quote, text after a closing quote, a quote inside an unquoted field. `line` is the 1-based record number.
export function parseCsv(text, { maxRecords = 10_001, maxFieldLength = 4_000 } = {}) {
  const source = String(text ?? '').replace(/^\uFEFF/u, '');
  const records = [];
  const errors = [];
  let fields = [];
  let field = '';
  let inQuotes = false;
  let afterQuote = false;
  let fieldStarted = false;
  let line = 1;
  let recordLine = 1;
  const endField = () => { fields.push(field); field = ''; fieldStarted = false; afterQuote = false; };
  const endRecord = () => {
    endField();
    const blank = fields.length === 1 && fields[0] === '';
    if (!blank) records.push({ line: recordLine, fields });
    fields = [];
  };
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (field.length > maxFieldLength) { errors.push({ line: recordLine, code: 'CSV_FIELD_TOO_LONG' }); return { records, errors }; }
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1; } else { inQuotes = false; afterQuote = true; }
      } else {
        if (char === '\n') line += 1;
        field += char;
      }
      continue;
    }
    if (char === ',') { endField(); continue; }
    if (char === '\r' && source[index + 1] === '\n') continue;
    if (char === '\n' || char === '\r') { endRecord(); line += 1; recordLine = line; if (records.length > maxRecords) { errors.push({ line: recordLine, code: 'CSV_TOO_MANY_RECORDS' }); return { records, errors }; } continue; }
    if (afterQuote) { errors.push({ line: recordLine, code: 'CSV_TEXT_AFTER_QUOTE' }); afterQuote = false; }
    if (char === '"') {
      if (fieldStarted) { errors.push({ line: recordLine, code: 'CSV_QUOTE_IN_UNQUOTED_FIELD' }); field += char; continue; }
      inQuotes = true; fieldStarted = true; continue;
    }
    fieldStarted = true;
    field += char;
  }
  if (inQuotes) { errors.push({ line: recordLine, code: 'CSV_UNTERMINATED_QUOTE' }); return { records, errors }; }
  if (fieldStarted || field !== '' || fields.length > 0) endRecord();
  if (records.length > maxRecords) errors.push({ line: recordLine, code: 'CSV_TOO_MANY_RECORDS' });
  return { records, errors };
}

// ---------------------------------------------------------------------------------------------------
// The annual statement as CSV rows

export const STATEMENT_CSV_COLUMNS = Object.freeze([
  { key: 'format', header: 'format' },
  { key: 'year', header: 'year', numeric: true },
  { key: 'countryCode', header: 'country_code' },
  { key: 'recordType', header: 'record_type' },
  { key: 'materialGroup', header: 'material_group' },
  { key: 'annexIICategory', header: 'annex_ii_category', numeric: true },
  { key: 'massKg', header: 'mass_kg', numeric: true },
  { key: 'massT', header: 'mass_t', numeric: true },
  { key: 'packagingId', header: 'packaging_id' },
  { key: 'reason', header: 'reason' },
]);

export function statementToCsvRows(statement) {
  const base = { format: statement.format, year: statement.year };
  const out = [];
  for (const row of statement.rows) out.push({ ...base, countryCode: row.countryCode, recordType: 'mass', materialGroup: row.materialGroup, annexIICategory: row.annexIICategory, massKg: row.massKg, massT: row.massT });
  for (const row of statement.totalsByCountry) out.push({ ...base, countryCode: row.countryCode, recordType: 'country_total_resolved', massKg: row.massKg, massT: row.massT });
  for (const item of statement.unresolved) {
    out.push({ ...base, countryCode: item.countryCode, recordType: 'unresolved', massKg: item.knownMassKg, massT: item.knownMassT, packagingId: item.packagingId, reason: item.reason });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The inputs of the draft rules (docs/examples/ppwr-k1-rule-package.json (PPWR-EPR-* rules))
//
// Every value is a number, a boolean or null. null means "cannot be determined from what is recorded" and a rule that reads
// it becomes UNKNOWN naming the input; `reasons` explains each null in words a person can act on. None of the three rules
// can produce FAIL from an absent record: FAIL needs a recorded fact (end-user information recorded as not provided).
//
//   markets:     standing rows { countryCode, marketRole: 'first_market'|'subsequent_market'|null, withdrawnOn }
//   references:  standing EPR references { countryCode, producerOperatorId, registrationReference }
//   statuses:    standing producer EPR statuses { operatorId, countryCode, basis, registrationNumber, fulfilmentMode,
//                proAgreementValidFrom, proAgreementValidTo }
//   mandates:    standing EPR mandates { representedOperatorId, representativeOperatorId, countryCode, validFrom, validTo }
//   endUserInfo: standing rows { operatorId, countryCode, item, state }
//   at:          the date of the assessment

export const END_USER_ITEMS = Object.freeze([
  'art_55_1_a_prevention_role', 'art_55_1_b_reuse_arrangements', 'art_55_1_c_separate_collection',
  'art_55_1_d_label_meaning', 'art_55_1_e_discarding_impact', 'art_55_1_f_compostable_packaging',
]);
// Point (f) concerns compostable packaging only, and whether a packaging is compostable is not known here, so it is never
// required for completeness; a recorded "not provided" for it still counts. Point (d) applies from 12 August 2028 at the
// earliest (Article 55(1), second subparagraph).
export const END_USER_ITEM_D_FROM = '2028-08-12';
export const REPRESENTATIVE_BASES = Object.freeze(['art_3_1_15_c', 'art_3_1_15_d']);

const inPeriod = (from, to, day) => (from === null || from === undefined || isoDay(from) <= day) && (to === null || to === undefined || day <= isoDay(to));

// `compostable` (true, false or null): whether the packaging is compostable plastic packaging, from the statement of the operator in the
// register of exemption facts (ground art_7_4_e_compostable_plastic, read by `computeCompostable` in derogations.mjs). Point (f) of Article 55(1)
// concerns compostable packaging only: true = it is required, false = it does not apply, null = not recorded, and then point (f) is open: a recorded
// "provided" is accepted, anything else is UNKNOWN (reason compostability_not_recorded), never a pass.
export function computeEprRuleInputs({ markets = [], references = [], statuses = [], mandates = [], endUserInfo = [], authorisations = [], compostable = null, at = new Date() } = {}) {
  const day = isoDay(at instanceof Date ? at : new Date(at));
  const reasons = [];
  const live = markets.filter((market) => market.withdrawnOn === null || market.withdrawnOn === undefined || isoDay(market.withdrawnOn) > day);
  const referenceOf = (country) => references.find((item) => item.countryCode === country) ?? null;
  const statusOf = (operatorId, country) => statuses.find((item) => item.operatorId === operatorId && item.countryCode === country) ?? null;
  const producerOf = (country) => referenceOf(country)?.producerOperatorId ?? null;

  // Article 44(2) and (4): registration in each Member State of first making available.
  const firstMarkets = live.filter((market) => market.marketRole === 'first_market');
  // A market with no stated role may be a first market, so it is not "no first market"; an empty register of markets says nothing at all.
  const roleUnstated = live.some((market) => market.marketRole !== 'first_market' && market.marketRole !== 'subsequent_market');
  const firstMarketCount = markets.length === 0 ? null : (firstMarkets.length === 0 && roleUnstated ? null : firstMarkets.length);
  if (firstMarketCount === null) reasons.push({ input: 'derived.eprFirstMarketCount', reason: markets.length === 0 ? 'no_market_recorded' : 'market_role_not_stated' });
  let registrationMissing = 0;
  for (const market of firstMarkets) {
    const producer = producerOf(market.countryCode);
    const number = (producer === null ? null : statusOf(producer, market.countryCode)?.registrationNumber) ?? referenceOf(market.countryCode)?.registrationReference ?? null;
    if (number === null) {
      registrationMissing += 1;
      reasons.push({ input: 'derived.eprFirstMarketRegistrationMissingCount', countryCode: market.countryCode, reason: producer === null ? 'no_producer_linked_to_market' : 'no_registration_number_recorded', note: 'registers_of_article_44_not_yet_operational_so_absence_is_unknown_not_a_failure' });
    }
  }

  // Article 45(3): a producer under 3(1)(15)(c) or (d) needs a written mandate in each other Member State. Which of the two
  // (if either) applies is a statement a person recorded in the producer status; it is not inferred.
  let requiredCountries = null;
  let mandateMissing = null;
  const linked = live.map((market) => ({ country: market.countryCode, producer: producerOf(market.countryCode) })).filter((item) => item.producer !== null);
  const pairs = [...new Set(linked.map((item) => `${item.producer}|${item.country}`))].map((key) => key.split('|'));
  // A market with no producer linked is a market whose producer, and so whose status, is not known.
  const unlinkedMarkets = live.filter((market) => producerOf(market.countryCode) === null);
  if (pairs.length > 0) {
    const needing = pairs.filter(([producer, country]) => REPRESENTATIVE_BASES.includes(statusOf(producer, country)?.basis ?? ''));
    const withoutStatus = pairs.filter(([producer, country]) => statusOf(producer, country) === null);
    const undetermined = withoutStatus.length > 0 || unlinkedMarkets.length > 0;
    if (needing.length === 0 && undetermined) {
      reasons.push({ input: 'derived.eprRepresentativeRequiredCountryCount', reason: withoutStatus.length > 0 ? 'producer_status_not_recorded' : 'no_producer_linked_to_market' });
    } else {
      requiredCountries = needing.length;
      let missing = 0;
      for (const [producer, country] of needing) {
        const current = mandates.some((mandate) => mandate.representedOperatorId === producer && mandate.countryCode === country && inPeriod(mandate.validFrom, mandate.validTo, day));
        if (!current) { missing += 1; reasons.push({ input: 'derived.eprRepresentativeMandateMissingCount', countryCode: country, reason: 'no_current_written_mandate_recorded' }); }
      }
      mandateMissing = missing === 0 && !undetermined ? 0 : null;
    }
  } else if (live.length > 0) {
    reasons.push({ input: 'derived.eprRepresentativeRequiredCountryCount', reason: 'no_producer_linked_to_any_market' });
  }

  // Article 55: who owes the information. A producer that has entrusted a PRO (agreement valid on the day) does not.
  let dutyPairs = null;
  let notProvided = null;
  if (pairs.length > 0) {
    // "Where entrusted" needs an agreement that is VALID on the day, which a start date shows; a PRO mode without dates is not known to be valid.
    const entrustedStatus = (status) => status?.fulfilmentMode === 'producer_responsibility_organisation';
    const validAgreement = (status) => status.proAgreementValidFrom !== null && status.proAgreementValidFrom !== undefined && inPeriod(status.proAgreementValidFrom, status.proAgreementValidTo, day);
    const undeterminedPairs = pairs.filter(([producer, country]) => { const status = statusOf(producer, country); return entrustedStatus(status) && (status.proAgreementValidFrom === null || status.proAgreementValidFrom === undefined); });
    const owing = pairs.filter(([producer, country]) => { const status = statusOf(producer, country); return !(entrustedStatus(status) && validAgreement(status)) && !undeterminedPairs.some((pair) => pair[0] === producer && pair[1] === country); });
    const undeterminedDuty = undeterminedPairs.length > 0 || unlinkedMarkets.length > 0;
    dutyPairs = owing.length === 0 && undeterminedDuty ? null : owing.length;
    // Point (d) applies from the later of 12 August 2028 and the application of the relevant provision of Article 12 (only the first date is
    // modelled); point (f) concerns compostable packaging, so it is read only for packaging known to be compostable.
    const applies = (item) => (item === 'art_55_1_d_label_meaning' ? day >= END_USER_ITEM_D_FROM : (item === 'art_55_1_f_compostable_packaging' ? compostable !== false : true));
    const required = END_USER_ITEMS.filter(applies);
    let recordedNotProvided = 0;
    let unknown = false;
    for (const [producer, country] of owing) {
      for (const item of END_USER_ITEMS) {
        const rows = endUserInfo.filter((row) => row.operatorId === producer && row.countryCode === country && row.item === item);
        if (!applies(item)) continue;
        if (item === 'art_55_1_f_compostable_packaging' && compostable === null) {
          // Whether point (f) applies is not recorded: a "not provided" there is neither a violation nor a pass.
          if (!rows.some((row) => row.state === 'provided')) {
            unknown = true;
            reasons.push({ input: 'derived.eprEndUserInformationNotProvidedCount', countryCode: country, item, reason: 'compostability_not_recorded' });
          }
          continue;
        }
        if (rows.some((row) => row.state === 'not_provided') && !rows.some((row) => row.state === 'provided')) recordedNotProvided += 1;
        else if (required.includes(item) && !rows.some((row) => row.state === 'provided')) {
          unknown = true;
          reasons.push({ input: 'derived.eprEndUserInformationNotProvidedCount', countryCode: country, item, reason: 'no_record_for_item' });
        }
      }
    }
    notProvided = recordedNotProvided > 0 ? recordedNotProvided : (unknown || undeterminedDuty ? null : 0);
  } else if (live.length > 0) {
    reasons.push({ input: 'derived.eprEndUserInformationDutyCountryCount', reason: 'no_producer_linked_to_any_market' });
  }

  // Article 47(1): the application for an authorisation, read for the producers that fulfil individually (the pairs are those above).
  const authorisation = computeEprAuthorisationInputs({ pairs, statusOf, authorisations, undetermined: unlinkedMarkets.length > 0, at });
  if (authorisation.dutyCount === null && live.length > 0) reasons.push({ input: 'derived.eprAuthorisationDutyCount', reason: pairs.length === 0 ? 'no_producer_linked_to_any_market' : 'fulfilment_mode_not_recorded' });
  else if (authorisation.dutyCount > 0 && authorisation.notAppliedCount === null) reasons.push({ input: 'derived.eprAuthorisationNotAppliedCount', reason: 'no_authorisation_statement_recorded' });

  return {
    inputs: {
      'derived.eprAuthorisationDutyCount': authorisation.dutyCount,
      'derived.eprAuthorisationNotAppliedCount': authorisation.notAppliedCount,
      'derived.eprFirstMarketCount': firstMarketCount,
      'derived.eprFirstMarketRegistrationMissingCount': firstMarketCount === null ? null : (registrationMissing === 0 && !roleUnstated ? 0 : null),
      'derived.eprRepresentativeRequiredCountryCount': requiredCountries,
      'derived.eprRepresentativeMandateMissingCount': mandateMissing,
      'derived.eprEndUserInformationDutyCountryCount': dutyPairs,
      'derived.eprEndUserInformationNotProvidedCount': notProvided,
    },
    reasons,
  };
}
