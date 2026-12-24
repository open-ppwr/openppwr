// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptor of the list of criteria that wait for a Commission act (`loadActCriteria`, `act-criteria-service.mjs`). The
// list is information only: it names the twelve positions and the acts each one waits for, and gives no verdict.

import { DAY, closed, enumOf, recordDescriptor, text, nullable } from './v2-contract-s4b-kit.mjs';
import { array } from './v2-shapes.mjs';
import { ACT_ASSESSMENT_PROVISIONS } from '../../../packages/packaging-master/src/act-criteria.mjs';

const ACT_ID = { type: 'string', minLength: 1, maxLength: 64 };

export const S4B_ACT_CRITERIA_DESCRIPTORS = Object.freeze({
  'GET /v2/act-criteria': recordDescriptor({
    summary: 'List the criteria of the Regulation that wait for a Commission act, the act each waits for and whether the act is in the dictionary of adopted acts',
    permission: 'read',
    schema: closed({
      adoptedActIds: array(ACT_ID),
      positions: array(closed({
        positionId: text(64, { minLength: 1 }), citation: text(256, { minLength: 1 }),
        assessmentProvision: nullable(enumOf(Object.keys(ACT_ASSESSMENT_PROVISIONS))),
        state: enumOf(['open_for_assessment', 'waits_for_act']),
        waitsFor: array(closed({ actId: ACT_ID, title: text(512, { minLength: 1 }), citation: text(256, { minLength: 1 }), dueDate: DAY })),
      })),
      informationOnly: { type: 'boolean' },
    }),
  }),
});
