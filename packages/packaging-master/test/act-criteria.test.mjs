import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { ACT_ASSESSMENT_PROVISIONS, ACT_CRITERION_POSITIONS, ACT_TITLES, describeActCriteria } from '../src/act-criteria.mjs';

const register = JSON.parse(readFileSync(fileURLToPath(new URL('../../../scripts/validation/ppwr-obligations.json', import.meta.url)), 'utf8'));

test('twelve positions, each with an act, and seven slots', () => {
  assert.equal(ACT_CRITERION_POSITIONS.length, 12);
  assert.equal(Object.keys(ACT_ASSESSMENT_PROVISIONS).length, 7);
  assert.equal(new Set(ACT_CRITERION_POSITIONS.map((position) => position.positionId)).size, 12);
});

test('the table follows the obligations register: the same acts per position, each act not adopted, with the title and due date of the register', () => {
  for (const position of ACT_CRITERION_POSITIONS) {
    const entry = register.obligations.find((candidate) => candidate.id === position.positionId);
    assert.ok(entry, `${position.positionId} is in the register`);
    assert.equal(entry.status, 'AWAITING_ACT', position.positionId);
    assert.deepEqual([...position.actIds].sort(), entry.actDependency.map((dependency) => dependency.id).sort(), `${position.positionId} acts`);
    assert.ok(entry.actDependency.every((dependency) => dependency.supplies === 'criterion'), `${position.positionId} waits for a criterion`);
    assert.equal(position.citation, entry.provision.citation, `${position.positionId} citation`);
  }
  for (const [id, title] of Object.entries(ACT_TITLES)) {
    const act = register.commissionActs.find((candidate) => candidate.id === id);
    assert.ok(act, `${id} is in the register`);
    assert.equal(act.adopted, false, `${id} is not adopted: once it is, the dictionary gets a row and this table follows`);
    assert.equal(act.dueDate, title.dueDate, `${id} due date`);
    assert.equal(act.provision, title.citation, `${id} provision`);
  }
});

test('each slot names acts the register knows, and each position slot is one of the seven', () => {
  for (const [provision, slot] of Object.entries(ACT_ASSESSMENT_PROVISIONS)) {
    for (const id of slot.actIds) assert.ok(ACT_TITLES[id], `${provision}: ${id}`);
  }
  for (const position of ACT_CRITERION_POSITIONS.filter((item) => item.assessmentProvision !== null)) {
    assert.ok(ACT_ASSESSMENT_PROVISIONS[position.assessmentProvision], position.positionId);
    assert.deepEqual([...ACT_ASSESSMENT_PROVISIONS[position.assessmentProvision].actIds].sort(), [...position.actIds].sort(), `${position.positionId} slot acts equal position acts`);
  }
});

test('with an empty dictionary every position waits for its act(s); there is no result and no verdict in the answer', () => {
  const described = describeActCriteria({ adoptedActIds: [] });
  assert.equal(described.length, 12);
  assert.ok(described.every((item) => item.state === 'waits_for_act' && item.waitsFor.length > 0));
  assert.ok(described.every((item) => !('result' in item) && !('outcome' in item)));
  assert.equal(described.find((item) => item.positionId === 'PPWR-A12-4').waitsFor.length, 2);
});

test('a position opens only when ALL of its acts are in the dictionary', () => {
  const half = describeActCriteria({ adoptedActIds: ['ACT-IMPL-12-6-7'] });
  assert.equal(half.find((item) => item.positionId === 'PPWR-A12-1').state, 'open_for_assessment');
  assert.equal(half.find((item) => item.positionId === 'PPWR-A12-4').state, 'waits_for_act', 'the second act of 12(4) is missing');
  assert.deepEqual(half.find((item) => item.positionId === 'PPWR-A12-4').waitsFor.map((act) => act.actId), ['ACT-IMPL-7-8-10']);
});
