// SPDX-License-Identifier: Apache-2.0
//
// Pure calculations for the registers of migrations 082 to 084: no I/O, no database. Regulation (EU) 2025/40, read from the official
// text (official English text):
//
//   Article 15(12)  where the person that has packaging designed or manufactured under its own name or trademark is a micro-enterprise
//                   and the person that supplies the packaging to it is "located in the Union", the supplier "shall be considered to
//                   be the manufacturer for the purposes of this Article". Modelled on Article 21 (`computeDeemedManufacturer`).
//   Article 18(7)   importers keep a copy of the EU declaration of conformity at the disposal of the authorities and ensure the Annex VII
//                   documentation can be made available for 5 years (single-use) or 10 years (reusable) from the day the packaging was
//                   placed on the market.
//   Article 22(1)   point (b): the identity of any operator to which packaging was supplied.
//   Article 47      (1) a producer that fulfils its extended producer responsibility individually applies for an authorisation from the
//                   competent authority; (4) it notifies the authority without undue delay of changes and of the permanent cessation.
//
// Verdict vocabulary of every function: true, false or null. null means "cannot be determined from what is recorded" and a rule that
// reads it answers UNKNOWN; false needs a recorded statement that says so; nothing is ever concluded from an absent record.

import { currentRows, dateOnly, dayOf } from './reuse-systems.mjs';
import { EU_MEMBER_STATES, resolveMicroEnterpriseStatus } from './index.mjs';

const all3 = (values) => (values.includes(false) ? false : (values.includes(null) ? null : true));

// The first day Article 47 applies according to the text: the Regulation "shall apply from 12 August 2026" (Article 71), and Article 47
// names no later date. The authorisation procedures themselves are Member State measures (47(2)); whether a Member State has set them up
// is not in the text, which is a question for the legal review (K1_RULE_PACK.md).
export const EPR_AUTHORISATION_APPLIES_FROM = '2026-08-12';

// ---------------------------------------------------------------------------------------------------
// Article 18(7)

// The last day of the period: the placing date plus 5 or 10 years, the same arithmetic as the generated column of migration 083
// (a 29 February moves to 28 February of a non-leap year, as PostgreSQL does for `date + interval`).
export function retentionEnd(reusability, placedOnMarketOn) {
  const placed = dateOnly(placedOnMarketOn ?? null);
  const years = reusability === 'single_use' ? 5 : (reusability === 'reusable' ? 10 : null);
  if (placed === null || years === null) return null;
  const [year, month, day] = placed.split('-').map(Number);
  const target = year + years;
  const daysInMonth = new Date(Date.UTC(target, month, 0)).getUTCDate();
  return `${String(target).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(day, daysInMonth)).padStart(2, '0')}`;
}

// Article 18(7). `importerIds` are the importers linked to the packaging on the assessment day; `records` the standing rows of
// importer_retention_records: { id, supersedesId, importerOperatorId, declarationCopyHeld, documentationAccessEnsured, keptUntil, retainUntil }.
//   count     number of importers linked (0: the duty does not arise for this packaging)
//   activeCount  importers for which the duty is still in force on the assessment day (the rule applies only when it is above 0)
//   observed  true: every importer states it holds the copy and ensures access, kept until the end of the period.
//             false: an importer states that it does not hold the copy or does not ensure access, or states a keeping period that ends
//             before the period of the Article (the database refuses such a row; a row from before the constraint is still read).
//             null: an importer has no record.
//             A row whose period ended before the assessment day (`at`) no longer decides: the duty has ended.
export function computeImporterRetention({ importerIds = [], records = [], at = null } = {}) {
  const day = at === null ? null : dayOf(at);
  const importers = [...new Set(importerIds.filter(Boolean))];
  if (!importers.length) return { count: 0, activeCount: 0, observed: null };
  const standing = currentRows(records);
  // An importer whose every recorded period has run out on the assessment day no longer owes the duty (activeCount excludes it); an importer
  // with no record, or with a period that has no end recorded, still does.
  const ended = (importerId) => {
    const own = standing.filter((row) => row.importerOperatorId === importerId);
    return day !== null && own.length > 0 && own.every((row) => { const end = dateOnly(row.retainUntil ?? null); return end !== null && end < day; });
  };
  const activeCount = importers.filter((importerId) => !ended(importerId)).length;
  const outcomes = importers.map((importerId) => {
    const own = standing.filter((row) => row.importerOperatorId === importerId);
    if (!own.length) return null;
    return all3(own.map((row) => {
      // Review R1c, C3: once the period of the Article has run out the duty to hold the copy has ended, so a copy no longer held is not a violation.
      // The caller passes `at`; without it every row is judged as before.
      const periodEnd = dateOnly(row.retainUntil ?? null);
      if (day !== null && periodEnd !== null && periodEnd < day) return true;
      if (row.declarationCopyHeld === false || row.documentationAccessEnsured === false) return false;
      const retainUntil = dateOnly(row.retainUntil ?? null);
      const keptUntil = dateOnly(row.keptUntil ?? null);
      if (retainUntil !== null && keptUntil !== null && keptUntil < retainUntil) return false;
      return row.declarationCopyHeld === true && row.documentationAccessEnsured === true ? true : null;
    }));
  });
  return { count: importers.length, activeCount, observed: all3(outcomes) };
}

// ---------------------------------------------------------------------------------------------------
// Article 22(1), point (b)

// `transfers` are the chain-of-custody rows ({ fromOperatorId }); `statements` the standing rows of chain_recipient_completeness_statements
// ({ id, supersedesId, operatorId, recipientsComplete }).
//   count     number of operators that supplied the packaging onward (each owes the list of its recipients) plus every operator that
//             states its recorded recipients are not complete, whether or not a transfer of its own is recorded; 0: nothing is recorded
//   complete  true: each of them states its recorded recipients are all of them. false: one states they are not. null: one has stated nothing.
// A recorded "not complete" is a fact the operator states and is never lost to a gap elsewhere in the chain (review R1c, B2): it counts
// even when the operator has no transfer recorded, and it decides (false) whatever the other operators state.
export function computeRecipientCompleteness({ transfers = [], statements = [] } = {}) {
  const standing = currentRows(statements);
  const denying = standing.filter((row) => row.recipientsComplete === false).map((row) => row.operatorId).filter(Boolean);
  const suppliers = [...new Set([...(Array.isArray(transfers) ? transfers : []).map((row) => row?.fromOperatorId).filter(Boolean), ...denying])];
  if (!suppliers.length) return { count: 0, complete: null };
  const outcomes = suppliers.map((operatorId) => {
    const own = standing.filter((row) => row.operatorId === operatorId && typeof row.recipientsComplete === 'boolean');
    return own.length ? all3(own.map((row) => row.recipientsComplete)) : null;
  });
  return { count: suppliers.length, complete: all3(outcomes) };
}

// ---------------------------------------------------------------------------------------------------
// Article 15(12)

// `arrangements`: standing rows of packaging_own_name_arrangements ({ id, supersedesId, brandOwnerOperatorId, supplierOperatorId }).
// `microStatements`: as `computeDeemedManufacturer`. `operatorCountries`: Map or object operatorId -> country code (the seat of the operator).
// `manufacturerIds`: operators that hold the manufacturer role on the packaging on the day.
//   count     number of arrangements recorded (0: the paragraph is not engaged for this packaging)
//   trigger   true: the brand owner is a micro-enterprise (its statement) and the supplier is located in the Union. false: one of the two
//             is stated not to be. null: a statement is missing (no micro-enterprise status, no country).
//   assigned  true: every triggering supplier holds the manufacturer role. false: a manufacturer is recorded and a triggering supplier is not
//             among them. null: trigger not true, or no manufacturer is recorded at all.
export function computeSupplierDeemedManufacturer({ arrangements = [], microStatements = [], operatorCountries = new Map(), manufacturerIds = [], at = new Date() } = {}) {
  const standing = currentRows(arrangements);
  if (!standing.length) return { count: 0, trigger: false, assigned: null };
  const countryOf = (id) => (operatorCountries instanceof Map ? operatorCountries.get(id) : operatorCountries?.[id]) ?? null;
  const manufacturers = new Set(manufacturerIds);
  const triggers = standing.map((row) => {
    const micro = resolveMicroEnterpriseStatus({ statements: microStatements, operatorId: row.brandOwnerOperatorId, at });
    const country = countryOf(row.supplierOperatorId);
    const inUnion = country === null ? null : EU_MEMBER_STATES.includes(country);
    if (micro === false || inUnion === false) return false;
    return micro === true && inUnion === true ? true : null;
  });
  const trigger = triggers.includes(true) ? true : (triggers.every((value) => value === false) ? false : null);
  if (trigger !== true) return { count: standing.length, trigger, assigned: null };
  // No manufacturer recorded at all: nothing is known about who holds the role, which is a gap and not a finding (review R1c, B4).
  if (manufacturers.size === 0) return { count: standing.length, trigger, assigned: null };
  const assigned = all3(standing.filter((row, index) => triggers[index] === true).map((row) => manufacturers.has(row.supplierOperatorId)));
  return { count: standing.length, trigger, assigned };
}

// ---------------------------------------------------------------------------------------------------
// Article 47(4)

// The same shape as `computeEprRegistrationChanges` (Article 44(12)). `changes`: standing rows of epr_authorisation_change_notifications
// ({ id, supersedesId, operatorId, countryCode, changedOn, notificationState, notifiedOn }); `marketCountries` as there.
//   count     changes of the producer in a market of the packaging on or before the day; null: markets unknown
//   notified  true: each change has a notification dated on or after it. false: the producer states for one that the notification was not
//             and will not be made. null: otherwise. "Without undue delay" has no number of days: a change not yet notified is open.
export function computeEprAuthorisationChanges({ changes = [], marketCountries = null, at = new Date() } = {}) {
  const day = dayOf(at);
  const standing = currentRows(changes).filter((row) => { const on = dateOnly(row.changedOn ?? null); return on !== null && on <= day; });
  if (!standing.length) return { count: 0, notified: null };
  const markets = Array.isArray(marketCountries) ? marketCountries : [];
  if (!markets.length) return { count: null, notified: null };
  const own = standing.filter((row) => markets.includes(row.countryCode));
  if (!own.length) return { count: 0, notified: null };
  const outcomes = own.map((row) => {
    if (row.notificationState === 'not_made') return false;
    const notifiedOn = dateOnly(row.notifiedOn ?? null);
    return row.notificationState === 'notified' && notifiedOn !== null && notifiedOn <= day && notifiedOn >= dateOnly(row.changedOn) ? true : null;
  });
  return { count: own.length, notified: all3(outcomes) };
}

// ---------------------------------------------------------------------------------------------------
// Article 47(1)

// `pairs`: [producerId, countryCode] pairs of the packaging (one per market country with a linked producer); `statusOf(producer, country)`
// returns the producer status row ({ fulfilmentMode }) or null; `authorisations`: standing rows of epr_authorisations
// ({ id, supersedesId, operatorId, countryCode, authorisationStatus }). `undetermined`: markets exist whose producer is not linked.
//   dutyCount     producers fulfilling individually (the duty to apply is theirs). A producer that entrusted an organisation is not
//                 counted: for them the paragraph is not applicable here. null: nothing is known about who fulfils.
//   notAppliedCount  individual producers who state they have not applied. > 0 decides (FAIL). 0 needs a record for every one of them.
//                    null: an individual producer has no authorisation record.
export function computeEprAuthorisationInputs({ pairs = [], statusOf = () => null, authorisations = [], undetermined = false, at = new Date() } = {}) {
  const day = dayOf(at);
  const standing = currentRows(authorisations);
  if (!pairs.length) return { dutyCount: null, notAppliedCount: null };
  const individual = pairs.filter(([producer, country]) => statusOf(producer, country)?.fulfilmentMode === 'individual');
  const unknownMode = pairs.some(([producer, country]) => {
    const mode = statusOf(producer, country)?.fulfilmentMode ?? null;
    return mode !== 'individual' && mode !== 'producer_responsibility_organisation';
  });
  const dutyCount = individual.length === 0 && (unknownMode || undetermined) ? null : individual.length;
  let notApplied = 0;
  // Each Member State on the market is judged on its own, and one that is undetermined (no producer linked, or no mode of fulfilment stated)
  // leaves the whole undetermined: a country that is in order never hides one that is not known (review R1c, B3). A recorded "not applied" still decides.
  let unknown = unknownMode || undetermined;
  for (const [producer, country] of individual) {
    const own = standing.filter((row) => row.operatorId === producer && row.countryCode === country);
    if (!own.length) { unknown = true; continue; }
    if (own.some((row) => row.authorisationStatus === 'not_applied')) notApplied += 1;
  }
  // Before the day Article 47 applies nobody can have failed it.
  if (day < EPR_AUTHORISATION_APPLIES_FROM) return { dutyCount, notAppliedCount: null };
  return { dutyCount, notAppliedCount: notApplied > 0 ? notApplied : (unknown || dutyCount === null ? null : 0) };
}
