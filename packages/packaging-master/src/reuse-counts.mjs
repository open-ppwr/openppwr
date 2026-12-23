// Articles 29(1), 29(5), 29(6), 29(10) and 30(1), 30(2) of Regulation (EU) 2025/40: the counts that a re-use target is
// measured on, as recorded, and nothing more.
//
// Text (official English, line numbers of the consolidated text file the project keeps with the rule sources):
//   Article 29(1), line 1042: "[...] shall ensure that at least 40 % of such packaging in total is reusable packaging within a
//     re-use system."
//   Article 29(5), line 1055: "[...] grouped packaging in the form of boxes, excluding cardboard, outside of sales packaging to
//     group a certain number of products to create a stock-keeping or distribution unit shall ensure that at least 10 % of such
//     packaging is reusable packaging within a re-use system."
//   Article 29(6), line 1057: "[...] final distributors that make alcoholic and non-alcoholic beverages in sales packaging
//     available on the territory of a Member State to consumers shall ensure that at least 10 % of those products are made
//     available in reusable packaging within a re-use system."
//   Article 29(10), line 1073: "If, in a given calendar year, a final distributor has a sales area of not more than 100 m 2,
//     that final distributor shall be exempt from the obligation to meet the targets set out in paragraph 6 in that calendar
//     year."
//   Article 29(17), line 1109: "Targets laid down in or pursuant to this Article shall be calculated for the period of a
//     calendar year."
//   Article 30(1), line 1129: "[...] the economic operator using the packaging shall calculate, for each target separately,
//     the following: (a) [line 1131] the number of equivalent units of any of the packaging formats listed in Article 29(1)
//     or (5), as applicable, constituting reusable packaging within a re-use system that it used in a calendar year; (b) [line
//     1133] the number of equivalent units of any of the packaging formats listed in Article 29(1) or (5), as applicable, other
//     than those indicated in point (a) of this paragraph, that it used in a calendar year."
//   Article 30(2), line 1134: "[...] the final distributor [...] shall calculate, for each target separately, the following:
//     (a) [line 1136] the total number of sales units or total volume of beverages in reusable packaging within a re-use
//     system made available on the territory of a Member State in a calendar year; (b) [line 1138] the total number of sales
//     units or total volume of beverages made available on the territory of a Member State in packaging other than that
//     referred to in point (a) in a calendar year."
//   Article 30(3): the implementing act "establishing the methodology for the calculation of the re-use targets" is due by 30
//     June 2027 and is not adopted. "Equivalent units" has no definition in the text.
//
// What this module does: it adds up the PIECES (or sales units, or litres) the operator recorded, per calendar year, target
// and Member State, exactly. What it does NOT do: it computes no share. A share needs the equivalent units, which the act
// defines; a share of pieces is a number the text does not ask for, and a percentage next to "40 %" would read as a result.
// A year, target or country with no recorded row is absent from the answer, never a row of zeros. Every figure is
// information.

import { currentRows } from './reuse-systems.mjs';
import { formatDecimal, parseDecimal, sumScaled } from './exact-decimal.mjs';

export const TRANSPORT_TARGETS = Object.freeze(['art_29_1', 'art_29_5']);
export const BEVERAGE_CLASSES = Object.freeze(['alcoholic', 'non_alcoholic']);
export const BEVERAGE_MEASURES = Object.freeze(['sales_units', 'volume_litres']);
export const REUSE_COUNTS_NOTICE = 'Pieces, not equivalent units: Article 30(3) leaves the definition of equivalent units to an implementing act that is not adopted, so no share is computed and none is compared with 40 % or 10 %.';

const wholeNumber = (value) => {
  if (typeof value === 'bigint') return value >= 0n ? value : null;
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : (typeof value === 'string' ? value.trim() : '');
  return /^[0-9]+$/u.test(text) ? BigInt(text) : null;
};

// Pieces per calendar year, target and Member State, and the total over the Member States per calendar year and target.
// `rows` are the current rows of `transport_packaging_annual_units` of ONE operator's packagings; each row carries
// packagingId, countryCode, calendarYear, target, reusableInSystemUnits, otherUnits.
export function computeTransportUnits({ rows = [] } = {}) {
  const current = currentRows(rows);
  const notReadable = [];
  const cells = new Map();
  for (const row of current) {
    const reusable = wholeNumber(row.reusableInSystemUnits);
    const other = wholeNumber(row.otherUnits);
    if (reusable === null || other === null || !TRANSPORT_TARGETS.includes(row.target)) { notReadable.push({ id: row.id ?? null, packagingId: row.packagingId ?? null, reason: 'row_not_readable' }); continue; }
    const key = `${row.calendarYear}|${row.target}|${row.countryCode}`;
    const cell = cells.get(key) ?? { calendarYear: Number(row.calendarYear), target: row.target, countryCode: row.countryCode, reusable: 0n, other: 0n, packagingIds: new Set() };
    cell.reusable += reusable;
    cell.other += other;
    cell.packagingIds.add(row.packagingId);
    cells.set(key, cell);
  }
  const byCountry = [...cells.values()]
    .sort((a, b) => a.calendarYear - b.calendarYear || a.target.localeCompare(b.target) || a.countryCode.localeCompare(b.countryCode))
    .map((cell) => ({
      calendarYear: cell.calendarYear, target: cell.target, countryCode: cell.countryCode,
      reusableInSystemUnits: cell.reusable.toString(), otherUnits: cell.other.toString(), totalUnits: (cell.reusable + cell.other).toString(),
      packagingCount: cell.packagingIds.size,
    }));
  const totals = new Map();
  for (const cell of cells.values()) {
    const key = `${cell.calendarYear}|${cell.target}`;
    const total = totals.get(key) ?? { calendarYear: cell.calendarYear, target: cell.target, reusable: 0n, other: 0n, countries: new Set() };
    total.reusable += cell.reusable;
    total.other += cell.other;
    total.countries.add(cell.countryCode);
    totals.set(key, total);
  }
  const byYearAndTarget = [...totals.values()].sort((a, b) => a.calendarYear - b.calendarYear || a.target.localeCompare(b.target)).map((total) => ({
    calendarYear: total.calendarYear, target: total.target,
    reusableInSystemUnits: total.reusable.toString(), otherUnits: total.other.toString(), totalUnits: (total.reusable + total.other).toString(),
    countries: [...total.countries].sort(),
  }));
  return { byCountry, byYearAndTarget, notReadable, informationOnly: true, notice: REUSE_COUNTS_NOTICE };
}

// Sales units or litres of beverages, per Member State, calendar year, beverage class and measure. The two measures are never
// added to each other (a litre is not a sales unit). Quantities are exact decimals.
export function computeBeverageSales({ rows = [] } = {}) {
  const current = currentRows(rows);
  const notReadable = [];
  const cells = new Map();
  for (const row of current) {
    const reusable = parseDecimal(row.reusableInSystemQuantity);
    const other = parseDecimal(row.otherQuantity);
    if (reusable === null || other === null || !BEVERAGE_MEASURES.includes(row.measure) || !BEVERAGE_CLASSES.includes(row.beverageClass)) { notReadable.push({ id: row.id ?? null, reason: 'row_not_readable' }); continue; }
    const key = `${row.calendarYear}|${row.countryCode}|${row.beverageClass}|${row.measure}`;
    const cell = cells.get(key) ?? { calendarYear: Number(row.calendarYear), countryCode: row.countryCode, beverageClass: row.beverageClass, measure: row.measure, reusable: [], other: [] };
    cell.reusable.push(reusable);
    cell.other.push(other);
    cells.set(key, cell);
  }
  const byClass = [...cells.values()]
    .sort((a, b) => a.calendarYear - b.calendarYear || a.countryCode.localeCompare(b.countryCode) || a.beverageClass.localeCompare(b.beverageClass) || a.measure.localeCompare(b.measure))
    .map((cell) => {
      const reusable = sumScaled(cell.reusable);
      const other = sumScaled(cell.other);
      return {
        calendarYear: cell.calendarYear, countryCode: cell.countryCode, beverageClass: cell.beverageClass, measure: cell.measure,
        reusableInSystemQuantity: formatDecimal(reusable), otherQuantity: formatDecimal(other), totalQuantity: formatDecimal(reusable + other),
      };
    });
  // 29(6) names alcoholic and non-alcoholic beverages together; the total over the classes is per Member State, year and measure.
  const totals = new Map();
  for (const cell of byClass) {
    const key = `${cell.calendarYear}|${cell.countryCode}|${cell.measure}`;
    const total = totals.get(key) ?? { calendarYear: cell.calendarYear, countryCode: cell.countryCode, measure: cell.measure, reusable: [], other: [], classes: [] };
    total.reusable.push(parseDecimal(cell.reusableInSystemQuantity));
    total.other.push(parseDecimal(cell.otherQuantity));
    total.classes.push(cell.beverageClass);
    totals.set(key, total);
  }
  const byCountryYearAndMeasure = [...totals.values()].map((total) => {
    const reusable = sumScaled(total.reusable);
    const other = sumScaled(total.other);
    return {
      calendarYear: total.calendarYear, countryCode: total.countryCode, measure: total.measure,
      reusableInSystemQuantity: formatDecimal(reusable), otherQuantity: formatDecimal(other), totalQuantity: formatDecimal(reusable + other),
      beverageClasses: total.classes.sort(),
      // A class with no row is not zero: the answer names which classes the total covers.
      classesMissing: BEVERAGE_CLASSES.filter((name) => !total.classes.includes(name)),
    };
  });
  return { byClass, byCountryYearAndMeasure, notReadable, informationOnly: true, notice: REUSE_COUNTS_NOTICE };
}

// Article 29(10): the sales-area fact as the operator stated it, per calendar year. "A sales area of not more
// than 100 m 2" in a given calendar year; nothing is concluded from it here.
export function computeFinalDistributorFacts({ rows = [] } = {}) {
  return {
    items: currentRows(rows)
      .map((row) => ({ calendarYear: Number(row.calendarYear), salesAreaAtMost100m2: row.salesAreaAtMost100m2 === true ? true : (row.salesAreaAtMost100m2 === false ? false : null) }))
      .sort((a, b) => a.calendarYear - b.calendarYear),
    informationOnly: true,
  };
}
