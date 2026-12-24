// The level of a packaging for the rules that scope by level.
//
// A packaging of an installation made before the level was recorded has only `packaging_type`. Four values of that type are
// exactly the four levels (sales, grouped, transport, ecommerce) and mean nothing else, so the level is taken from the type and
// the input says so (`packagingLevelSource`). Any other type (for instance "reusable", which is not a level) gives no level: the
// rules that scope by level then answer UNKNOWN naming `packagingLevel`, and never leave the packaging out of scope in silence.
// A level that is recorded wins, unless the type is one of the four levels and names another: the two records contradict each other, and the rules
// that scope by level answer UNKNOWN naming `packagingLevel` (the input says `contradicts_packaging_type`), never NOT_APPLICABLE and never the verdict of one
// of the two records chosen silently.

import { PACKAGING_LEVELS } from '@openppwr/rule-packages';

export const LEVEL_SOURCE_RECORDED = 'recorded';
export const LEVEL_SOURCE_FROM_TYPE = 'derived_from_packaging_type';
export const LEVEL_SOURCE_CONTRADICTION = 'contradicts_packaging_type';

export function packagingLevelOf({ packaging_level: level = null, packaging_type: type = null } = {}) {
  if (level !== null && level !== undefined && level !== '') {
    if (typeof type === 'string' && PACKAGING_LEVELS.includes(type) && type !== level) return { level: null, source: LEVEL_SOURCE_CONTRADICTION };
    return { level, source: LEVEL_SOURCE_RECORDED };
  }
  if (typeof type === 'string' && PACKAGING_LEVELS.includes(type)) return { level: type, source: LEVEL_SOURCE_FROM_TYPE };
  return { level: null, source: null };
}
