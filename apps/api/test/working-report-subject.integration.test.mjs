// The working report narrowed by subject (`subjectKinds`, `country` of `apps/api/src/working-report-service.mjs`) against a real database. Run with:
//
//   cd apps/api && node ../../scripts/testing/run-integration-tests.mjs api test/working-report-subject.integration.test.mjs
//
// The service is called directly: the subject harness does not mount the report route, and the route adds nothing to what is tested here
// (its permission and its supplier refusal are the ones of `working-report.integration.test.mjs`).
//
// Covered, each with its negative control: a report made without the filter is the report of 1.4.0 (packaging results only); the market subject
// lists a result and a gap per country and opens its explanation with the country; `country` keeps one market; both kinds together are the sum;
// the request refuses a kind the report cannot list and a country that is none; another tenant's report holds nothing of this tenant.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { tokenHash } from '@openppwr/database';
import { makeWorkingReport, readWorkingReportRequest } from '../src/working-report-service.mjs';
import { drive, request } from './assessment-runs-harness.mjs';
import { RULES, addMarkets, startSubjectHarness } from './assessment-subjects-harness.mjs';

let h;
before(async () => {
  h = await startSubjectHarness('api-working-report-subject', { rules: [RULES.packaging, RULES.packagingMarket], status: null, count: 3 });
  await addMarkets(h, ['PS-000', 'PS-001'], 'FR');
  // One packaging below the minimum, so that its results fail and open gaps (a report of only passing results has no gap to filter).
  await h.admin("UPDATE packaging SET recycled_content_pct = 10 WHERE tenant_id = $1 AND id = 'PS-000'", [h.tenantId]);
  const created = await request(h, { kind: 'full' });
  assert.equal(created.status, 202);
  await drive(h.assessor());
});
after(async () => { await h?.stop(); });

// The audit event of a report is written under the credential of the person who asked, so the identity carries its digest as a request does.
const identity = () => ({ tenantId: h.tenantId, actorId: h.actorId, credentialHash: tokenHash(h.identities.compliance_manager.token) });
const reportOf = async (body, who = identity()) => JSON.parse((await makeWorkingReport(h.pool, who, readWorkingReportRequest({ format: 'json', locale: 'en', packagingIds: ['PS-000', 'PS-001', 'PS-002'], ...body }))).content.toString('utf8'));
const marketResults = (report) => report.results.filter((row) => row.ruleId === 'SUBJ-PACKAGING-MARKET-RECYCLED');

test('without the filter the report lists the packaging results only, as in 1.4.0', async () => {
  const report = await reportOf({});
  assert.ok(report.results.length > 0);
  assert.equal(marketResults(report).length, 0, 'no market result without the filter');
  assert.ok(report.results.every((row) => row.ruleId !== 'SUBJ-PACKAGING-MARKET-RECYCLED'));
});

test('the market subject lists a result per packaging and country, and opens its explanation with the country', async () => {
  const report = await reportOf({ subjectKinds: ['packaging_market'] });
  const rows = marketResults(report);
  assert.ok(rows.length >= 4, `two packagings on DE and FR give four market results, got ${rows.length}`);
  assert.equal(report.results.length, rows.length, 'only market results');
  assert.ok(rows.every((row) => /^[A-Z]{2}$/u.test(row.explanation[0])), 'the first line of the explanation is the country');
  assert.deepEqual([...new Set(rows.map((row) => row.explanation[0]))].sort(), ['DE', 'FR']);
  // The same packaging appears once per country, which the packaging subject alone cannot show.
  assert.equal(rows.filter((row) => row.packagingId === 'PS-000').length, 2);
});

test('country keeps one market; both kinds together are the sum of each', async () => {
  const fr = marketResults(await reportOf({ subjectKinds: ['packaging_market'], country: 'FR' }));
  assert.equal(fr.length, 2);
  assert.ok(fr.every((row) => row.explanation[0] === 'FR'));
  const none = await reportOf({ subjectKinds: ['packaging_market'], country: 'PL' });
  assert.equal(none.results.length, 0, 'a country without a market has no result (negative control)');
  const only = (await reportOf({ subjectKinds: ['packaging'] })).results.length;
  const markets = (await reportOf({ subjectKinds: ['packaging_market'] })).results.length;
  const both = (await reportOf({ subjectKinds: ['packaging', 'packaging_market'] })).results.length;
  assert.equal(both, only + markets);
  assert.ok(only > 0 && markets > 0);
});

test('gaps follow the same filter', async () => {
  const withFilter = await reportOf({ subjectKinds: ['packaging_market'], country: 'FR' });
  const gapIds = new Set(withFilter.gaps.map((gap) => gap.id));
  const plain = await reportOf({});
  assert.ok(withFilter.gaps.length >= 1 && plain.gaps.length >= 1, 'the failing packaging opened a gap on each subject');
  assert.ok(withFilter.gaps.every((gap) => !plain.gaps.some((other) => other.id === gap.id)), 'a market gap is not a packaging gap');
  assert.equal(gapIds.size, withFilter.gaps.length);
});

test('the request refuses a kind the report cannot list and a country that is none; the other tenant sees nothing of this one', async () => {
  for (const body of [{ subjectKinds: ['operator'] }, { subjectKinds: [] }, { subjectKinds: 'packaging' }, { country: 'de' }, { country: 'DEU' }, { country: 7 }]) {
    assert.throws(() => readWorkingReportRequest({ format: 'json', ...body }), (error) => error.code === 'WORKING_REPORT_FIELD_INVALID', JSON.stringify(body));
  }
  assert.deepEqual(readWorkingReportRequest({ format: 'json', locale: 'en' }), { format: 'json', locale: 'en', packagingIds: null, ruleIds: null }, 'no filter, no new key');
  const foreign = await reportOf({ subjectKinds: ['packaging', 'packaging_market'] }, { tenantId: h.other.tenantId, actorId: h.other.actorId, credentialHash: tokenHash(h.other.token) });
  assert.equal(foreign.results.length, 0);
  assert.equal(foreign.gaps.length, 0);
});
