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
  }

  if (reason) {
    return { plasticMassG: null, recycledPlasticMassG: null, recycledSharePlastic: null, status: 'INDETERMINATE', indeterminateReason: reason, linesWithoutData: linesWithoutData.filter(Boolean).sort() };
  }
  if (plasticMassG <= 0) {
    // Not zero per cent. A packaging with no plastic has no plastic share, and reporting 0 would place it
    // at the bottom of a scale it is not on.
    return { plasticMassG: 0, recycledPlasticMassG: 0, recycledSharePlastic: null, status: 'NOT_APPLICABLE', indeterminateReason: 'no_plastic_components', linesWithoutData: [] };
  }
  return {
    plasticMassG: round(plasticMassG),
    recycledPlasticMassG: round(recycledMassG),
    recycledSharePlastic: Number(((recycledMassG / plasticMassG) * 100).toFixed(6)),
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
