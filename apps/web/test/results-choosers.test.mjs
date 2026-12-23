// SPDX-License-Identifier: Apache-2.0
//
// No register form asks a person to type an identifier any more: the change-log's assessment, the evidence files and
// the mandates are chosen from lists the API supplies.

import assert from 'node:assert/strict';
import { test } from 'node:test';

const { REGISTERS } = await import('../src/registers-spec.js');
const logic = await import('../src/registers-logic.js');

const visibleUuidFields = [];
const walk = (registerId, fields) => {
  for (const item of fields || []) {
    if (item.type === 'uuid' && !item.hidden) visibleUuidFields.push(`${registerId}.${item.name}`);
    if (item.fields) walk(registerId, item.fields);
  }
};
for (const register of REGISTERS) walk(register.id, register.write?.fields);

test('no visible form field is a free-text identifier', () => {
  assert.deepEqual(visibleUuidFields, [], `typed identifiers remain: ${visibleUuidFields.join(', ')}`);
});

test('the change-log register picks the reassessment from an assessment list', () => {
  const log = REGISTERS.find((item) => item.id === 'change-log');
  assert.equal(logic.registerUsesChooser(log, 'assessment'), true);
  assert.equal(logic.registerUsesChooser(REGISTERS.find((item) => item.id === 'operators'), 'assessment'), false);
  const field = log.write.fields.find((item) => item.name === 'reassessmentAssessmentId');
  assert.equal(field.type, 'assessment');
});

test('the technical documentation form picks the mandate; evidence fields pick an uploaded file', () => {
  assert.equal(logic.registerUsesChooser(REGISTERS.find((item) => item.id === 'technical-documentation'), 'mandate'), true);
  assert.ok(REGISTERS.some((item) => logic.registerUsesChooser(item, 'evidenceFile')));
});

const fill = (text, values) => text.replace(/\{(\w+)\}/gu, (m, name) => values[name] ?? m);

test('assessment options show rule, result, date and a short identifier; an empty list stays empty', () => {
  const choices = logic.assessmentChoices(
    [{ id: '12345678-aaaa-4bbb-8ccc-123456789012', rule_id: 'R1', outcome: 'PASS', evaluated_at: '2026-12-01T10:00:00Z' }],
    fill, { option: '{rule} - {outcome} - {date} ({id})', outcome: (value) => value.toLowerCase() },
  );
  assert.deepEqual(choices, [{ id: '12345678-aaaa-4bbb-8ccc-123456789012', label: 'R1 - pass - 2026-12-01 (12345678…)' }]);
  assert.deepEqual(logic.assessmentChoices([], fill, { option: '', outcome: String }), []);
  assert.deepEqual(logic.assessmentChoices(undefined, fill, { option: '', outcome: String }), []);
});

test('mandates are listed once and can be narrowed to one represented operator', () => {
  const operatorItems = [
    { mandates: [{ id: 'm1', representedOperatorId: 'o1', representedOperatorName: 'One', writtenMandateReference: 'REF-1' }] },
    { mandates: [{ id: 'm1', representedOperatorId: 'o1', representedOperatorName: 'One', writtenMandateReference: 'REF-1' }, { id: 'm2', representedOperatorId: 'o2', representedOperatorName: 'Two', writtenMandateReference: 'REF-2' }] },
  ];
  const labels = { option: '{reference} / {represented}' };
  assert.deepEqual(logic.mandateChoices(operatorItems, fill, labels).map((item) => item.id), ['m1', 'm2']);
  assert.deepEqual(logic.mandateChoices(operatorItems, fill, labels, { representedOperatorId: 'o2' }).map((item) => item.label), ['REF-2 / Two']);
});

test('evidence options name type, version and file', () => {
  const [choice] = logic.evidenceChoices([{ id: 'abcdef12-0000-4000-8000-000000000000', evidence_type: 'declaration', version: 2, normalized_filename: 'a.pdf' }], fill, { option: '{type} v{version} - {file} ({id})' });
  assert.equal(choice.label, 'declaration v2 - a.pdf (abcdef12…)');
});
