import { recordInstant } from './instants.mjs';
export { instantMicros, recordInstant } from './instants.mjs';
export const UNIT_TO_BASE={mg:{kind:'mass',factor:0.000001},g:{kind:'mass',factor:0.001},kg:{kind:'mass',factor:1},ml:{kind:'volume',factor:0.001},l:{kind:'volume',factor:1},cm3:{kind:'volume',factor:0.000001},m3:{kind:'volume',factor:1},piece:{kind:'count',factor:1},pack:{kind:'count',factor:1},carton:{kind:'count',factor:1},pallet:{kind:'count',factor:1}};
export function convert(value,from,to){const a=UNIT_TO_BASE[from],b=UNIT_TO_BASE[to];if(!a||!b||a.kind!==b.kind)throw new Error('UNIT_CONVERSION_NOT_SUPPORTED');return Number((value*a.factor/b.factor).toFixed(9));}

// The units a quantity may be stated in, and what each one normalises to: pieces, grams, cubic
// centimetres. Narrower than `UNIT_TO_BASE` above, which also carries packaging-count units (`pack`,
// `carton`, `pallet`) that describe how something is shipped rather than how much of it is in a
// bill of materials.
const QUANTITY_UNITS = Object.freeze({
  piece: { kind: 'count', factor: 1 },
  mg: { kind: 'mass', factor: 0.001 },
  g: { kind: 'mass', factor: 1 },
  kg: { kind: 'mass', factor: 1000 },
  ml: { kind: 'volume', factor: 1 },
  l: { kind: 'volume', factor: 1000 },
  cm3: { kind: 'volume', factor: 1 },
  m3: { kind: 'volume', factor: 1000000 },
});

export function normaliseQuantity(quantity, unit) {
  const definition = QUANTITY_UNITS[unit];
  if (!definition) throw Object.assign(new Error(`Unsupported quantity unit: ${unit}`), { code: 'QUANTITY_UNIT_UNSUPPORTED', unit });
  const value = Number(quantity);
  if (!Number.isFinite(value) || value <= 0) throw Object.assign(new Error('Quantity must be a positive number.'), { code: 'QUANTITY_INVALID' });
  return { base: Number((value * definition.factor).toFixed(6)), kind: definition.kind, unit };
}

// Tolerance. Engineering values, not regulatory ones: no act establishes a tolerance for a packaging mass
// balance, because a mass balance is not a PPWR requirement at all. It is a data-quality check this product
// sets itself, so that a recycled-content share is never computed from a bill of materials that does not
// describe the packaging it is attached to.
//
// A floor and a ratio, because one alone fails at one end of the range: 0.5% of a label is a fraction of a
// milligram, below the precision anything is weighed at, and a flat 0.1 g on a transport crate is noise.
export const MASS_BALANCE_TOLERANCE = Object.freeze({ ratio: 0.005, floorG: 0.1 });

export function massBalanceTolerance({ ratio = MASS_BALANCE_TOLERANCE.ratio, floorG = MASS_BALANCE_TOLERANCE.floorG } = {}) {
  if (!(Number(ratio) > 0) || !(Number(floorG) > 0)) {
    // A tolerance of zero is unreachable once units have been normalised, so permitting it would produce a
    // permanent OUT_OF_TOLERANCE: an alarm with no content, which is worse than no alarm.
    throw Object.assign(new Error('Mass balance tolerance must be greater than zero.'), { code: 'MASS_BALANCE_TOLERANCE_INVALID' });
  }
  return { ratio: Number(ratio), floorG: Number(floorG) };
}

// The mass balance, written with both sides required.
//
// The function this replaces took only the lines, summed them, and returned `variance: 0` as a literal. It
// had no parameter for a declared mass, so there was nothing to subtract — a control named after a check
// that always answered "consistent". Nothing called it, which is the only reason it was harmless. It is
// rewritten rather than extended, because extending it would have left the old call shape valid and that
// shape still answers "consistent".
//
// Three states, not two. A two-valued result forces missing data to be classified as either consistent or
// inconsistent, and both answers are untrue. `INDETERMINATE` is the state real data produces most often.
//
// One line of unknown mass makes the whole balance indeterminate. Not "skip it and sum the rest": a partial
// sum compared against a declared mass produces a variance that looks like a data error and is a data
// absence, which sends an operator to the wrong place.
export function computeMassBalance({ declaredMassG = null, lines = [], tolerance } = {}) {
  const limits = massBalanceTolerance(tolerance || {});
  const linesWithoutMass = [];
  let computed = 0;
  let unknownReason = null;

  for (const line of lines) {
    const identifier = line?.componentId ?? line?.component_id ?? null;
    const kind = line?.quantityKind ?? line?.quantity_kind ?? null;
    const base = line?.quantityBase ?? line?.quantity_base ?? null;
    const componentMass = line?.componentMassG ?? line?.component_mass_g ?? null;

    if (kind === 'mass' && Number(base) > 0) {
      // The quantity is itself the mass. `components.mass_g` is a per-piece figure and multiplying by it
      // here would be arithmetic across two different kinds of number.
      computed += Number(base);
      continue;
    }
    if (kind === 'count' && Number(base) > 0 && Number(componentMass) > 0) {
      computed += Number(base) * Number(componentMass);
      continue;
    }
    if (kind === 'volume') {
      // Deliberate: this model holds no material density, and adding one "in case" would be a column
      // nobody fills that the balance then depends on.
      linesWithoutMass.push(identifier);
      unknownReason = unknownReason || 'volume_line_without_density';
      continue;
    }
    linesWithoutMass.push(identifier);
    unknownReason = unknownReason || (kind === null ? 'line_unit_not_stated' : 'line_mass_missing');
  }

  if (!lines.length) {
    return indeterminate({ declaredMassG, reason: 'no_lines', linesWithoutMass, limits });
  }
  if (unknownReason) {
    return indeterminate({ declaredMassG, reason: unknownReason, linesWithoutMass, limits });
  }
  if (!(Number(declaredMassG) > 0)) {
    return indeterminate({ declaredMassG: null, reason: 'declared_mass_missing', linesWithoutMass, limits, computedMassG: round(computed) });
  }

  const declared = Number(declaredMassG);
  const computedMassG = round(computed);
  // Signed, because the direction tells an operator what to look for: a component missing from the bill of
  // materials, or one that should not be on it. The verdict uses the magnitude.
  const varianceG = round(computedMassG - declared);
  const varianceRatio = Number((Math.abs(varianceG) / declared).toFixed(9));
  const allowedG = Math.max(limits.floorG, limits.ratio * declared);
  return {
    declaredMassG: declared,
    computedMassG,
    varianceG,
    varianceRatio,
    allowedVarianceG: round(allowedG),
    status: Math.abs(varianceG) <= allowedG ? 'BALANCED' : 'OUT_OF_TOLERANCE',
    indeterminateReason: null,
    linesWithoutMass: [],
    tolerance: limits,
  };
}

function indeterminate({ declaredMassG, reason, linesWithoutMass, limits, computedMassG = null }) {
  return {
    declaredMassG: Number(declaredMassG) > 0 ? Number(declaredMassG) : null,
    computedMassG,
    // Null, never zero. Zero satisfies `0 <= tolerance` and an unweighed packaging would be reported as
    // balanced; null is what a rule's `requiredInputs` recognises as missing, which yields UNKNOWN and a gap.
    varianceG: null,
    varianceRatio: null,
    allowedVarianceG: null,
    status: 'INDETERMINATE',
    indeterminateReason: reason,
    // Identifiers rather than a count: "three components without a mass" does not tell an operator where to go.
    linesWithoutMass: linesWithoutMass.filter(Boolean).sort(),
    tolerance: limits,
  };
}

function round(value) {
  return Number(Number(value).toFixed(6));
}

// Empty space, and the containment check that must not be confused with it.
//
// Empty space is a ratio of volumes: what a packaging encloses, minus what is inside it, over what it
// encloses. What is inside depends on the level — for a sales packaging it is a product, declared as a
// content volume; for a grouped or transport packaging it is other packaging, and the occupied volume is
// the sum over the composition of quantity times the child's volume. A composition, when present, is the
// authority: it is derived from records that can be inspected, while a declared content volume for a
// packaging that contains packaging would be a second, unverifiable version of the same number.
//
// Two ratios come out, and they answer different questions. `emptySpaceRatio` is the regulatory quantity
// a rule compares against a threshold. `containmentRatio` above 1 means the children do not fit inside
// the parent, which is a data error rather than a non-conformity — a separate finding, with a separate
// explanation, because one verdict covering two causes does not tell an operator where to go.
//
// Null, never zero, wherever a component is missing. A zero empty-space ratio reads as a perfectly filled
// packaging, which is the most favourable possible answer to give to data that does not exist.
export function computeVolumeRelation({ volumeCm3 = null, contentVolumeCm3 = null, children = [] } = {}) {
  const volume = Number(volumeCm3) > 0 ? Number(volumeCm3) : null;
  let childVolume = null;
  let childCount = 0;
  let childVolumeKnown = children.length > 0;
  for (const child of children) {
    const quantity = Number(child?.quantity ?? 0);
    const each = child?.volumeCm3 === null || child?.volumeCm3 === undefined ? null : Number(child.volumeCm3);
    if (!(quantity > 0)) { childVolumeKnown = false; continue; }
    childCount += quantity;
    if (!(each > 0)) { childVolumeKnown = false; continue; }
    childVolume = (childVolume ?? 0) + quantity * each;
  }
  if (!childVolumeKnown) childVolume = null;

  const declaredContent = contentVolumeCm3 === null || contentVolumeCm3 === undefined ? null : Number(contentVolumeCm3);
  const occupied = children.length > 0
    ? childVolume
    : (declaredContent !== null && declaredContent >= 0 ? declaredContent : null);
  const basis = children.length > 0 ? 'computed_from_composition' : (occupied === null ? null : 'declared');

  if (volume === null || occupied === null) {
    return {
      volumeCm3: volume,
      occupiedVolumeCm3: occupied,
      occupiedVolumeBasis: basis,
      childVolumeCm3: childVolume,
      childCount,
      emptySpaceRatio: null,
      containmentRatio: null,
    };
  }
  return {
    volumeCm3: volume,
    occupiedVolumeCm3: round(occupied),
    occupiedVolumeBasis: basis,
    childVolumeCm3: childVolume === null ? null : round(childVolume),
    childCount,
    emptySpaceRatio: Number(((volume - occupied) / volume).toFixed(9)),
    containmentRatio: Number((occupied / volume).toFixed(9)),
  };
}

// The recycled share of the plastic part, recomputed from the bill of materials.
//
// Article 7 states its obligation as a mass share of the plastic part, differentiated by packaging
// category and polymer. This computes that share from records — and it is emphatically **not** a
// compliance calculation. The methodology for calculating and verifying the share is the subject of an
// implementing act that does not exist as of 2026-09-14: nobody has settled whether the denominator is the
// polymer mass, the plastic part with additives, or the packaging mass, nor how laminates are treated.
//
// What it is for: a deployment declares a share and backs it with a supplier document, and this recomputes
// the same quantity from the components that document is about. A disagreement between the two is a
// statement about the data — one of the two is wrong, or they measure different things — and never a
// statement about compliance.
//
// A component of unknown plastic status, or a plastic component with no recycled share stated at either
// level, makes the whole result indeterminate. Treating "not stated" as zero would understate the share;
// treating it as absent-from-the-denominator would overstate it. Both are answers to a question the data
// did not answer.
export function computeRecycledShare({ lines = [] } = {}) {
  let plasticMassG = 0;
  let allMassG = 0;
  const plasticParts = [];
  let recycledMassG = 0;
  let reason = null;
  const linesWithoutData = [];

  for (const line of lines) {
    const identifier = line?.componentId ?? null;
    const mass = lineMassGrams(line);
    if (mass === null) {
      linesWithoutData.push(identifier);
      reason = reason || 'line_mass_missing';
      continue;
    }
    allMassG += mass;
    const isPlastic = line?.isPlastic ?? null;
    if (isPlastic === null || isPlastic === undefined) {
      linesWithoutData.push(identifier);
      reason = reason || 'plastic_status_not_stated';
      continue;
    }
    if (!isPlastic) continue;
    plasticMassG += mass;
    // A component-level share outranks the material's: two components of one material can come from
    // different suppliers with different recycled input.
    const share = line?.recycledContentPct ?? line?.materialRecycledContentPct ?? null;
    if (share === null || share === undefined) {
      linesWithoutData.push(identifier);
      reason = reason || 'recycled_share_not_stated';
      continue;
    }
    recycledMassG += mass * (Number(share) / 100);
    plasticParts.push({ mass, recycled: mass * (Number(share) / 100) });
  }

  if (reason) {
    return { plasticMassG: null, recycledPlasticMassG: null, recycledSharePlastic: null, status: 'INDETERMINATE', indeterminateReason: reason, linesWithoutData: linesWithoutData.filter(Boolean).sort() };
  }
  if (plasticMassG <= 0) {
    // Not zero per cent. A packaging with no plastic has no plastic share, and reporting 0 would place it
    // at the bottom of a scale it is not on.
    return { plasticMassG: 0, recycledPlasticMassG: 0, recycledSharePlastic: null, status: 'NOT_APPLICABLE', indeterminateReason: 'no_plastic_components', linesWithoutData: [] };
  }
  const keptParts = plasticParts.filter((part) => part.mass / allMassG >= 0.05);
  const keptMassG = keptParts.reduce((sum, part) => sum + part.mass, 0);
  const keptRecycledG = keptParts.reduce((sum, part) => sum + part.recycled, 0);
  return {
    plasticMassG: round(plasticMassG),
    recycledPlasticMassG: round(recycledMassG),
    recycledSharePlastic: Number(((recycledMassG / plasticMassG) * 100).toFixed(6)),
    // B6, Article 7(5) point (b): a plastic part representing less than 5 % of the total weight of the whole packaging unit
    // is outside Article 7(1) and is taken out of numerator and denominator. Null when every plastic part is below 5 %.
    recycledSharePlasticExcludingMinorParts: keptMassG > 0 ? Number(((keptRecycledG / keptMassG) * 100).toFixed(6)) : null,
    // The same two masses, for an average over many packagings (Article 7(1) and 7(2) read the plastic parts of Article 7(5)(b) only).
    plasticMassExcludingMinorPartsG: round(keptMassG),
    recycledPlasticMassExcludingMinorPartsG: round(keptRecycledG),
    status: 'COMPUTED',
    indeterminateReason: null,
    linesWithoutData: [],
  };
}

function lineMassGrams(line) {
  const kind = line?.quantityKind ?? line?.quantity_kind ?? null;
  const quantity = Number(line?.quantityBase ?? line?.quantity_base ?? 0);
  const componentMass = line?.componentMassG ?? line?.component_mass_g ?? null;
  if (kind === 'mass' && quantity > 0) return quantity;
  if (kind === 'count' && quantity > 0 && Number(componentMass) > 0) return quantity * Number(componentMass);
  return null;
}

export function compareVersions(a,b){const keys=['name','status','validFrom','validTo','changeReason','dataClassification'];const changes=[];for(const key of keys)if(JSON.stringify(a?.[key])!==JSON.stringify(b?.[key]))changes.push({field:key,from:a?.[key],to:b?.[key]});const al=a?.lines||[],bl=b?.lines||[];const map=x=>new Map(x.map(l=>[l.componentCode,l]));const am=map(al),bm=map(bl);for(const [k,v] of bm)if(!am.has(k))changes.push({field:'component',componentCode:k,type:'added',to:v});for(const [k,v] of am)if(!bm.has(k))changes.push({field:'component',componentCode:k,type:'removed',from:v});return changes;}
export const PACKAGING_STATUSES=['draft','in_review','demo_reviewed','approved','superseded','rejected','archived'];
export function canApprove(record){return record?.dataClassification==='PRODUCTION_APPROVED'&&record?.status==='in_review';}

// ---------------------------------------------------------------------------------------------------------
// Substances, environmental claims and identification: the inputs of the K1 rule package.
//
// One rule above every function below: **no data is null, never 0 and never false.** The assessment engine
// compares with `lte` and `lt`, and zero satisfies both, so a figure that defaults to zero turns a packaging
// nobody has tested into a packaging that passes. Null is what a rule's `requiredInputs` reads as missing; the
// result is UNKNOWN and a gap that names the input. A zero in this file is always a value somebody reported.
//
// These functions only calculate. They read no database and apply no legal threshold except where an input is
// meaningless without it (see `classifyBounds`); the comparison with the limit stays in the rule package.

// Concentration units a laboratory report may use, as a factor to mg/kg. ppm is mg/kg and ppb is ug/kg by
// definition; they are listed separately because the stored unit is the one the report used.
const CONCENTRATION_TO_MG_PER_KG = Object.freeze({
  'mg/kg': 1,
  ppm: 1,
  'ug/kg': 0.001,
  ppb: 0.001,
  'g/kg': 1000,
  percent_mass: 10000,
});

export const CONCENTRATION_UNITS = Object.freeze(Object.keys(CONCENTRATION_TO_MG_PER_KG));

// Legal figures this file needs in order to classify an interval. They are copies of what the K1 rule package
// carries, kept here because an interval (a result "below 5") cannot be turned into a single comparable number
// without knowing which side of the limit it lies on.
export const SUBSTANCE_LIMITS = Object.freeze({
  heavyMetalsSumMgPerKg: 100, // Article 5(4): must not exceed, so 100 passes
  pfasSinglePpb: 25, // Article 5(5)(a): at or above is prohibited, so 25 fails
  pfasTargetedSumPpb: 250, // Article 5(5)(b)
  pfasTotalPpm: 50, // Article 5(5)(c)
});

export const HEAVY_METALS = Object.freeze(['lead', 'cadmium', 'mercury', 'hexavalent_chromium']);

// Crystal glass derogation of Delegated Decision (EU) 2026/1948: until the end of 2029; manufacture of
// packaging with lead only until the end of 2028.
export const CRYSTAL_GLASS_DEROGATION = Object.freeze({ endsOn: '2029-12-31', leadManufactureEndsOn: '2028-12-31' });

export function convertConcentration(value, fromUnit, toUnit) {
  const from = CONCENTRATION_TO_MG_PER_KG[fromUnit];
  const to = CONCENTRATION_TO_MG_PER_KG[toUnit];
  if (from === undefined || to === undefined) {
    throw Object.assign(new Error(`Unsupported concentration unit: ${from === undefined ? fromUnit : toUnit}`), { code: 'CONCENTRATION_UNIT_UNSUPPORTED' });
  }
  const number = Number(value);
  if (value === null || value === undefined || !Number.isFinite(number) || number < 0) {
    throw Object.assign(new Error('Concentration must be a non-negative number.'), { code: 'CONCENTRATION_INVALID' });
  }
  return Number(((number * from) / to).toFixed(9));
}

// The interval a reported result stands for, in `unit`. An exact result is a point; a result below the detection
// limit is [0, limit], and nothing narrower may be inferred from it. Returns null when the row cannot be used:
// an unusable row makes the figure indeterminate, it is never skipped, because skipping a row changes the sum.
function resultInterval(row, unit) {
  const qualifier = row?.valueQualifier ?? row?.value_qualifier ?? null;
  const rowUnit = row?.valueUnit ?? row?.value_unit ?? null;
  if (!CONCENTRATION_TO_MG_PER_KG[rowUnit]) return null;
  const value = row?.value === null || row?.value === undefined ? null : Number(row.value);
  const limit = (row?.detectionLimit ?? row?.detection_limit) === null || (row?.detectionLimit ?? row?.detection_limit) === undefined
    ? null
    : Number(row.detectionLimit ?? row.detection_limit);
  try {
    if (qualifier === 'below_detection_limit') {
      if (!(limit > 0)) return null;
      return { lower: 0, upper: convertConcentration(limit, rowUnit, unit) };
    }
    if (qualifier === 'measured' || qualifier === 'declared') {
      if (value === null || !(value >= 0)) return null;
      const converted = convertConcentration(value, rowUnit, unit);
      return { lower: converted, upper: converted };
    }
  } catch {
    return null;
  }
  return null;
}

// A result is current when no other row supersedes it and it has not expired on the assessment date. An expired
// result is ignored, and ignoring it can only leave a hole, which reads as null: the safe direction.
function currentResults(rows, atDate) {
  const superseded = new Set();
  for (const row of rows) {
    const target = row?.supersedesId ?? row?.supersedes_id ?? null;
    if (target) superseded.add(target);
  }
  return rows.filter((row) => {
    if (superseded.has(row.id)) return false;
    const expires = dateOnly(row?.expiresOn ?? row?.expires_on ?? null);
    return !(expires && expires < atDate);
  });
}

function dateOnly(value) {
  if (value === null || value === undefined) return null;
  // A DATE column arrives from the driver as local midnight, so its calendar day is read from the local
  // components; going through `toISOString` would shift it by a day in any zone east of UTC.
  if (value instanceof Date) {
    if (Number.isNaN(value.valueOf())) return null;
    const pad = (n) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

// The assessment date is an instant, and its calendar day is the UTC day, the same convention the rule
// selection uses for `effective_from` and `effective_to`.
function atDateOf(at) {
  const instant = at instanceof Date ? at : new Date(at);
  return Number.isNaN(instant.valueOf()) ? new Date().toISOString().slice(0, 10) : instant.toISOString().slice(0, 10);
}

// Turns an interval into the single number a rule can compare, or null. `passes` is the rule's own test.
//   * the upper end passes   -> the whole interval passes; emit the upper end (a number that passes)
//   * the lower end fails    -> the whole interval fails; emit the lower end (a number that fails)
//   * otherwise              -> the result is inconclusive; emit null, which is UNKNOWN, not PASS and not FAIL
// A "below the detection limit" result whose limit lies above the legal limit therefore proves nothing.
function classifyBounds(lower, upper, passes) {
  if (lower === null || upper === null) return null;
  if (passes(upper)) return Number(upper.toFixed(6));
  if (!passes(lower)) return Number(lower.toFixed(6));
  return null;
}

function maxOf(values) {
  return values.reduce((best, value) => (best === null || value > best ? value : best), null);
}

// Article 5(4): the sum of lead, cadmium, mercury and hexavalent chromium, read per packaging component, and the
// highest sum over the components. `componentIds` is the set of components the packaging is made of (its bill of
// materials): a component with no result for any one of the four metals makes the whole figure indeterminate,
// because the highest sum over some of the components is not the highest sum.
export function computeHeavyMetals({ componentIds = [], results = [], at = new Date() } = {}) {
  const atDate = atDateOf(at);
  const components = [...new Set(componentIds.filter(Boolean))];
  if (!components.length) return indeterminateMetals('no_components');
  const current = currentResults(results, atDate);

  const perComponent = [];
  const missing = [];
  const unusable = [];
  let knownLowerMax = 0; // the highest sum over the metals that DO have a usable result (a lower bound of the real sum)
  for (const componentId of components) {
    let lower = 0;
    let upper = 0;
    for (const metal of HEAVY_METALS) {
      const rows = current.filter((row) => (row.componentId ?? row.component_id) === componentId && row.metal === metal);
      if (!rows.length) { missing.push(`${componentId}:${metal}`); continue; }
      const intervals = rows.map((row) => resultInterval(row, 'mg/kg'));
      // A result that cannot be used leaves the figure open, but it must not erase what the usable results already show: the usable rows still
      // count toward the lower bound (lead 5000 in one component, an unusable result in another).
      const usableIntervals = intervals.filter((interval) => interval !== null);
      if (usableIntervals.length < intervals.length) unusable.push(`${componentId}:${metal}`);
      if (!usableIntervals.length) continue;
      // Several current rows for one metal (none supersedes another) are read worst case: the highest bound.
      lower += maxOf(usableIntervals.map((interval) => interval.lower));
      upper += maxOf(usableIntervals.map((interval) => interval.upper));
    }
    knownLowerMax = Math.max(knownLowerMax, lower);
    perComponent.push({ componentId, lowerMgPerKg: Number(lower.toFixed(6)), upperMgPerKg: Number(upper.toFixed(6)) });
  }
  if (unusable.length) {
    return { ...indeterminateMetals('result_unusable', unusable.sort()), exceedsLimit: knownLowerMax > SUBSTANCE_LIMITS.heavyMetalsSumMgPerKg ? true : null };
  }
  if (missing.length) {
    // A missing metal cannot lower the sum: when the metals that were measured already exceed the limit in one component, the exceedance is
    // a fact although the sum is not (lead 5000 without the other three results).
    return { ...indeterminateMetals('metal_result_missing', missing.sort()), exceedsLimit: knownLowerMax > SUBSTANCE_LIMITS.heavyMetalsSumMgPerKg ? true : null };
  }

  const lowest = maxOf(perComponent.map((entry) => entry.lowerMgPerKg));
  const highest = maxOf(perComponent.map((entry) => entry.upperMgPerKg));
  const sum = classifyBounds(lowest, highest, (x) => x <= SUBSTANCE_LIMITS.heavyMetalsSumMgPerKg);
  return {
    sumMgPerKg: sum,
    exceedsLimit: sum === null ? (lowest > SUBSTANCE_LIMITS.heavyMetalsSumMgPerKg ? true : null) : sum > SUBSTANCE_LIMITS.heavyMetalsSumMgPerKg,
    status: sum === null ? 'INDETERMINATE' : 'COMPUTED',
    indeterminateReason: sum === null ? 'sum_straddles_limit' : null,
    missing: [],
    perComponent,
  };
}

function indeterminateMetals(reason, missing = []) {
  return { sumMgPerKg: null, status: 'INDETERMINATE', indeterminateReason: reason, missing, perComponent: [] };
}

// Article 5(5): three PFAS figures, only for packaging recorded as food contact. `foodContact` is three-valued:
// anything other than the boolean true yields null figures. Unknown is not "no" (the limits would then be
// skipped for packaging nobody classified) and not "yes" (a figure would be invented for packaging outside the
// scope).
//
// Which packaging the limits apply to is decided by the rules, not here: from PFAS rule version 2.0.0 on, the
// rule carries `applicability.inputConditions` on `substances.foodContact` (NOT_APPLICABLE when false, UNKNOWN
// when not established). This guard is deliberately kept anyway, as defence in depth. Rule 1.0.0 has no
// condition, and a deployment that holds only that version would read a figure for a packaging recorded as not
// food contact as FAIL; with the guard the figure is null and the answer is UNKNOWN. Computing figures
// unconditionally would make that case worse, not better, so it is not done.
//
//   single   highest single-PFAS result by targeted analysis, ppb
//   sum      highest per-sample sum of PFAS by targeted analysis, ppb (a laboratory-reported `targeted_sum`)
//   total    PFAS including polymeric PFAS, ppm: an organic-fluorine (pyrolysis) result when there is one, else
//            a total-fluorine result used as the upper bound it is. Total fluorine is not PFAS: a value above
//            the limit proves nothing and is never emitted.
//
// Results for one substance in one sample that disagree across the limit are a question for a person, so the
// figure is null. Results that do not disagree are read worst case.
export function computePfas({ foodContact = null, results = [], at = new Date() } = {}) {
  const none = (reason) => ({ singleMaxPpb: null, targetedSumPpb: null, totalPpm: null, totalFluorinePpm: null, status: 'NOT_COMPUTED', reason });
  if (foodContact !== true) return none(foodContact === false ? 'not_food_contact' : 'food_contact_not_established');
  const atDate = atDateOf(at);
  const current = currentResults(results, atDate);

  const single = pfasFigure(current.filter((row) => row.analysis_type === 'single_pfas' || row.analysisType === 'single_pfas'), 'ppb', SUBSTANCE_LIMITS.pfasSinglePpb,
    (row) => `${row.sampleId ?? row.sample_id}\u001f${(row.substanceName ?? row.substance_name ?? '').toLowerCase()}`);
  const sum = pfasFigure(current.filter((row) => (row.analysisType ?? row.analysis_type) === 'targeted_sum'), 'ppb', SUBSTANCE_LIMITS.pfasTargetedSumPpb,
    (row) => `${row.sampleId ?? row.sample_id}`);

  // Per sample, an organic-fluorine result is more specific than total fluorine and replaces it.
  const typeOf = (row) => row.analysisType ?? row.analysis_type;
  const sampleOf = (row) => row.sampleId ?? row.sample_id;
  const organic = current.filter((row) => typeOf(row) === 'organic_fluorine');
  const organicSamples = new Set(organic.map(sampleOf));
  const totalRows = [
    ...organic,
    ...current.filter((row) => typeOf(row) === 'total_fluorine' && !organicSamples.has(sampleOf(row))),
  ];
  const total = pfasFigure(totalRows, 'ppm', SUBSTANCE_LIMITS.pfasTotalPpm, (row) => `${sampleOf(row)}`, (row) => typeOf(row) === 'total_fluorine');

  // Article 5(5), point (c): the duty to prove the fluorine quantity turns on TOTAL FLUORINE exceeding 50 mg/kg, whatever the PFAS figure is.
  // The worst case over every total-fluorine result (organic-fluorine results do not replace them here): a figure when it is surely at or
  // below the limit or surely above it; null when there is none, one result is unusable or the bounds straddle 50.
  const fluorineIntervals = current.filter((row) => typeOf(row) === 'total_fluorine').map((row) => resultInterval(row, 'ppm'));
  const totalFluorinePpm = fluorineIntervals.length === 0 || fluorineIntervals.includes(null)
    ? null
    : classifyBounds(maxOf(fluorineIntervals.map((interval) => interval.lower)), maxOf(fluorineIntervals.map((interval) => interval.upper)), (x) => x <= SUBSTANCE_LIMITS.pfasTotalPpm);
  return { singleMaxPpb: single, targetedSumPpb: sum, totalPpm: total, totalFluorinePpm, status: 'COMPUTED', reason: null };
}

// One figure from the rows of one analysis kind: group the rows that describe the same thing, refuse a group
// whose rows disagree across the limit, read each group worst case, then take the worst group.
// `upperBoundOnly` marks total fluorine, whose value bounds PFAS from above and says nothing from below.
function pfasFigure(rows, unit, limit, groupKey, upperBoundOnly = () => false) {
  if (!rows.length) return null;
  const passes = (x) => x < limit;
  const groups = new Map();
  for (const row of rows) {
    const interval = resultInterval(row, unit);
    if (interval === null) return null;
    const bounded = upperBoundOnly(row) ? { lower: 0, upper: interval.upper } : interval;
    const key = groupKey(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(bounded);
  }
  const lowers = [];
  const uppers = [];
  for (const intervals of groups.values()) {
    // Disagreement: one result clears the limit and another does not.
    if (intervals.some((a) => passes(a.upper)) && intervals.some((b) => !passes(b.lower))) return null;
    lowers.push(maxOf(intervals.map((x) => x.lower)));
    uppers.push(maxOf(intervals.map((x) => x.upper)));
  }
  return classifyBounds(maxOf(lowers), maxOf(uppers), passes);
}

// Article 14: the environmental claims register of one packaging.
//
// Counts exist only for a register that was reviewed, and a review is stale once a claim has been recorded after
// it. An empty register that nobody attested to is not "no claims": reviewed is null and so are both counts,
// which yields UNKNOWN. A reviewed empty register gives 0 and 0, which is a real answer.
//   notBeyondMinimum  claims not explicitly declared beyond the minimum, or lacking the reference to the minimum
//                     requirement or to the criterion or method (point (a))
//   missingScope      claims whose scope is none of the three the text names (point (b)); a claim limited to a
//                     part of the unit counts as stated even with no named part, because the text requires only
//                     that the claim specify whether it relates to the unit, a part or all packaging
export function computeEnvironmentalClaims({ claims = [], reviews = [], changes = [] } = {}) {
  // Microseconds, as the database stored them (see instants.mjs). A claim recorded in the same instant as the review, or one the figures cannot place after
  // it, is not shown to be earlier: the review is stale and the answer is UNKNOWN. A date the figures cannot read at all counts as later, for the same reason.
  const times = reviews.map((review) => recordInstant(review, 'reviewedAt', 'reviewed_at')).filter((time) => time !== null);
  const latestReview = times.length ? times.reduce((latest, time) => (time > latest ? time : latest)) : null;
  // `claims` holds the claims that still stand; `changes` carries the moment each withdrawal happened. Both
  // make a review stale, because a review attests to what was claimed at the time it was made. Withdrawals have
  // to be passed in separately: a withdrawn claim is by definition not among the current ones, so its timestamp
  // is nowhere in `claims`, and a packaging whose only claim was withdrawn would otherwise keep reporting the
  // review that examined the claim it no longer makes.
  const notEarlier = (time) => time === null || time >= latestReview;
  const stale = latestReview !== null && (
    claims.some((claim) => notEarlier(recordInstant(claim, 'createdAt', 'created_at')))
    || changes.some((change) => notEarlier(recordInstant(change, 'changedAt', 'changed_at')))
  );
  // A claim the operator records as NOT beyond the minimum is a fact whether or not the register was reviewed and whether or not a file exists:
  // these two figures never depend on the review, so a stale or missing review cannot hide the statement (the rule that reads them has no file).
  const standingClaimCount = claims.length;
  const declaredOf = (claim) => claim?.declaredBeyondMinimum ?? claim?.declared_beyond_minimum ?? null;
  const notBeyondRecorded = claims.filter((claim) => declaredOf(claim) === false).length;
  // The column may be empty: a claim with no statement either way is not a statement that it stays within the minimum. A recorded "not
  // beyond" is the violation whatever else is empty; with none recorded and any field empty the count is not known (null), never 0.
  const declaredNotBeyondMinimumCount = notBeyondRecorded > 0 ? notBeyondRecorded : (claims.some((claim) => declaredOf(claim) === null) ? null : 0);
  if (latestReview === null || stale) {
    return {
      reviewed: null, claimCount: null, notBeyondMinimumCount: null, missingScopeCount: null, standingClaimCount, declaredNotBeyondMinimumCount,
      status: latestReview === null ? 'NOT_REVIEWED' : 'REVIEW_STALE',
    };
  }
  const filled = (value) => typeof value === 'string' && value.trim().length > 0;
  const scopes = ['packaging_unit', 'part_of_packaging_unit', 'all_packaging_of_operator'];
  let notBeyondMinimumCount = 0;
  let missingScopeCount = 0;
  for (const claim of claims) {
    const beyond = (claim?.declaredBeyondMinimum ?? claim?.declared_beyond_minimum) === true;
    const minimum = claim?.minimumRequirementReference ?? claim?.minimum_requirement_reference;
    const method = claim?.criterionOrMethodReference ?? claim?.criterion_or_method_reference;
    if (!beyond || !filled(minimum) || !filled(method)) notBeyondMinimumCount += 1;
    if (!scopes.includes(claim?.scope)) missingScopeCount += 1;
  }
  return { reviewed: true, claimCount: claims.length, notBeyondMinimumCount, missingScopeCount, standingClaimCount, declaredNotBeyondMinimumCount, status: 'COMPUTED' };
}

// Article 15(5). True when a type, batch, serial or other identification element is recorded on the packaging,
// or in an accompanying document together with the reason the packaging cannot bear it. A data carrier does NOT
// satisfy it: Article 15(5) names no carrier, unlike Article 15(6). False when elements are recorded and none
// qualifies (this is a statement about recorded data, and it fails the rule); null when none is recorded.
export function computeIdentification({ elements = [] } = {}) {
  if (!elements.length) return { declared: null, status: 'NOT_RECORDED' };
  const filled = (value) => typeof value === 'string' && value.trim().length > 0;
  const satisfied = elements.some((element) => {
    if (!filled(element?.element)) return false;
    const medium = element?.medium;
    if (medium === 'on_packaging') return true;
    if (medium === 'accompanying_document') return filled(element?.accompanyingDocumentReason ?? element?.accompanying_document_reason);
    return false;
  });
  return { declared: satisfied, status: satisfied ? 'SATISFIED' : 'NOT_SATISFIED' };
}

// Article 15(6). `links` are the manufacturer links of the packaging in force on the assessment date, each with
// the party's name data and postal address, where the details appear, and whether the postal address is the
// single point at which the manufacturer can be contacted (`singlePointOfContact`, migration 048).
//
//   true   a link names the party, gives a whole postal address, says where the details appear, and the address is
//          stated to be the single point of contact
//   false  a manufacturer is linked and no link qualifies: the data is incomplete, or every otherwise complete
//          link states that its address is NOT the single point of contact
//   null   no manufacturer is linked, or no place for the details is stated (B3), or a link is otherwise complete and the single point of contact has not
//          been stated. Not stated is neither true nor false: the Article asks for it, so the answer is UNKNOWN
//          until somebody records it (the statement lives in `economic_operator_contact_points`)
//
// Migration 045 refuses the manufacturer role to a party without a postal address, so the address is rechecked
// here only as a boundary.
// Article 15(6): on the packaging, in a QR code or other data carrier, or (second sentence) in a document accompanying the
// packaged product where the first two are not possible.
export const MANUFACTURER_DETAIL_MEDIA = Object.freeze(['on_packaging', 'in_code', 'accompanying_document']);

export function computeManufacturerDetails({ links = [] } = {}) {
  if (!links.length) return { complete: null, status: 'NO_MANUFACTURER' };
  const filled = (value) => typeof value === 'string' && value.trim().length > 0;
  const otherwiseComplete = links.filter((link) => (
    (filled(link?.legalName) || filled(link?.registeredTradeName) || filled(link?.trademark))
    && filled(link?.addressLine) && filled(link?.city) && filled(link?.countryCode)
    && MANUFACTURER_DETAIL_MEDIA.includes(link?.detailsLocation)));
  // B3: where the details appear is a statement nobody has made yet when the field is empty. Not stated is neither
  // true nor false, so the answer is UNKNOWN; only a complete name and address with a NAMED but unusable place, or an
  // incomplete name or address, is false.
  const complete = links.filter((link) => (
    (filled(link?.legalName) || filled(link?.registeredTradeName) || filled(link?.trademark))
    && filled(link?.addressLine) && filled(link?.city) && filled(link?.countryCode)));
  if (otherwiseComplete.length === 0) {
    if (complete.length && complete.every((link) => link?.detailsLocation === null || link?.detailsLocation === undefined)) {
      return { complete: null, status: 'DETAILS_LOCATION_NOT_STATED' };
    }
    return { complete: false, status: 'INCOMPLETE' };
  }
  if (otherwiseComplete.some((link) => link?.singlePointOfContact === true)) return { complete: true, status: 'COMPLETE' };
  if (otherwiseComplete.some((link) => link?.singlePointOfContact !== false)) {
    return { complete: null, status: 'SINGLE_POINT_OF_CONTACT_NOT_STATED' };
  }
  return { complete: false, status: 'NOT_SINGLE_POINT_OF_CONTACT' };
}

// The Article 5(4) limit as the rule version 2.0.0 reads it: `true` when it applies without the crystal glass
// derogation on the assessment date, `null` otherwise. NEVER false. The engine turns a false input into a failed
// check, and a crystal glass packaging inside the derogation is not non-compliant with the limit, it is outside
// it. Null gives UNKNOWN naming the input, which is the only honest answer there.
//
// True: recorded as not crystal glass; or crystal glass for which the derogation does not apply (after its last
// day, conditions of Articles 5b and 5c recorded as not met, or manufactured after the last day on which lead may
// be introduced; crystal glass is lead glass, so every crystal packaging is treated as containing lead).
// Null: the derogation applies, or it is not recorded whether the packaging is crystal glass, or it is crystal
// glass and the conditions are not established. Partly crystal packaging counts as crystal glass packaging in
// full; whether the derogation shelters its non-crystal parts is open for legal review.
export function computeHeavyMetalsLimitEnforceable({ crystalGlass = null, conditionsMet = null, manufacturedOn = null, at = new Date() } = {}) {
  if (crystalGlass === null || crystalGlass === undefined) return null;
  if (crystalGlass === 'none') return true;
  if (crystalGlass !== 'partial' && crystalGlass !== 'entire') return null;
  const atDate = atDateOf(at);
  if (atDate > CRYSTAL_GLASS_DEROGATION.endsOn) return true;
  if (conditionsMet === false) return true;
  const made = dateOnly(manufacturedOn);
  if (made && made > CRYSTAL_GLASS_DEROGATION.leadManufactureEndsOn) return true;
  return null;
}

// ---------------------------------------------------------------------------------------------------------
// Derived inputs of Articles 15 to 21 (input contract of 2026-12-21).
//
// Every function below is pure: records in, values out, no reads. A value the product does not have is null and
// never 0 or false, because the engine cannot tell "no data" from "measured zero", and a false that means
// "unknown" would turn an absent record into a finding against the operator. False is returned only as a
// statement about records that exist and do not satisfy the Article.
// ---------------------------------------------------------------------------------------------------------

const isFilled = (value) => typeof value === 'string' && value.trim().length > 0;

// Rows that no other row replaced. The service reads the `*_current` views, so this is a boundary guard for a
// caller that hands over raw rows: a corrected record and its correction must never both be counted.
function currentRows(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const replaced = new Set(list.map((row) => row?.supersedesId ?? null).filter(Boolean));
  return list.filter((row) => row && !replaced.has(row.id));
}

// Calendar years added to a date, clamping 29 February to 28 February the way PostgreSQL does, so this agrees
// with the generated column `technical_documentation.retain_until` (migration 053).
function addYears(date, years) {
  const day = dateOnly(date);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/u.test(day)) return null;
  const [year, month, dom] = day.split('-').map(Number);
  const target = year + years;
  const lastDay = new Date(Date.UTC(target, month, 0)).getUTCDate();
  const pad = (n) => String(n).padStart(2, '0');
  return `${target}-${pad(month)}-${pad(Math.min(dom, lastDay))}`;
}

const RETENTION_YEARS = Object.freeze({ single_use: 5, reusable: 10 });

// Article 15(3): the technical documentation and the EU declaration are kept for 5 years (single-use) or 10 years
// (reusable) from the date the packaging was placed on the market. Not a flat 5 years.
//
//   null   no documentation record, or no date of placing on the market, or reusability not recorded: the period
//          cannot be computed, and a default would be a period nobody established
//   false  the record schedules its retention (`retainUntil`) to end before the legal period does
//   true   the period is computed and the record's retention covers it
//
// The documentation is append-only, so a record that exists is a record that is kept; the only way the product
// can show a breach of Article 15(3) is a retention date shorter than the Article allows.
export function computeDocumentationRetention({ documentation = null } = {}) {
  if (!documentation) return { observed: null, retainUntil: null, status: 'NO_DOCUMENTATION' };
  const years = RETENTION_YEARS[documentation.reusability];
  const required = years === undefined ? null : addYears(documentation.placedOnMarketOn, years);
  if (!required) return { observed: null, retainUntil: null, status: 'PERIOD_NOT_ESTABLISHED' };
  const recorded = dateOnly(documentation.retainUntil ?? null);
  if (recorded && recorded < required) return { observed: false, retainUntil: required, status: 'RETENTION_SHORTER_THAN_ARTICLE_15_3' };
  return { observed: true, retainUntil: required, status: 'RETAINED' };
}

// Annex VII point 2 lists the elements the technical documentation contains; point 3 the manufacturing control.
// The annex says "wherever applicable, at least": the product tests that each element is recorded, not that it is
// adequate. (d)(i) to (iv) is a list, so one entry satisfies it; where no standard is applied, (d)(v) asks for the
// solutions adopted instead, and either one counts.
export const ANNEX_VII_ELEMENTS = Object.freeze([
  'applicable_requirements', 'risk_analysis', 'general_description', 'intended_use', 'conceptual_design',
  'manufacturing_drawings', 'materials_of_components', 'drawings_explanations', 'specifications_list',
  'assessments_description', 'test_reports', 'manufacturing_control',
]);

// Annex VII (documentation elements) and Annex VIII with Article 39 (declaration).
//
//   technicalDocumentationComplete  null: no documentation record. false: a record exists and lists missing elements.
//   euDeclarationSigned             null: no declaration record at all. false: declarations exist but none belongs
//                                   to the current documentation version, or the latest one carries no signature
//                                   with a date and a signatory.
export function computeTechnicalDocumentationCompleteness({
  documentation = null, drawings = [], standards = [], testReports = [], declarations = [], signatures = [],
} = {}) {
  let missing = null;
  let complete = null;
  if (documentation) {
    const drawingOfKind = (kind) => drawings.some((drawing) => drawing?.drawingKind === kind && isFilled(drawing?.reference));
    const checks = {
      applicable_requirements: isFilled(documentation.applicableRequirementsStatement),
      risk_analysis: isFilled(documentation.riskAnalysisOfNonConformity),
      general_description: isFilled(documentation.generalDescription),
      intended_use: isFilled(documentation.intendedUse),
      conceptual_design: isFilled(documentation.conceptualDesignDescription) || drawingOfKind('conceptual_design'),
      manufacturing_drawings: drawingOfKind('manufacturing_drawing'),
      materials_of_components: isFilled(documentation.materialsOfComponentsDescription),
      drawings_explanations: isFilled(documentation.drawingsExplanations),
      specifications_list: standards.some((entry) => isFilled(entry?.reference)) || isFilled(documentation.standardsNotAppliedSolutionsDescription),
      assessments_description: isFilled(documentation.assessmentsDescription),
      test_reports: testReports.some((report) => isFilled(report?.reportReference)),
      manufacturing_control: isFilled(documentation.manufacturingControlDescription),
    };
    missing = ANNEX_VII_ELEMENTS.filter((element) => !checks[element]);
    complete = missing.length === 0;
  }

  let signed = null;
  if (declarations.length && documentation) {
    const forCurrent = declarations.filter((declaration) => declaration?.documentationId === documentation.id);
    if (!forCurrent.length) {
      signed = false;
    } else {
      const latest = forCurrent.reduce((best, declaration) => (best === null || declaration.version > best.version ? declaration : best), null);
      signed = signatures.some((signature) => signature?.declarationId === latest.id
        && dateOnly(signature?.dateOfIssue ?? null) !== null && isFilled(signature?.signatoryName));
    }
  }
  return { complete, missing, signed, status: documentation ? (complete ? 'COMPLETE' : 'ELEMENTS_MISSING') : 'NO_DOCUMENTATION' };
}

// The date from which each rule's failing streak runs. For every rule whose latest result is FAIL, the date of
// the first FAIL in the unbroken run of FAILs that ends at the latest result. A measure is judged against the
// moment the finding was identified, and that moment is the start of the run: judging against the latest
// assessment would make every re-run after the measure was taken move the date past the measure.
// `null` when there is no result at all (no assessment has run); `[]` when nothing is failing.
//
// `articles` limits the findings to rules whose legal basis is an Article in that inclusive range. Article 15(8)
// is triggered by non-conformity with "Articles 5 to 12" and by nothing else, so a failing importer verification
// (Article 18) or empty-space ratio (Article 24) must not demand a corrective measure. A rule whose legal basis
// names no Article cannot be placed in the range and is left out.
export function computeFailingFindings({ results = [], excludeRuleIds = [], articles = null } = {}) {
  const excluded = new Set(excludeRuleIds);
  const inRange = (row) => {
    if (!articles) return true;
    const number = Number(/^Article\s+(\d+)/u.exec(row.legalArticle ?? '')?.[1] ?? NaN);
    return number >= articles.from && number <= articles.to;
  };
  const considered = results.filter((row) => row?.ruleId && !excluded.has(row.ruleId) && inRange(row) && dateOnly(row.evaluatedAt ?? null));
  if (!considered.length) return null;
  const byRule = new Map();
  for (const row of considered) {
    // A row about a market or a plant carries the key of its subject: a pass on one market does not end the finding on another.
    const key = `${row.ruleId}\u0001${row.subjectKey ?? ''}`;
    if (!byRule.has(key)) byRule.set(key, []);
    byRule.get(key).push(row);
  }
  const findings = [];
  for (const rows of byRule.values()) {
    const { ruleId, subjectKey } = rows[0];
    rows.sort((a, b) => { const x = recordInstant(a, 'evaluatedAt', 'evaluated_at') ?? 0n; const y = recordInstant(b, 'evaluatedAt', 'evaluated_at') ?? 0n; return x < y ? -1 : x > y ? 1 : 0; });
    if (rows[rows.length - 1].outcome !== 'FAIL') continue;
    let start = rows.length - 1;
    while (start > 0 && rows[start - 1].outcome === 'FAIL') start -= 1;
    // The last PASS before this run of failures, if any: a measure older than it answered an earlier episode (B4).
    const earlierPass = rows.slice(0, start).filter((row) => row.outcome === 'PASS').map((row) => dateOnly(row.evaluatedAt)).sort().pop() ?? null;
    findings.push({ ruleId, ...(subjectKey ? { subjectKey } : {}), failingSince: dateOnly(rows[start].evaluatedAt), lastPassBefore: earlierPass });
  }
  return findings.sort((a, b) => a.ruleId.localeCompare(b.ruleId));
}

// Article 15(8). `findings` is the output of computeFailingFindings. `markets` is the Member States in which the
// packaging was made available; until a market register exists the caller passes the country recorded on the
// packaging, which is the only market the product knows.
//
//   correctiveMeasureCount                   a count, 0 when none: 0 is a real answer here
//   correctiveMeasureRecordedForFinding      null: no assessment or nothing failing. true: every failing rule has a
//                                            measure taken on or after the day its finding began. null as well when
//                                            nothing is recorded or the only candidate has no date. false: only
//                                            measures that precede the finding
//   correctiveMeasureAuthoritiesInformed     null: no measure, or the market is not established. true: every
//                                            measure has a notification, stating both the suspected non-compliance
//                                            and the measure, for every market. false: a notification exists and
//                                            states only one of the two. null as well when a market has none
export function computeCorrectiveMeasures({ measures = [], notifications = [], findings = null, markets = null, at = null } = {}) {
  const current = currentRows(measures);
  const count = current.length;

  let recorded = null;
  if (Array.isArray(findings) && findings.length) {
    const outcomes = findings.map((finding) => {
      const since = dateOnly(finding.failingSince);
      if (!current.length) return null;
      // B4. The date a non-conformity began is the entry's own `nonconformityIdentifiedOn`, not the day this product first
      // evaluated a FAIL: a company that acted at once and entered the data later has a measure dated before the
      // product's first FAIL. A measure answers the finding when it was taken on or after the finding began, or when
      // the operator identified the non-conformity on or before that day and the measure is not older than the last
      // PASS of the rule (an old measure does not close a new, later finding of the same rule).
      const answers = (measure) => {
        const taken = dateOnly(measure.measureTakenOn ?? null);
        if (!taken) return false;
        if (taken >= since) return true;
        const identified = dateOnly(measure.nonconformityIdentifiedOn ?? null);
        if (!identified || identified > since) return false;
        const pass = dateOnly(finding.lastPassBefore ?? null);
        return pass === null || taken >= pass;
      };
      if (current.some(answers)) return true;
      return current.some((measure) => !dateOnly(measure.measureTakenOn ?? null)) ? null : false;
    });
    recorded = outcomes.includes(false) ? false : (outcomes.includes(null) ? null : true);
  }

  let informed = null;
  const marketList = Array.isArray(markets) ? [...new Set(markets)] : [];
  if (count && marketList.length && marketList.every((market) => /^[A-Z]{2}$/u.test(market ?? ''))) {
    const live = currentRows(notifications);
    const outcomes = current.flatMap((measure) => marketList.map((market) => {
      const sent = live.filter((notification) => notification.measureId === measure.id && notification.authorityMemberState === market);
      if (!sent.length) return null;
      return sent.some((notification) => notification.informedOfNonCompliance === true && notification.informedOfMeasures === true);
    }));
    informed = outcomes.includes(false) ? false : (outcomes.includes(null) ? null : true);
  }
  // Articles 18(6) and 19(5): the measure itself, not only the notice of it. true when every recorded measure of the role carries the day it was taken;
  // null while one has none ("immediately" has no number of days, so a measure still open is a gap and never a failure).
  const taken = count === 0 ? null : (current.every((measure) => dateOnly(measure.measureTakenOn ?? null) !== null) ? true : null);
  // Articles 18(6) and 19(5) say "immediately" and fix no number of days. What the product can show is how long the oldest recorded non-conformity has
  // been identified without a measure taken: a number for the reader, never an input of a check and never a threshold (review R1c).
  let daysSinceIdentified = null;
  if (at !== null) {
    const day = atDateOf(at);
    const open = current.filter((measure) => dateOnly(measure.measureTakenOn ?? null) === null).map((measure) => dateOnly(measure.nonconformityIdentifiedOn ?? null)).filter((on) => on !== null && on <= day);
    if (open.length) daysSinceIdentified = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${open.sort()[0]}T00:00:00Z`)) / 86400000);
  }
  return { count, recorded, informed, taken, daysSinceIdentified };
}

// Article 15(10): a reasoned request from a national authority is answered within 10 days (the due date is
// computed by the database from the receipt date and the period).
//
//   authorityRequestCount             a count; 0 means the duty does not apply, which is not "unknown"
//   authorityRequestsAnsweredInTime   null: no request. false: a request is answered late, or is still open past
//                                     its due date. A request still open and not yet due is not a breach.
//   authorityResponsesComplete        per request: true once a complete response exists, whatever partial ones came
//                                     before it. false: no complete response and the due date has passed. null: not
//                                     complete yet and not due, whether or not a partial response was sent. The due date is what turns an absent answer into a
//                                     finding here; no other absent record does.
// The day up to which an answer that is late by the calendar count is not a certain breach: the next working day after the due day (a Saturday or
// Sunday moves to Monday, a Friday to Monday, any other day to the next). Regulation (EEC, Euratom) No 1182/71, Article 3(4), moves a period that ends on
// a public holiday or a weekend to the end of the next working day. The product holds no calendar of public holidays and does not pretend to one, so a due
// day that is a holiday cannot be told from one that is not: every answer up to the next working day is "not known", never a breach.
function nextWorkingDay(due) {
  if (!due) return null;
  const weekday = new Date(`${due}T00:00:00Z`).getUTCDay();
  const step = weekday === 5 ? 3 : (weekday === 6 ? 2 : 1);
  return new Date(Date.parse(`${due}T00:00:00Z`) + step * 86400000).toISOString().slice(0, 10);
}

//   inTime / complete                         the calendar count of the text: 10 days from receipt, an answer after the due day is late
//   inTimeByNextWorkingDay /                  the same, except that an answer (or a request still open) after the due day and up to the next working
//   completeByNextWorkingDay                  day is null: it may be a holiday, which this product does not know
export function computeAuthorityRequests({ requests = [], responses = [], at = new Date() } = {}) {
  const live = currentRows(requests);
  const liveResponses = currentRows(responses);
  const count = live.length;
  const atDate = atDateOf(at);

  const judged = live.map((request) => {
    const received = dateOnly(request.receivedOn);
    const due = dateOnly(request.responseDueOn ?? null) ?? (received && Number.isInteger(request.responsePeriodDays)
      ? new Date(Date.parse(`${received}T00:00:00Z`) + request.responsePeriodDays * 86400000).toISOString().slice(0, 10) : null);
    const answers = liveResponses.filter((response) => response.requestId === request.id);
    const full = answers.filter((response) => response.completeness === 'complete');
    const overdue = Boolean(due) && atDate > due;
    // A complete answer is what the Article asks for, so its date counts; a partial one in time does not excuse it.
    const counted = full.length ? full : answers;
    const breached = Boolean(due) && (counted.length ? counted.every((response) => dateOnly(response.respondedOn) > due) : overdue);
    const grace = nextWorkingDay(due);
    const withinGrace = (day) => grace !== null && day <= grace;
    const graced = breached && (counted.length ? counted.every((response) => withinGrace(dateOnly(response.respondedOn))) : withinGrace(atDate));
    return {
      breached, complete: full.length ? true : (overdue ? false : null),
      breachedNext: breached && !graced, gracedNext: graced, completeNext: full.length ? true : (overdue ? (graced ? null : false) : null),
    };
  });
  const aggregate = (list) => (list.includes(false) ? false : (!count || list.includes(null) ? null : true));
  const inTime = count ? !judged.some((request) => request.breached) : null;
  const inTimeByNextWorkingDay = count ? (judged.some((request) => request.breachedNext) ? false : (judged.some((request) => request.gracedNext) ? null : true)) : null;
  return {
    count, inTime, complete: aggregate(judged.map((request) => request.complete)),
    inTimeByNextWorkingDay, completeByNextWorkingDay: aggregate(judged.map((request) => request.completeNext)),
  };
}

// Article 15(4): where the manufacturer finds that a change could affect conformity it "shall carry out a
// re-assessment". `changes` are the current rows of the change log (migration 055); `assessments` are the
// assessment runs those rows link to, each with the instant it was evaluated.
//
//   count   the current entries whose re-assessment is required; 0 is a real answer. No entry in the log is not
//           proof that nothing changed: the log holds what the operator recorded, so 0 means "no required
//           re-assessment recorded", never "no change happened"
//   linked  null: no entry requires a re-assessment, or a required entry has no linked assessment yet, or links to an
//           assessment whose date is unknown, and no other entry is definitely false. false: a required entry links to
//           an assessment dated before the change. true: every required entry links to an assessment
//           dated on or after the change.
//
// The link is the operator's statement. The text sets no period for the re-assessment and requires it to follow
// the procedure of Article 38; neither is tested.
export function computeChangeReassessment({ changes = [], assessments = [] } = {}) {
  const required = currentRows(changes).filter((change) => change.reassessmentRequired === true);
  const count = required.length;
  if (!count) return { count: 0, linked: null };
  const dayOf = (value) => {
    if (value === null || value === undefined) return null;
    const instant = value instanceof Date ? value : new Date(value);
    return Number.isNaN(instant.valueOf()) ? null : instant.toISOString().slice(0, 10);
  };
  const known = Array.isArray(assessments) ? assessments : [];
  const outcomes = required.map((change) => {
    // E4: the text sets no period and no deadline for the re-assessment. A change with no linked assessment is a re-assessment
    // still to come, which is UNKNOWN; only a link that is recorded and dated before the change shows the duty missed.
    if (!change.reassessmentAssessmentId) return null;
    const changedOn = dateOnly(change.changedAt ?? null);
    const assessedOn = dayOf(known.find((row) => row?.id === change.reassessmentAssessmentId)?.evaluatedAt ?? null);
    if (!changedOn || !assessedOn) return null;
    return assessedOn >= changedOn;
  });
  return { count, linked: outcomes.includes(false) ? false : (outcomes.includes(null) ? null : true) };
}

// Article 16(1): every supplier of a component of the packaging has provided the information, evidenced by a
// SUPPLIER_ART16_INFORMATION file that was scanned clean, accepted, and has not expired on the assessment date.
// null when the packaging has no components, a component has no supplier (there is nobody to ask) or a supplier has
// provided nothing yet; false when what a supplier provided was refused or has expired.
export const SUPPLIER_INFORMATION_EVIDENCE_TYPE = 'SUPPLIER_ART16_INFORMATION';

// Evidence types whose file speaks for the supplier and not for one packaging: a statement about everything the
// supplier delivers. A file of such a type, accepted for any packaging of the supplier, counts for each packaging of
// that supplier. Every other type documents ONE packaging (a test report, an assessment, a substantiation), and a
// file accepted for packaging A must not satisfy the requirement of packaging B just because both come from the same
// supplier (review finding U3).
//   SUPPLIER_ART16_INFORMATION   Article 16(1): the supplier informs the manufacturer about its components
//   RECYCLED_CONTENT_DECLARATION the supplier's declaration of the recycled content of what it supplies, the document
//                                of the demonstration rule, whose reference data (docs/demo) gives a supplier one
//                                declaration for all of its packaging
export const SUPPLIER_WIDE_EVIDENCE_TYPES = Object.freeze(['SUPPLIER_ART16_INFORMATION', 'RECYCLED_CONTENT_DECLARATION']);

export function computeSupplierInformation({ componentSupplierIds = [], evidence = [], at = new Date() } = {}) {
  if (!componentSupplierIds.length || componentSupplierIds.some((id) => !isFilled(id))) return null;
  const instant = at instanceof Date ? at : new Date(at);
  const valid = evidence.filter((row) => row?.type === SUPPLIER_INFORMATION_EVIDENCE_TYPE
    && row.status === 'accepted' && (row.scanStatus === undefined || row.scanStatus === 'clean')
    && (!row.expiresAt || new Date(row.expiresAt) > instant));
  const outcomes = [...new Set(componentSupplierIds)].map((supplierId) => {
    if (valid.some((row) => row.supplierId === supplierId)) return true;
    const own = evidence.filter((row) => row?.type === SUPPLIER_INFORMATION_EVIDENCE_TYPE && row.supplierId === supplierId);
    // Only a file that was refused, found infected or has expired is a finding. None at all, or one still under
    // review, is not known.
    const refused = own.length > 0 && own.every((row) => row.status === 'rejected' || row.scanStatus === 'infected' || (row.expiresAt && new Date(row.expiresAt) <= instant));
    return refused ? false : null;
  });
  return outcomes.includes(false) ? false : (outcomes.includes(null) ? null : true);
}

// Article 17(2), last subparagraph: Article 15(1) and the drawing up of the Annex VII documentation cannot form
// part of the mandate. Whether they do is the statement of the person who recorded the mandate (migration 063). The
// scope is free text in any language and is not interpreted: a search for the two tasks passed "writes the documentation"
// and failed "keeps the documentation drawn up by the manufacturer".
//
// One contradiction is still caught. A scope that cites Article 15(1) without a negation, next to a statement that the
// mandate leaves it out, is for a person to resolve and is neither lawful nor a finding.
const MANDATE_CITES_ART_15_1 = /\b15\s*(?:\(\s*1\s*\)|,?\s*(?:ust\p{L}*|abs\p{L}*|par\p{L}*|§)\s*1(?!\d))/iu;
const MANDATE_NEGATION = /\b(?:not|no|never)\b|\bexclud|\bexcept|\bnie\b|wyłącz|\bohne\b|ausgenommen|ausgeschlossen|\bkein/iu;
const MANDATE_ABBREVIATION = /(?<!\p{L})(art|ust|abs|par)\./giu;

export function mandateScopeLawful({ scope = null, excludesReservedTasks = null } = {}) {
  if (excludesReservedTasks !== true) return excludesReservedTasks === false ? false : null;
  const text = isFilled(scope) ? scope.replace(MANDATE_ABBREVIATION, '$1 ') : '';
  return text.split(/[.;\n]+/u).some((sentence) => MANDATE_CITES_ART_15_1.test(sentence) && !MANDATE_NEGATION.test(sentence)) ? null : true;
}

// Article 17. `operators` are the role links of the packaging in force on the assessment date; `mandates` are the
// mandates of the tenant.
//
//   designated   null: no role recorded for the packaging. Drives applicability: appointing a representative is a
//                choice, so "none" is false and the rules are NOT_APPLICABLE, not failed.
//   mandateCurrent  null: no representative, no manufacturer recorded, or no mandate between the two. false: mandate records exist and none is in
//                   force on the assessment date with a written reference.
//   scopeLawful     the statement about the reserved tasks (see mandateScopeLawful). Mandates are not rewritten, so a
//                   later one between the same two parties replaces what an earlier one said.
export function computeAuthorisedRepresentative({ operators = [], mandates = [], at = new Date() } = {}) {
  if (!operators.length) return { designated: null, mandateCurrent: null, scopeLawful: null };
  const representatives = new Set(operators.filter((link) => link?.role === 'authorised_representative').map((link) => link.operatorId));
  if (!representatives.size) return { designated: false, mandateCurrent: null, scopeLawful: null };
  const atDate = atDateOf(at);
  // Only a mandate from a manufacturer of this packaging speaks for it: one representative can act for several
  // manufacturers. With no manufacturer recorded nobody can say whose mandate applies.
  const manufacturers = new Set(operators.filter((link) => link?.role === 'manufacturer').map((link) => link.operatorId));
  const own = mandates.filter((mandate) => representatives.has(mandate?.representativeOperatorId) && manufacturers.has(mandate.representedOperatorId));
  if (!own.length) return { designated: true, mandateCurrent: null, scopeLawful: null };
  const inForce = own.filter((mandate) => isFilled(mandate.writtenMandateReference)
    && dateOnly(mandate.validFrom) <= atDate && (!mandate.validTo || dateOnly(mandate.validTo) >= atDate));
  const judged = inForce.length ? inForce : own;
  const latest = new Map();
  for (const mandate of judged) {
    const key = `${mandate.representedOperatorId ?? ''}|${mandate.representativeOperatorId}`;
    const held = latest.get(key);
    if (!held || dateOnly(mandate.validFrom) >= dateOnly(held.validFrom)) latest.set(key, mandate);
  }
  const answers = [...latest.values()].map(mandateScopeLawful);
  const scopeLawful = answers.includes(false) ? false : (answers.includes(null) ? null : true);
  return { designated: true, mandateCurrent: inForce.length > 0, scopeLawful };
}

export const IMPORTER_VERIFICATION_KINDS = Object.freeze([
  'art_18_2_a_assessment_and_documentation', 'art_18_2_b_labelling', 'art_18_2_c_accompanying_documents', 'art_18_2_d_manufacturer_marking',
]);
export const DISTRIBUTOR_VERIFICATION_KINDS = Object.freeze([
  'art_19_2_a_producer_registered', 'art_19_2_b_labelling', 'art_19_2_c_manufacturer_and_importer_marking',
]);
const DETAIL_MEDIA = Object.freeze(['on_packaging', 'digital_data_carrier', 'accompanying_document']);

// Per operator of one role and per required check. An absent record is null and never false: nobody said the check
// failed. The latest statement decides, because an operator who found an item unsatisfied verifies it again once it has
// been put right; on one day a "not confirmed" outweighs a "confirmed".
//
//   true   the latest statement confirms the item and a confirmation was made no later than the placing on the market
//   false  the latest statement says not confirmed, or every confirmation came after the placing on the market
//   null   no statement about the item
function verificationKindOutcome(rows, placedOn) {
  if (!rows.length) return null;
  const dated = rows.map((row) => ({ confirmed: row.outcome === 'confirmed', on: dateOnly(row.verifiedOn ?? null) ?? '' }));
  // Article 18(2) asks the importer to verify before placing on the market, so what stood on that day decides. A
  // later "not confirmed" is a finding of its own; a later confirmation cannot repair the placing.
  const standing = (candidates) => {
    const last = candidates.reduce((day, row) => (row.on > day ? row.on : day), '');
    return candidates.filter((row) => row.on === last).every((row) => row.confirmed);
  };
  if (!standing(dated)) return false;
  if (!placedOn) return true;
  const before = dated.filter((row) => row.on <= placedOn);
  return before.length > 0 && standing(before);
}

function verificationOutcome(links, rows, kinds, placedOn) {
  const outcomes = links.flatMap((link) => {
    const own = currentRows(rows.filter((row) => row?.operatorId === link.operatorId));
    return kinds.map((kind) => verificationKindOutcome(own.filter((row) => row.verificationKind === kind), placedOn));
  });
  if (outcomes.includes(false)) return false;
  if (outcomes.includes(null)) return null;
  return true;
}

// Articles 18(2), 18(3) and 19(2).
//
//   importerDetailsComplete   name, trade name or trademark and a whole postal address (Article 18(3)). The medium
//                             that carries them is stated on the importer link (migration 062); a complete set whose
//                             medium nobody stated is null, never false. An operator linked twice is judged once, by
//                             any of its links that states the medium: links are append-only, so a second link is how
//                             a missing statement is added.
// Article 19(2) asks the distributor to verify before making the packaging available, which comes after the placing on
// the market. The product records no date for it, so a distributor's verification is not judged by any date.
export function computeOperatorVerifications({ operators = [], verifications = [], placedOnMarketOn = null } = {}) {
  if (!operators.length) {
    return { importerDesignated: null, importerVerificationsRecorded: null, importerDetailsComplete: null, distributorDesignated: null, distributorVerificationsRecorded: null };
  }
  const placedOn = dateOnly(placedOnMarketOn);
  const importers = operators.filter((link) => link?.role === 'importer');
  const distributors = operators.filter((link) => link?.role === 'distributor');
  const rowsOf = (role) => verifications.filter((row) => row?.operatorRole === role);

  let details = null;
  if (importers.length) {
    const outcomes = importers.map((importer) => {
      const trade = isFilled(importer.registeredTradeName) || isFilled(importer.trademark);
      const address = isFilled(importer.addressLine) && isFilled(importer.city) && isFilled(importer.countryCode);
      const medium = importers.some((link) => link.operatorId === importer.operatorId && DETAIL_MEDIA.includes(link.detailsLocation));
      // B5: a registered trade name or trademark is optional on the operator record and a business without a registered
      // mark trades under its name, so an empty field is "not recorded" (UNKNOWN), never a failure. Nothing the register
      // can hold states that the details were NOT placed, so this input is true or null.
      return isFilled(importer.legalName) && trade && address && medium ? true : null;
    });
    details = outcomes.includes(false) ? false : (outcomes.includes(null) ? null : true);
  }
  return {
    importerDesignated: importers.length > 0,
    importerVerificationsRecorded: importers.length ? verificationOutcome(importers, rowsOf('importer'), IMPORTER_VERIFICATION_KINDS, placedOn) : null,
    importerDetailsComplete: details,
    distributorDesignated: distributors.length > 0,
    distributorVerificationsRecorded: distributors.length ? verificationOutcome(distributors, rowsOf('distributor'), DISTRIBUTOR_VERIFICATION_KINDS, null) : null,
  };
}

export const EU_MEMBER_STATES = Object.freeze([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
]);
const DEEMED_MANUFACTURER_BASES = Object.freeze(['own_name_or_trademark', 'modification']);


// Article 21, second subparagraph: whether an operator "falls within the definition of micro-enterprise set out in
// Recommendation 2003/361/EC as applicable on 11 February 2025". The register (migration 057) holds the operator's own
// statement and the period it holds for; nothing here applies the Recommendation's headcount or financial limits.
//
//   true / false   a statement covers the assessment day (valid_from <= day <= valid_to) and all covering statements agree
//   null           no statement covers the day, the covering ones disagree, or the only candidate has no end date
//
// A statement with no end date is NOT read as "still valid": the migration says so in the comment of `valid_to`, and a
// status that changes with the business cannot be assumed to hold on a day nobody vouched for.
export function resolveMicroEnterpriseStatus({ statements = [], operatorId = null, at = new Date() } = {}) {
  if (!operatorId) return null;
  const day = atDateOf(at);
  const covering = currentRows(statements).filter((row) => {
    if (row?.operatorId !== operatorId || typeof row.isMicroEnterprise !== 'boolean') return false;
    const from = dateOnly(row.validFrom ?? null);
    const to = dateOnly(row.validTo ?? null);
    return from !== null && to !== null && from <= day && day <= to;
  });
  if (!covering.length) return null;
  const values = new Set(covering.map((row) => row.isMicroEnterprise));
  return values.size === 1 ? [...values][0] : null;
}

// Article 21. `operators` are the role links in force; each may carry `designationBasis` and `countryCode`. `chain` is
// the chain of custody, used to find the supplier of an importer or distributor. `facts` are the current rows of the
// deemed-manufacturer register (migration 057) and `microStatements` the current micro-enterprise statements.
//
// Where the trigger comes from. The register is the source: an importer or distributor states that it places the
// packaging on the market under its own name or trademark, or that it modified packaging already placed on the market
// "in a way that could affect compliance". `packaging_operators.designation_basis` (migration 045) can be set on a
// manufacturer link only, so it can never sit on the importer's or distributor's own link; it is still read, for a
// party that holds a manufacturer link with a basis, because that is what the column was written to say.
//
//   trigger        true:  a fact of the first kind is recorded, or a modification is recorded with the operator's
//                         statement that it could affect compliance, or a manufacturer link carries a basis.
//                  false: roles are recorded and no importer or distributor is among them and no fact is recorded, or
//                         every importer/distributor is stated not to have triggered it (a modification recorded with
//                         "could not affect compliance", or basis 'none').
//                  null:  no role and no fact recorded, or an importer/distributor with nothing stated, or a
//                         modification whose effect is not stated. Drives applicability.
//   assigned       null when the trigger does not hold or no operator role is recorded. Otherwise the manufacturer role
//                  must sit with the importer/distributor itself or, where it is a micro-enterprise and its supplier is
//                  in the Union, with the supplier. Where the micro-enterprise status is not established and the two
//                  readings disagree, null.
//   factCount      number of current facts that bear on the assessment day (a real count; 0 = none). No rule compares
//                  it; it is recorded so the snapshot shows what the trigger rests on.
export function computeDeemedManufacturer({ operators = [], chain = [], facts = [], microStatements = [], at = new Date() } = {}) {
  const day = atDateOf(at);
  const recorded = currentRows(facts).filter((fact) => {
    if (!fact || !fact.operatorId) return false;
    const occurred = dateOnly(fact.occurredOn ?? null);
    return occurred === null || occurred <= day;
  });
  const factCount = recorded.length;
  if (!operators.length && !factCount) return { trigger: null, assigned: null, factCount };

  // One entry per importer or distributor, from the role links and from the facts.
  const parties = new Map();
  const party = (operatorId) => {
    if (!parties.has(operatorId)) parties.set(operatorId, { operatorId, positive: false, negative: false, undecided: false, link: null });
    return parties.get(operatorId);
  };
  for (const link of operators) {
    if (link?.role === 'importer' || link?.role === 'distributor') {
      const entry = party(link.operatorId);
      entry.link = entry.link ?? link;
      if (DEEMED_MANUFACTURER_BASES.includes(link.designationBasis)) entry.positive = true;
      else if (link.designationBasis === 'none') entry.negative = true;
      else if (!recorded.some((fact) => fact.operatorId === link.operatorId)) entry.undecided = true;
    } else if (link?.role === 'manufacturer' && DEEMED_MANUFACTURER_BASES.includes(link.designationBasis)) {
      party(link.operatorId).positive = true;
    }
  }
  for (const fact of recorded) {
    const entry = party(fact.operatorId);
    if (fact.triggerKind === 'own_name_or_trademark') entry.positive = true;
    else if (fact.triggerKind === 'modification_of_placed_packaging') {
      if (fact.modificationCouldAffectCompliance === true) entry.positive = true;
      else if (fact.modificationCouldAffectCompliance === false) entry.negative = true;
      else entry.undecided = true;
    }
  }
  const entries = [...parties.values()];
  const triggering = entries.filter((entry) => entry.positive);
  let trigger = null;
  if (triggering.length) trigger = true;
  else if (!entries.length) trigger = false;
  else if (entries.every((entry) => entry.negative && !entry.undecided)) trigger = false;
  if (trigger !== true || !operators.length) return { trigger, assigned: null, factCount };

  const manufacturerIds = new Set(operators.filter((link) => link.role === 'manufacturer').map((link) => link.operatorId));
  const outcomes = triggering.map((reseller) => {
    const itself = manufacturerIds.has(reseller.operatorId);
    const supply = chain.filter((step) => step?.toOperatorId === reseller.operatorId)
      .sort((a, b) => String(dateOnly(b.transferredOn)).localeCompare(String(dateOnly(a.transferredOn))))[0] ?? null;
    const supplier = supply ? operators.find((link) => link.operatorId === supply.fromOperatorId) ?? null : null;
    const supplierCountry = supplier?.countryCode ?? supply?.fromCountryCode ?? null;
    const supplierInUnion = !supply ? null : (supplierCountry ? EU_MEMBER_STATES.includes(supplierCountry) : null);
    const supplierHoldsRole = supply ? manufacturerIds.has(supply.fromOperatorId) : false;
    // The statement register decides; a status carried on the link itself (older callers) is the fallback.
    const statement = resolveMicroEnterpriseStatus({ statements: microStatements, operatorId: reseller.operatorId, at });
    const micro = statement ?? (typeof reseller.link?.isMicroEnterprise === 'boolean' ? reseller.link.isMicroEnterprise : null);
    if (micro === false) return itself;
    const microReading = supplierInUnion === false ? itself : (supplierInUnion === true ? supplierHoldsRole : null);
    if (micro === true) return microReading;
    return microReading === itself ? itself : null;
  });
  const assigned = outcomes.includes(false) ? false : (outcomes.includes(null) ? null : true);
  return { trigger, assigned, factCount };
}

// ---------------------------------------------------------------------------------------------------------
// Article 22: identification of economic operators
// ---------------------------------------------------------------------------------------------------------

// Article 22(1): an economic operator provides, on request, the identity of whoever supplied it with the packaging and
// whoever it supplied. Article 22(2): it must be able to do so for 5 years (single-use) or 10 years (reusable) from the
// date of the supply. Migration 058 stores `reusability` on each transfer and generates `retain_until` from it.
//
// `transfers` are the chain-of-custody rows (the table has no corrections, so every row counts); `operators` are the role
// links in force; `reusable` is what the packaging record states (true / false / null).
//
//   recorded            null   no transfer is recorded on or before the assessment day: nothing to judge, not a finding
//                       false  transfers exist but an importer or a distributor linked to the packaging receives none:
//                              the identity of whoever supplied that operator (Article 22(1)(a)) is not recorded
//                       true   transfers exist and every importer and distributor linked to the packaging receives one
//   retentionObserved   null   no transfer, or a transfer whose reusability is not stated (no period is computed, and
//                              none is invented) and none is shorter than required
//                       false  a transfer's recorded period ends before the period the packaging's reusability requires
//                              (a packaging stated reusable whose transfer was recorded single-use gets 5 years, not 10)
//                       true   every transfer carries a period at least as long as required
//   transferCount       real count of the transfers considered
//
// What this cannot show: that the identity can in fact be produced "upon request", that the record is accurate, or
// that every supply the operator made is recorded. The table is append-only, so a record that exists is kept; the only
// breach the product can see is a period recorded shorter than the Article allows.
export function computeChainOfCustody({ transfers = [], operators = [], reusable = null, at = new Date() } = {}) {
  const day = atDateOf(at);
  const considered = (Array.isArray(transfers) ? transfers : []).filter((row) => {
    const on = dateOnly(row?.transferredOn ?? null);
    return on !== null && on <= day;
  });
  const transferCount = considered.length;
  if (!transferCount) return { recorded: null, retentionObserved: null, retentionOfSupplierInformationObserved: null, transferCount };

  const receivers = new Set(considered.map((row) => row.toOperatorId));
  const downstream = operators.filter((link) => link?.role === 'importer' || link?.role === 'distributor');
  // A linked importer or distributor with no transfer to it recorded is a gap in the record, not a finding: the register holds what the operator
  // entered, and the supply to that operator may simply not be entered yet (review R1c, C1).
  const recorded = downstream.every((link) => receivers.has(link.operatorId)) ? true : null;

  const required = reusable === true ? 10 : (reusable === false ? 5 : null);
  const outcomeOf = (row) => {
    const years = row.reusability === 'reusable' ? 10 : (row.reusability === 'single_use' ? 5 : null);
    if (years === null) return null;
    const end = dateOnly(row.retainUntil ?? null);
    const needed = addYears(row.transferredOn, required ?? years);
    if (!end || !needed) return null;
    return end >= needed;
  };
  const verdict = (outcomes) => (!outcomes.length ? null : (outcomes.includes(false) ? false : (outcomes.includes(null) ? null : true)));
  // As released: every transfer is judged.
  const retentionObserved = verdict(considered.map(outcomeOf));
  // Article 22(2) sets the retention period for "the information referred to in paragraph 1, point (a)" only: the identity of whoever supplied the
  // operator. The identity of the recipients, point (b), has no period in the text. A transfer therefore counts here only where its receiver is an
  // operator linked to the packaging, whose own supplier it records; a shorter period on a transfer to someone outside the chain is not a finding.
  const linked = new Set(operators.map((link) => link?.operatorId).filter(Boolean));
  const retentionOfSupplierInformationObserved = verdict(considered.filter((row) => linked.has(row.toOperatorId)).map(outcomeOf));
  return { recorded, retentionObserved, retentionOfSupplierInformationObserved, transferCount };
}

// ---------------------------------------------------------------------------------------------------------
// Article 5(1): an assessment of substances of concern exists
// ---------------------------------------------------------------------------------------------------------

export const SUBSTANCES_ASSESSMENT_EVIDENCE_TYPE = 'SUBSTANCES_OF_CONCERN_ASSESSMENT';

// Article 5(1) sets a duty of result without a number ("minimised"), so the product tests that an assessment is on
// record and says what it concluded, never that the conclusion is right.
//
// `assessments` and `items` are the current rows of migration 060; `evidence` the files they point to
// ({ id, type, status, scanStatus, expiresAt }). The latest assessment dated on or before the assessment day decides.
//
//   null   no assessment is recorded, or the file it points to is still waiting for review or a scan
//   false  the record is incomplete on its own terms: no file is linked, the file is of another type, rejected, infected
//          or expired, or the outcome is "substances identified" while no substance is named or no measure is stated
//   true   an assessment is recorded, backed by an accepted, clean, unexpired file of the Article 5(1) type, and an
//          outcome of "substances identified" names its substances and the measures taken
export function computeSubstancesAssessment({ assessments = [], items = [], evidence = [], at = new Date() } = {}) {
  const day = atDateOf(at);
  const candidates = currentRows(assessments)
    .filter((row) => { const on = dateOnly(row?.assessedOn ?? null); return on !== null && on <= day; })
    .sort((a, b) => String(dateOnly(a.assessedOn)).localeCompare(String(dateOnly(b.assessedOn))) || Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const latest = candidates[candidates.length - 1] ?? null;
  if (!latest) return null;
  if (latest.outcome === 'substances_identified') {
    const named = currentRows(items).filter((item) => item?.assessmentId === latest.id);
    if (!named.length || !isFilled(latest.measuresDescription)) return false;
  }
  // E3: no file named at all is missing evidence, which is not a failed assessment: unknown, never false.
  if (!latest.evidenceId) return null;
  const file = evidence.find((row) => row?.id === latest.evidenceId) ?? null;
  if (!file || file.type !== SUBSTANCES_ASSESSMENT_EVIDENCE_TYPE) return false;
  if (file.status === 'rejected' || file.scanStatus === 'infected' || (file.expiresAt && new Date(file.expiresAt) <= new Date(`${day}T00:00:00.000Z`))) return false;
  if (file.status !== 'accepted' || file.scanStatus !== 'clean') return null;
  return true;
}

// The recorded content of the latest assessment of Article 5(1), apart from the file it points to. false only where the assessment records the
// outcome "substances identified" and names no substance or states no measure: a stated deficiency of the record itself. A file that is expired,
// rejected or infected is a state of the file, not a finding about the substances, so it never gives false here. null: no assessment, or none
// dated on or before the day. true: the content is complete.
export function computeSubstancesAssessmentContent({ assessments = [], items = [], at = new Date() } = {}) {
  const day = atDateOf(at);
  const candidates = currentRows(assessments)
    .filter((row) => { const on = dateOnly(row?.assessedOn ?? null); return on !== null && on <= day; })
    .sort((a, b) => String(dateOnly(a.assessedOn)).localeCompare(String(dateOnly(b.assessedOn))) || Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const latest = candidates[candidates.length - 1] ?? null;
  if (!latest) return null;
  if (latest.outcome !== 'substances_identified') return true;
  const named = currentRows(items).filter((item) => item?.assessmentId === latest.id);
  return named.length > 0 && isFilled(latest.measuresDescription);
}

// ---------------------------------------------------------------------------------------------------------
// Article 11(1): conditions for packaging to be considered reusable
// ---------------------------------------------------------------------------------------------------------

export const REUSE_CONDITION_KINDS = Object.freeze([
  'art_11_1_a_reuse_objective', 'art_11_1_b_rotations_designed', 'art_11_1_c_health_safety_hygiene', 'art_11_1_d_emptied_without_damage',
  'art_11_1_e_refill_keeps_quality_and_safety', 'art_11_1_f_reconditioning_annex_vi_part_b', 'art_11_1_g_labels_and_information',
  'art_11_1_h_handling_without_risk', 'art_11_1_i_recyclable_art_6',
]);

// Article 11(1): packaging "shall be considered to be reusable where it fulfils all of the following requirements" (a)
// to (i). `conditions` are the current rows of migration 059, one per condition, each the operator's statement that the
// condition is met or not. The minimum number of rotations that point (b) will need comes from a delegated act under
// Article 11(2); nothing here compares a number of rotations, and none is invented.
//
//   allMet null   none is stated as not met and at least one of the nine is not recorded: an absent statement is not a
//                 statement that the condition fails
//          false  a recorded condition is stated as not met
//          true   all nine conditions are recorded as met
export function computeReuseConditions({ conditions = [], at = new Date() } = {}) {
  const day = atDateOf(at);
  const stated = currentRows(conditions).filter((row) => { const on = dateOnly(row?.statedOn ?? null); return on !== null && on <= day; });
  if (!stated.length) return { allMet: null, recordedCount: 0 };
  const byKind = new Map(stated.map((row) => [row.conditionKind, row.conditionMet]));
  const anyNotMet = [...byKind.values()].some((met) => met === false);
  const complete = REUSE_CONDITION_KINDS.every((kind) => byKind.get(kind) === true);
  return { allMet: anyNotMet ? false : (complete ? true : null), recordedCount: byKind.size };
}

// ---------------------------------------------------------------------------------------------------------
// Article 7(1): the category that selects the recycled-content minimum
// ---------------------------------------------------------------------------------------------------------

// The vocabulary of `packaging.contact_sensitivity`. The column has no CHECK on purpose (migration 043: "the vocabulary
// belongs to a rule package"), so this is the vocabulary of the K1 package; any other text is "not established".
export const CONTACT_SENSITIVITY_VOCABULARY = Object.freeze({
  sensitive: Object.freeze(['contact-sensitive', 'sensitive']),
  nonSensitive: Object.freeze(['non-sensitive', 'not-sensitive', 'not-contact-sensitive', 'non-contact-sensitive']),
});

// Article 16(2): whether the packaging is contact-sensitive. true when it is recorded as food contact or its record says contact-sensitive; false
// only when BOTH are recorded as not contact-sensitive; otherwise null (a missing statement is not a no).
export function computeContactSensitivePackaging({ foodContact = null, contactSensitivity = null } = {}) {
  const recorded = contactSensitivityOf(contactSensitivity);
  if (foodContact === true || recorded === true) return true;
  if (foodContact === false && recorded === false) return false;
  return null;
}

function contactSensitivityOf(value) {
  if (typeof value !== 'string') return null;
  const normal = value.trim().toLowerCase().replace(/[\s_]+/gu, '-');
  if (CONTACT_SENSITIVITY_VOCABULARY.sensitive.includes(normal)) return true;
  if (CONTACT_SENSITIVITY_VOCABULARY.nonSensitive.includes(normal)) return false;
  return null;
}

// Whether the packaging has a plastic part: true when a component of a plastic material is on the approved bill of
// materials, false when every component is stated not to be plastic, null when the bill is empty or a component's
// plastic status is not stated and no plastic component is known. Used by Annex V (Article 25) and by Article 7.
export function computePlasticPresence({ lines = [] } = {}) {
  if (lines.some((line) => line?.isPlastic === true)) return true;
  if (!lines.length || lines.some((line) => line?.isPlastic === null || line?.isPlastic === undefined)) return null;
  return false;
}

// Whether PET is "the major component" of the plastic part. "Major" is not defined in the text, so two readings are
// computed - a majority of the plastic mass, and the largest single polymer - and a value is returned only where both
// agree. Polymer codes are matched as the text "PET" (case-insensitive); a plastic line with no polymer code is
// "not established" and can only be ignored when the answer is the same whatever it turns out to be.
function petIsMajor(plasticLines) {
  let total = 0;
  let pet = 0;
  let unknown = 0;
  const others = new Map();
  for (const line of plasticLines) {
    const mass = lineMassGrams(line);
    if (mass === null) return null;
    total += mass;
    const code = typeof line.polymerCode === 'string' ? line.polymerCode.trim().toUpperCase() : '';
    if (!code) unknown += mass;
    else if (code === 'PET') pet += mass;
    else others.set(code, (others.get(code) ?? 0) + mass);
  }
  const maxOther = Math.max(0, ...others.values());
  if (pet * 2 > total) return true;
  if ((pet + unknown) * 2 <= total && pet + unknown < maxOther) return false;
  return null;
}

// Article 7(1) fixes four minimum shares by category and the engine compares one check with one literal, so the K1
// package carries one rule per category and each rule applies only where this value is its own.
//
//   'contact_sensitive_pet'                    (a) contact-sensitive, PET the major component, not a bottle
//   'contact_sensitive_other_plastic'          (b) contact-sensitive, other plastic, not a bottle
//   'single_use_plastic_beverage_bottle'       (c)
//   'other_plastic'                            (d) plastic packaging that is none of (a) to (c)
//   'excluded_no_plastic_part'                 Article 7(1) speaks of "any plastic part": there is none
//   'excluded_plastic_below_5_percent'         Article 7(5), point (b): plastic part "representing less than 5 % of the
//                                              total weight of the whole packaging unit"
//   null                                       the data does not decide it: a component's plastic status or mass, the
//                                              total mass, the beverage-bottle fact, the contact sensitivity or the
//                                              polymer of a plastic component is not established
//
// The exclusions of Article 7(4) (medicinal products, medical devices, compostable plastic, dangerous goods, infant
// food) and of Article 7(5), point (a) (food contact where the recycled content threatens health) are not in the data
// and are not applied; the K1 rules say so.
export function computeRecycledContentCategory({ lines = [], totalMassG = null, singleUseBeverageBottle = null, contactSensitivity = null } = {}) {
  if (!lines.length) return { category: null, reason: 'no_bill_of_materials' };
  if (lines.some((line) => line?.isPlastic === null || line?.isPlastic === undefined)) return { category: null, reason: 'plastic_status_not_stated' };
  const plasticLines = lines.filter((line) => line.isPlastic === true);
  if (!plasticLines.length) return { category: 'excluded_no_plastic_part', reason: null };
  const plasticMass = plasticLines.map(lineMassGrams);
  if (plasticMass.includes(null)) return { category: null, reason: 'line_mass_missing' };
  const plasticTotal = plasticMass.reduce((sum, mass) => sum + mass, 0);
  const total = Number(totalMassG);
  if (!(total > 0)) return { category: null, reason: 'total_mass_not_established' };
  // Article 7(5), point (b): "any plastic part representing less than 5 % of the total weight of the whole packaging unit". When every plastic part is
  // below that line the Article does not reach any of them, even if together they weigh 5 % or more.
  if (plasticMass.every((mass) => mass / total < 0.05)) return { category: 'excluded_plastic_below_5_percent', reason: null };
  if (singleUseBeverageBottle === true) return { category: 'single_use_plastic_beverage_bottle', reason: null };
  if (singleUseBeverageBottle !== false) return { category: null, reason: 'single_use_beverage_bottle_not_stated' };
  const sensitive = contactSensitivityOf(contactSensitivity);
  if (sensitive === null) return { category: null, reason: 'contact_sensitivity_not_established' };
  if (sensitive === false) return { category: 'other_plastic', reason: null };
  const pet = petIsMajor(plasticLines);
  if (pet === null) return { category: null, reason: 'pet_major_component_not_established' };
  return { category: pet ? 'contact_sensitive_pet' : 'contact_sensitive_other_plastic', reason: null };
}

// ---------------------------------------------------------------------------------------------------------
// Article 25 and Annex V: restricted packaging formats
// ---------------------------------------------------------------------------------------------------------

const and3 = (...values) => (values.includes(false) ? false : (values.includes(null) || values.includes(undefined) ? null : true));
const or3 = (...values) => (values.includes(true) ? true : (values.includes(null) || values.includes(undefined) ? null : false));
const not3 = (value) => (value === null || value === undefined ? null : !value);
const boolOrNull = (value) => (typeof value === 'boolean' ? value : null);

// Annex V row 2 "less than 1,5 kg"; Article 3: very lightweight plastic carrier bags have a "wall thickness below 15
// microns". Both figures are the text's own, read here because the register stores the raw numbers.
const ANNEX_V_ROW_2_LIMIT_G = 1500;
const VERY_LIGHTWEIGHT_LIMIT_MICRONS = 15;

export const FORMAT_CLASS_ROWS = Object.freeze({
  annex_v_1_single_use_plastic_grouped: 1,
  annex_v_2_fresh_fruit_vegetables_unprocessed: 2,
  annex_v_3_horeca_filled_and_consumed_on_premises: 3,
  annex_v_4_horeca_individual_portions: 4,
  annex_v_5_accommodation_individual_booking: 5,
  annex_v_6_very_lightweight_carrier_bag: 6,
});

// Whether one classification row describes a packaging in a format Annex V restricts: true, false, or null where the
// features the row needs are not stated. Three-valued throughout: a feature nobody stated never counts as "no".
// Rows 1 to 4 and 6 are about single-use plastic and row 5 about single-use packaging of any material, so the
// packaging's own `reusable` flag and plastic presence are read here and not copied into the register.
function annexVRowRestricted(row, { singleUse, plastic }) {
  if (row.formatClass === 'not_listed_in_annex_v') return false;
  const number = FORMAT_CLASS_ROWS[row.formatClass];
  if (!number) return null;
  const prerequisites = number === 5 ? [singleUse] : [singleUse, plastic];
  let features;
  switch (number) {
    case 1: features = [boolOrNull(row.groupedForConveniencePurchase), not3(boolOrNull(row.groupedNecessaryForHandling))]; break;
    case 2: {
      const mass = row.prepackedContentMassG === null || row.prepackedContentMassG === undefined ? null : Number(row.prepackedContentMassG);
      features = [boolOrNull(row.unprocessedFreshFruitVegetables), mass === null || !Number.isFinite(mass) ? null : mass < ANNEX_V_ROW_2_LIMIT_G];
      break;
    }
    case 3: features = [boolOrNull(row.filledAndConsumedOnPremises), boolOrNull(row.horecaEstablishmentHasDrinkingWater)]; break;
    case 4: features = [boolOrNull(row.individualPortionCondiment), not3(boolOrNull(row.providedWithTakeawayReadyFood)), not3(boolOrNull(row.medicalIndividualisedCareSetting))]; break;
    case 5: features = [boolOrNull(row.accommodationIndividualBookingOnly)]; break;
    default: {
      // The class itself says "very lightweight carrier bag"; a stated thickness can only contradict it.
      const thickness = row.wallThicknessMicrons === null || row.wallThicknessMicrons === undefined ? null : Number(row.wallThicknessMicrons);
      const below = thickness === null || !Number.isFinite(thickness) ? true : thickness < VERY_LIGHTWEIGHT_LIMIT_MICRONS;
      features = [below, not3(boolOrNull(row.requiredForHygiene)), not3(boolOrNull(row.looseFoodWastagePrevention))];
    }
  }
  return and3(...prerequisites, ...features);
}

// Whether one derogation record allows the packaging to be placed on the market on the assessment day. Only the two
// kinds whose effect is `placing_on_market_permitted` can: Article 25(2) records a Member State keeping a restriction,
// which restricts and never allows. A national measure with no start or no end date cannot be shown to be in force on
// the day (migration 061: "NULL = no end stated, which is not read as still in force"), so it is `null`.
function derogationAllows(derogation, { statements, day, at }) {
  if (derogation.effect !== 'placing_on_market_permitted') return false;
  const from = dateOnly(derogation.inForceFrom ?? null);
  const to = dateOnly(derogation.inForceTo ?? null);
  let period = null;
  if ((from !== null && from > day) || (to !== null && to < day)) period = false;
  else if (from !== null && to !== null) period = true;
  if (derogation.kind !== 'art_25_4_micro_enterprise_allowance') return period;
  // Article 25(4) reaches only "the formats and for the uses listed in point 3 of Annex V"; a record of the allowance on any
  // other row is no derogation, whatever the register's own check let through (E8).
  if (Number(derogation.annexVRow) !== 3) return false;
  // Article 25(4): the allowance is for a micro-enterprise, and only where it "has been demonstrated that it is not
  // technically feasible not to use such packaging or to obtain access to infrastructure that is necessary for the
  // functioning of a re-use system". The text joins the two limbs with "or".
  const micro = resolveMicroEnterpriseStatus({ statements, operatorId: derogation.microEnterpriseOperatorId, at });
  const avoid = boolOrNull(derogation.technicallyInfeasibleToAvoid);
  const access = boolOrNull(derogation.technicallyInfeasibleToAccessReuseInfrastructure);
  return and3(period, micro, or3(avoid, access));
}

// Article 25(1) with Annex V: from 1 January 2030 economic operators "shall not place on the market packaging in the
// formats and for the uses listed in Annex V". One verdict per packaging: it is the packaging that is in a restricted
// format, and a Member State's derogation covers only that State, so the verdict is built State by State and a single
// uncovered State decides FAIL.
//
//   restricted            true / false / null: whether the packaging is in a format Annex V restricts
//   unexemptedMarkets     the Member States where it is placed on the market in a restricted format with no derogation
//                         that is shown to be in force; [] when none; null when the answer is not established
//   unexemptedMarketCount the length of the list, or null (a State whose derogation cannot be shown makes the count null
//                         unless another State is already uncovered, in which case the uncovered States are the finding)
//   undeterminedMarkets   the States whose derogation could not be established either way (named, never counted as covered)
//
// Not modelled: Article 25(2) (a State maintaining a restriction on packaging of a material Annex V does not list - a
// national rule, not this Regulation's), Article 25(3) (without prejudice to Article 9(2), point (b)), and which fruits
// and vegetables the Article 25(6) guidelines exclude from row 2.
export function computeProhibitedFormats({ classifications = [], derogations = [], markets = [], reusable = null, plasticPresent = null, microStatements = [], at = new Date() } = {}) {
  const day = atDateOf(at);
  const rows = currentRows(classifications);
  const context = { singleUse: reusable === null || reusable === undefined ? null : !reusable, plastic: plasticPresent };
  const states = rows.map((row) => ({ row, restricted: annexVRowRestricted(row, context) }));
  let restricted = null;
  if (states.some((entry) => entry.restricted === true)) restricted = true;
  else if (states.length && states.every((entry) => entry.restricted === false)) restricted = false;
  if (restricted === false) return { restricted, unexemptedMarkets: [], unexemptedMarketCount: 0, undeterminedMarkets: [] };
  if (restricted === null) return { restricted, unexemptedMarkets: null, unexemptedMarketCount: null, undeterminedMarkets: [] };

  const countries = [...new Set((Array.isArray(markets) ? markets : []).filter((code) => EU_MEMBER_STATES.includes(code)))].sort();
  if (!countries.length) return { restricted, unexemptedMarkets: null, unexemptedMarketCount: null, undeterminedMarkets: [] };
  const current = currentRows(derogations);
  const unexempted = [];
  const undetermined = [];
  for (const country of countries) {
    // A row that may be restricted counts as well: it is covered only by a derogation, and without one the State is
    // undetermined. Leaving it out let an exempted row hide an undecided one.
    const rowStates = states.map((entry) => {
      const number = FORMAT_CLASS_ROWS[entry.row.formatClass];
      const candidates = current.filter((item) => item.countryCode === country && Number(item.annexVRow) === number);
      return or3(not3(entry.restricted), ...candidates.map((item) => derogationAllows(item, { statements: microStatements, day, at })));
    });
    const state = and3(...rowStates);
    if (state === false) unexempted.push(country);
    else if (state === null) undetermined.push(country);
  }
  const count = unexempted.length ? unexempted.length : (undetermined.length ? null : 0);
  return { restricted, unexemptedMarkets: count === null ? null : unexempted, unexemptedMarketCount: count, undeterminedMarkets: undetermined };
}

export * from './derogations.mjs';
export * from './claim-minimums.mjs';
