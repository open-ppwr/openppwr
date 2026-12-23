// Pure calculations behind Articles 15(12), 18(7), 22(1)(b), 47(1) and 47(4): each verdict with a positive and a negative case.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  computeEprAuthorisationChanges, computeEprAuthorisationInputs, computeImporterRetention, computeRecipientCompleteness,
  computeSupplierDeemedManufacturer, EPR_AUTHORISATION_APPLIES_FROM, retentionEnd,
} from '../src/obligation-records.mjs';

const AT = new Date('2030-06-01T12:00:00Z');

test('Article 18(7): 5 years for single-use, 10 years for reusable, 29 February clamps like PostgreSQL, no period without both facts', () => {
  assert.equal(retentionEnd('single_use', '2030-03-01'), '2035-03-01');
  assert.equal(retentionEnd('reusable', '2030-03-01'), '2040-03-01');
  assert.equal(retentionEnd('reusable', '2024-02-29'), '2034-02-28');
  assert.equal(retentionEnd('reusable', '2024-02-29') < retentionEnd('single_use', '2030-01-01'), true);
  assert.equal(retentionEnd(null, '2030-03-01'), null);
  assert.equal(retentionEnd('single_use', null), null);
});

test('Article 18(7): importer retention - recorded and kept is true, a "no" is false, no record is null, no importer is count 0', () => {
  const good = { id: 'r1', importerOperatorId: 'I1', declarationCopyHeld: true, documentationAccessEnsured: true, retainUntil: '2035-03-01', keptUntil: '2035-03-01' };
  assert.deepEqual(computeImporterRetention({ importerIds: ['I1'], records: [good] }), { count: 1, activeCount: 1, observed: true });
  assert.equal(computeImporterRetention({ importerIds: ['I1'], records: [{ ...good, declarationCopyHeld: false }] }).observed, false);
  assert.equal(computeImporterRetention({ importerIds: ['I1'], records: [{ ...good, documentationAccessEnsured: false }] }).observed, false);
  assert.equal(computeImporterRetention({ importerIds: ['I1'], records: [{ ...good, keptUntil: '2032-01-01' }] }).observed, false, 'a shorter period is not the period');
  assert.equal(computeImporterRetention({ importerIds: ['I1'], records: [] }).observed, null, 'no record is unknown, never a pass');
  assert.equal(computeImporterRetention({ importerIds: ['I1', 'I2'], records: [good] }).observed, null, 'a second importer without a record keeps the question open');
  assert.equal(computeImporterRetention({ importerIds: ['I1', 'I2'], records: [{ ...good, declarationCopyHeld: false }] }).observed, false, 'a recorded no is not hidden by a missing record');
  assert.deepEqual(computeImporterRetention({ importerIds: [], records: [good] }), { count: 0, activeCount: 0, observed: null });
  assert.equal(computeImporterRetention({ importerIds: ['I1'], records: [{ ...good, id: 'r2', supersedesId: 'r1', declarationCopyHeld: true }, { ...good, declarationCopyHeld: false }] }).observed, true, 'a correction replaces the row it names');
});

test('Article 22(1)(b): recipients complete is an explicit statement of each supplying operator', () => {
  const transfers = [{ fromOperatorId: 'A' }, { fromOperatorId: 'A' }, { fromOperatorId: 'B' }];
  assert.deepEqual(computeRecipientCompleteness({ transfers, statements: [] }), { count: 2, complete: null });
  assert.equal(computeRecipientCompleteness({ transfers, statements: [{ id: '1', operatorId: 'A', recipientsComplete: true }] }).complete, null, 'B stated nothing');
  assert.equal(computeRecipientCompleteness({ transfers, statements: [{ id: '1', operatorId: 'A', recipientsComplete: true }, { id: '2', operatorId: 'B', recipientsComplete: true }] }).complete, true);
  assert.equal(computeRecipientCompleteness({ transfers, statements: [{ id: '1', operatorId: 'A', recipientsComplete: false }] }).complete, false);
  assert.deepEqual(computeRecipientCompleteness({ transfers: [], statements: [] }), { count: 0, complete: null });
});

// Review R1c, B2: a recorded "recipients not complete" is never PASS or NOT_APPLICABLE, whichever operator holds the transfers.
test('R1c B2: a statement "recipients not complete" decides even with no transfer of that operator', () => {
  const no = (operatorId) => ({ id: `s-${operatorId}`, operatorId, recipientsComplete: false });
  const yes = (operatorId) => ({ id: `s-${operatorId}`, operatorId, recipientsComplete: true });
  assert.deepEqual(computeRecipientCompleteness({ transfers: [], statements: [no('X')] }), { count: 1, complete: false }, 'no transfers at all: not NOT_APPLICABLE');
  assert.deepEqual(computeRecipientCompleteness({ transfers: [{ fromOperatorId: 'Y' }], statements: [no('X'), yes('Y')] }), { count: 2, complete: false }, 'X denies, the transfer is only from Y: not PASS');
  assert.equal(computeRecipientCompleteness({ transfers: [{ fromOperatorId: 'Y' }], statements: [no('X')] }).complete, false, 'Y stated nothing and X denies: false decides');
  assert.deepEqual(computeRecipientCompleteness({ transfers: [], statements: [yes('X')] }), { count: 0, complete: null }, 'a "yes" with no transfer is not a duty');
});

test('Article 15(12): micro brand owner and a supplier in the Union make the supplier the manufacturer; each side stated otherwise does not', () => {
  const arrangement = { id: 'a1', brandOwnerOperatorId: 'BRAND', supplierOperatorId: 'SUP' };
  const micro = (value) => [{ id: 'm', operatorId: 'BRAND', isMicroEnterprise: value, validFrom: '2030-01-01', validTo: '2030-12-31' }];
  const base = { arrangements: [arrangement], microStatements: micro(true), operatorCountries: new Map([['SUP', 'DE']]), at: AT };
  assert.deepEqual(computeSupplierDeemedManufacturer({ ...base, manufacturerIds: ['SUP'] }), { count: 1, trigger: true, assigned: true });
  assert.deepEqual(computeSupplierDeemedManufacturer({ ...base, manufacturerIds: ['BRAND'] }), { count: 1, trigger: true, assigned: false });
  assert.equal(computeSupplierDeemedManufacturer({ ...base, microStatements: micro(false) }).trigger, false);
  assert.equal(computeSupplierDeemedManufacturer({ ...base, operatorCountries: new Map([['SUP', 'CN']]) }).trigger, false);
  assert.equal(computeSupplierDeemedManufacturer({ ...base, microStatements: [] }).trigger, null, 'no micro-enterprise statement: unknown');
  assert.equal(computeSupplierDeemedManufacturer({ ...base, operatorCountries: new Map() }).trigger, null, 'no seat recorded: unknown');
  assert.deepEqual(computeSupplierDeemedManufacturer({ ...base, arrangements: [] }), { count: 0, trigger: false, assigned: null });
});

test('Article 47(1): individual fulfilment without an application is false, with an application true, an organisation is not counted, no record is null', () => {
  const individual = { fulfilmentMode: 'individual' };
  const run = (statusRow, authorisations, extra = {}) => computeEprAuthorisationInputs({ pairs: [['P', 'DE']], statusOf: () => statusRow, authorisations, at: AT, ...extra });
  assert.deepEqual(run(individual, [{ id: '1', operatorId: 'P', countryCode: 'DE', authorisationStatus: 'applied' }]), { dutyCount: 1, notAppliedCount: 0 });
  assert.deepEqual(run(individual, [{ id: '1', operatorId: 'P', countryCode: 'DE', authorisationStatus: 'granted' }]), { dutyCount: 1, notAppliedCount: 0 });
  assert.deepEqual(run(individual, [{ id: '1', operatorId: 'P', countryCode: 'DE', authorisationStatus: 'not_applied' }]), { dutyCount: 1, notAppliedCount: 1 });
  assert.deepEqual(run(individual, []), { dutyCount: 1, notAppliedCount: null });
  assert.deepEqual(run({ fulfilmentMode: 'producer_responsibility_organisation' }, []), { dutyCount: 0, notAppliedCount: 0 }, 'fulfilment through an organisation: not applicable here');
  assert.equal(run(null, []).dutyCount, null, 'who fulfils is not recorded');
  assert.equal(run(individual, [{ id: '1', operatorId: 'P', countryCode: 'DE', authorisationStatus: 'not_applied' }], { at: new Date('2026-08-11T10:00:00Z') }).notAppliedCount, null, 'no failure before Article 47 applies');
  assert.equal(EPR_AUTHORISATION_APPLIES_FROM, '2026-08-12');
});

test('Article 47(4): a notified change is true, one the producer states it will not notify is false, a pending one is open', () => {
  const change = { id: 'c1', operatorId: 'P', countryCode: 'DE', changedOn: '2030-05-01' };
  const run = (rows, markets = ['DE']) => computeEprAuthorisationChanges({ changes: rows, marketCountries: markets, at: AT });
  assert.deepEqual(run([{ ...change, notificationState: 'notified', notifiedOn: '2030-05-03' }]), { count: 1, notified: true });
  assert.deepEqual(run([{ ...change, notificationState: 'pending', notifiedOn: null }]), { count: 1, notified: null });
  assert.deepEqual(run([{ ...change, notificationState: 'not_made', notifiedOn: null }]), { count: 1, notified: false });
  assert.deepEqual(run([]), { count: 0, notified: null });
  assert.deepEqual(run([{ ...change, notificationState: 'notified', notifiedOn: '2030-05-03' }], ['FR']), { count: 0, notified: null });
  assert.deepEqual(run([{ ...change, notificationState: 'notified', notifiedOn: '2030-05-03' }], null), { count: null, notified: null });
  assert.equal(run([{ ...change, changedOn: '2030-07-01', notificationState: 'pending', notifiedOn: null }]).count, 0, 'a change dated after the day is not counted');
});

// Review R1c, B3: each Member State on the market is judged separately; one undetermined makes the whole undetermined.
test('R1c B3: one Member State without a mode or without a producer leaves the whole undetermined, a recorded failure still decides', () => {
  const status = { P: { fulfilmentMode: 'individual' }, Q: null };
  const statusOf = (producer) => status[producer] ?? null;
  const applied = [{ id: '1', operatorId: 'P', countryCode: 'PL', authorisationStatus: 'applied' }];
  const notApplied = [{ id: '1', operatorId: 'P', countryCode: 'PL', authorisationStatus: 'not_applied' }];
  const run = (over) => computeEprAuthorisationInputs({ statusOf, at: AT, ...over });
  assert.deepEqual(run({ pairs: [['P', 'PL']], authorisations: applied }), { dutyCount: 1, notAppliedCount: 0 }, 'control: one country in order');
  assert.deepEqual(run({ pairs: [['P', 'PL'], ['Q', 'DE']], authorisations: applied }), { dutyCount: 1, notAppliedCount: null }, 'PL filed, DE without a mode');
  assert.deepEqual(run({ pairs: [['P', 'PL']], authorisations: applied, undetermined: true }), { dutyCount: 1, notAppliedCount: null }, 'PL filed, DE without a producer');
  assert.deepEqual(run({ pairs: [['P', 'PL'], ['Q', 'DE']], authorisations: notApplied }), { dutyCount: 1, notAppliedCount: 1 }, 'a recorded failure decides beside an open country');
});

// Review R1c, B4: no manufacturer recorded is a gap, not a finding.
test('R1c B4: with no manufacturer recorded the supplier role is open (null), with another manufacturer recorded it is false', () => {
  const arrangement = { id: 'a1', brandOwnerOperatorId: 'BRAND', supplierOperatorId: 'SUP' };
  const base = { arrangements: [arrangement], microStatements: [{ id: 'm', operatorId: 'BRAND', isMicroEnterprise: true, validFrom: '2030-01-01', validTo: '2030-12-31' }], operatorCountries: new Map([['SUP', 'DE']]), at: AT };
  assert.deepEqual(computeSupplierDeemedManufacturer({ ...base, manufacturerIds: [] }), { count: 1, trigger: true, assigned: null });
  assert.equal(computeSupplierDeemedManufacturer({ ...base, manufacturerIds: ['BRAND'] }).assigned, false);
});

// Review R1c, C3: after the period of Article 18(7) a copy that is no longer held is not a violation.
test('R1c C3: a copy not held after the period has ended is not false; inside the period it is', () => {
  const row = (over) => ({ id: 'r', importerOperatorId: 'I', declarationCopyHeld: false, documentationAccessEnsured: true, keptUntil: '2035-03-01', retainUntil: '2035-03-01', ...over });
  assert.equal(computeImporterRetention({ importerIds: ['I'], records: [row()], at: new Date('2036-01-01T12:00:00Z') }).observed, true, 'period ended');
  assert.equal(computeImporterRetention({ importerIds: ['I'], records: [row()], at: new Date('2034-01-01T12:00:00Z') }).observed, false, 'inside the period');
  assert.equal(computeImporterRetention({ importerIds: ['I'], records: [row()] }).observed, false, 'no day given: judged as before');
});
