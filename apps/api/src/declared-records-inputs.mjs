// SPDX-License-Identifier: Apache-2.0
//
// The inputs of the rules that read the records of migrations 120 to 123, one read per table for a whole assessment run. The
// calculations are in `packages/packaging-master/src/declared-records.mjs`.

import { computeStatementInputs } from '../../../packages/packaging-master/src/statements.mjs';
import { RECORDED_MARKETS_CURRENT } from '../../../packages/packaging-master/src/market-origin.mjs';
import { computeInnovativeDecisions, computeLanguageInputs, computeMarksInventory, computeSubstanceReportLinks } from '../../../packages/packaging-master/src/declared-records.mjs';

const camel = (name) => name.replace(/_([a-z])/gu, (_, letter) => letter.toUpperCase());

export async function loadDeclaredRecordInputsForRun(client, packagingRows, { at = new Date(), linesByPackaging = new Map(), statementsByPackaging = new Map() } = {}) {
  const ids = packagingRows.map((row) => row.id);
  const byPackaging = async (sql) => {
    const grouped = new Map();
    for (const { row } of (await client.query(sql, [ids])).rows) {
      const value = Object.fromEntries(Object.entries(row).map(([key, field]) => [camel(key), field]));
      if (!grouped.has(value.packagingId)) grouped.set(value.packagingId, []);
      grouped.get(value.packagingId).push(value);
    }
    return grouped;
  };
  const rowsOf = (table) => byPackaging(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE t.packaging_id = ANY($1::text[]) ORDER BY t.seq`);
  const heavyMetals = await rowsOf('packaging_heavy_metal_results');
  const pfas = await rowsOf('packaging_pfas_results');
  const links = await rowsOf('substance_result_report_links');
  const reports = await byPackaging(
    `SELECT to_jsonb(x) AS row FROM (
       SELECT d.packaging_id, r.report_reference FROM technical_documentation d
         JOIN technical_documentation_test_reports r ON r.tenant_id = d.tenant_id AND r.documentation_id = d.id
        WHERE d.packaging_id = ANY($1::text[])
          AND d.version = (SELECT max(v.version) FROM technical_documentation v WHERE v.tenant_id = d.tenant_id AND v.packaging_id = d.packaging_id)) x`,
  );

  const languageRecords = await rowsOf('packaging_language_records');
  const decisions = await rowsOf('innovative_packaging_authority_decisions');
  const marks = await rowsOf('packaging_marks');
  const notifications = await byPackaging('SELECT to_jsonb(t) AS row FROM innovative_packaging_notifications_current t WHERE t.packaging_id = ANY($1::text[]) ORDER BY t.seq');
  const day = at.toISOString().slice(0, 10);
  const markets = new Map();
  for (const row of (await client.query(
    `SELECT packaging_id, country_code FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets
      WHERE packaging_id = ANY($1::text[]) AND (first_made_available_on IS NULL OR first_made_available_on <= $2::date)
        AND (withdrawn_on IS NULL OR withdrawn_on > $2::date)`,
    [ids, day],
  )).rows) markets.set(row.packaging_id, [...(markets.get(row.packaging_id) ?? []), row.country_code]);

  return new Map(ids.map((id) => {
    const statements = computeStatementInputs({
      facts: (statementsByPackaging.get(id) ?? []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, statementKind: row.statement_kind, statementValue: row.statement_value, statedOn: row.stated_on })),
      at,
    });
    const language = computeLanguageInputs({
      records: languageRecords.get(id) ?? [],
      supplierIds: (linesByPackaging.get(id) ?? []).map((line) => line.supplierId),
      marketCountries: markets.get(id) ?? [],
      statement: statements['derived.declarationLanguagesCoverMarketsStated'],
      at,
    });
    const reportLinks = computeSubstanceReportLinks({
      results: [
        ...(heavyMetals.get(id) ?? []).map((row) => ({ ...row, resultKind: 'heavy_metal' })),
        ...(pfas.get(id) ?? []).map((row) => ({ ...row, resultKind: 'pfas' })),
      ],
      links: links.get(id) ?? [],
      reportReferences: (reports.get(id) ?? []).map((row) => row.reportReference),
      at,
    });
    const decision = computeInnovativeDecisions({ decisions: decisions.get(id) ?? [], at });
    return [id, {
      'derived.marksInventoryNoneMisleading': computeMarksInventory({ marks: marks.get(id) ?? [], at }).noneMisleading,
      // Article 6(10): the derogation is in play when a notification is recorded or an authority has answered. A notification with no decision is not silence.
      'derived.innovativeDerogationUsedOrDecided': notifications.has(id) || decision.recorded,
      'derived.innovativeDerogationNotRefused': decision.notRefused,
      'derived.substanceResultsLinkedToTestReports': reportLinks.complete,
      'derived.supplierInformationLanguageUnderstood': language.supplierInformationUnderstood,
      'derived.declarationLanguagesCoverRequired': language.declarationLanguagesCoverRequired,
    }];
  }));
}
