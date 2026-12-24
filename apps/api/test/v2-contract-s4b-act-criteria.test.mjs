// The `/v2` contract of the act-criteria list, over the real `/v1` handler: with an empty dictionary and with one adopted act.

import { test } from 'node:test';
import { S4B_ACT_CRITERIA_DESCRIPTORS } from '../src/v2-contract-s4b-act-criteria.mjs';
import { runCase } from './v2-contract-fixture.mjs';

for (const [label, rows] of [['no adopted act', []], ['one adopted act', [{ act_id: 'ACT-IMPL-12-6-7' }]]]) {
  test(`GET /v2/act-criteria (${label}) answers what its contract says and refuses the roles /v2 refuses`, async () => {
    await runCase(S4B_ACT_CRITERIA_DESCRIPTORS, { key: 'GET /v2/act-criteria', expectItems: false, responders: [[/FROM commission_act_references/u, rows]] });
  });
}
