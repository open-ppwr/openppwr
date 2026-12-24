// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the append-only registers whose `/v1` path starts with h-z or hangs from a packaging at a segment
// before n: deemed-manufacturer facts, EPR references, format classifications and derogations, and the reuse systems of a
// tenant. Each descriptor is built from the register's own `shape`, so the contract and the engine cannot drift apart. PUT and
// DELETE on these paths only refuse (405) and are not mirrored.

import { eprReferences, deemedManufacturerFacts, reuseSystems } from './producer-facts-service.mjs';
import { formatClassifications, formatDerogations } from './restricted-formats-service.mjs';
import { registerRouteDescriptor } from './v2-shapes.mjs';

const pair = (path, register, { read = 'read', write, subject, name }) => ({
  [`GET ${path}`]: registerRouteDescriptor(register, { kind: 'list', permission: read, subject, name }),
  [`POST ${path}`]: registerRouteDescriptor(register, { kind: 'record', permission: write, subject, name }),
});

export const S4B_REGISTERS_DESCRIPTORS = Object.freeze({
  ...pair('/v2/packaging/:id/deemed-manufacturer-facts', deemedManufacturerFacts, { write: 'gap:manage', subject: 'packaging', name: 'deemed-manufacturer-facts' }),
  ...pair('/v2/packaging/:id/epr-references', eprReferences, { write: 'packaging:write', subject: 'packaging', name: 'epr-references' }),
  ...pair('/v2/packaging/:id/format-classifications', formatClassifications, { write: 'packaging:write', subject: 'packaging', name: 'format-classifications' }),
  ...pair('/v2/packaging/:id/format-derogations', formatDerogations, { write: 'gap:manage', subject: 'packaging', name: 'format-derogations' }),
  ...pair('/v2/reuse-systems', reuseSystems, { write: 'packaging:write', subject: 'tenant', name: 'reuse-systems' }),
});
