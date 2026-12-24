// The origin of a market row that is a supposition of the upgrade to 2.0.0 and not a record of a person (migration 108 copies the country of a
// packaging that has no market row). The rules that need a recorded market do not take it for one: where only such a row (or only the legacy
// country) stands, the answer is UNKNOWN naming the market, never PASS and never NOT_APPLICABLE, with one exception: a VIOLATION that the legacy country already shows
// is not hidden by the missing row (a forbidden format in Article 25, a recorded "not compatible" in Article 9(1), no stimulus in Article 26(1) give FAIL). A row of origin `recorded`, and the copy that
// migration 056 made and that 1.4.0 read as a market, are markets as before.
//
// THE ONE SOURCE of the markets of a packaging for every reader that feeds a rule, a statement or a subject: read them from the relations below, never from
// `packaging_markets*` directly. `test/packaging-markets-single-source.test.mjs` fails when a file of `src` names the table or its views outside the
// register that writes them, the exports and the catalogue that show every row.

export const SUPPOSED_MARKET_ORIGIN = 'backfilled_from_legacy_country_2_0_0';

/** SQL condition on a row of the markets table or its views that leaves the supposed rows out. */
export const RECORDED_MARKET_SQL = `origin <> '${SUPPOSED_MARKET_ORIGIN}'`;

/** The markets that stand (not replaced by a correction), withdrawn or not, without the supposed rows. Put an alias after it. */
export const RECORDED_MARKETS_CURRENT = `(SELECT * FROM packaging_markets_current WHERE ${RECORDED_MARKET_SQL})`;

/** The markets a packaging is on now (standing and not withdrawn), without the supposed rows. Put an alias after it. */
export const RECORDED_MARKETS_ACTIVE = `(SELECT * FROM packaging_markets_active WHERE ${RECORDED_MARKET_SQL})`;
