// SPDX-License-Identifier: Apache-2.0
//
// Items of the technical documentation that come from the records of migrations 120 and 121. They appear only when a record of that
// kind exists and was made at or before the moment the document is built for, so a document without such records, and the document of a
// review frozen before them, is what it was. Every item is optional: it never changes the completeness of the document.

export const RECORD_TEXT = Object.freeze({
  en: { languages: { technical_documentation: 'Languages of the technical documentation', supplier_information: 'Languages of the information of supplier', declaration_of_conformity: 'Languages of the EU declaration of conformity' }, link: 'Test report behind a substance result', kinds: { heavy_metal: 'heavy-metal result', pfas: 'PFAS result' }, noReport: 'the report is not listed in this version of the documentation' },
  pl: { languages: { technical_documentation: 'Języki dokumentacji technicznej', supplier_information: 'Języki informacji dostawcy', declaration_of_conformity: 'Języki deklaracji zgodności UE' }, link: 'Sprawozdanie z badań, na którym opiera się wynik substancji', kinds: { heavy_metal: 'wynik metalu ciężkiego', pfas: 'wynik PFAS' }, noReport: 'tej wersji dokumentacji nie obejmuje tego sprawozdania' },
  de: { languages: { technical_documentation: 'Sprachen der technischen Dokumentation', supplier_information: 'Sprachen der Informationen des Lieferanten', declaration_of_conformity: 'Sprachen der EU-Konformitätserklärung' }, link: 'Prüfbericht zu einem Stoffergebnis', kinds: { heavy_metal: 'Schwermetallergebnis', pfas: 'PFAS-Ergebnis' }, noReport: 'der Bericht ist in dieser Fassung der Dokumentation nicht aufgeführt' },
});

const rowsOf = async (client, sql, parameters) => (await client.query(sql, parameters)).rows;

export async function loadDocumentationRecordRows(client, { packagingId } = {}) {
  const substanceLinks = await rowsOf(client, `
    SELECT l.id, l.result_kind, l.result_id, l.report_reference, l.created_at,
           coalesce(h.metal, p.analysis_type) AS subject, coalesce(h.component_id, p.component_id) AS component_id, p.sample_id
      FROM substance_result_report_links l
      LEFT JOIN packaging_heavy_metal_results h ON l.result_kind = 'heavy_metal' AND h.tenant_id = l.tenant_id AND h.id = l.result_id
      LEFT JOIN packaging_pfas_results p ON l.result_kind = 'pfas' AND p.tenant_id = l.tenant_id AND p.id = l.result_id
     WHERE l.packaging_id = $1
       AND NOT EXISTS (SELECT 1 FROM substance_result_report_links s WHERE s.tenant_id = l.tenant_id AND s.supersedes_id = l.id)
     ORDER BY l.result_kind, coalesce(h.metal, p.analysis_type), l.seq`, [packagingId]);
  const languageRecords = await rowsOf(client, `
    SELECT l.record_kind, l.language_code, l.supplier_id, l.applies, l.created_at
      FROM packaging_language_records l
     WHERE l.packaging_id = $1 AND l.record_kind IN ('technical_documentation', 'supplier_information', 'declaration_of_conformity')
       AND NOT EXISTS (SELECT 1 FROM packaging_language_records s WHERE s.tenant_id = l.tenant_id AND s.supersedes_id = l.id)
     ORDER BY l.record_kind, l.supplier_id NULLS FIRST, l.language_code`, [packagingId]);
  return { substanceLinks, languageRecords };
}

export function documentationRecordItems(rows, { locale, generatedAt, reportReferences = [] }) {
  const t = RECORD_TEXT[locale];
  const until = new Date(generatedAt).getTime();
  const standing = (list) => (list ?? []).filter((row) => new Date(row.created_at).getTime() <= until);
  const listed = new Set(reportReferences);
  const languages = new Map();
  for (const row of standing(rows.languageRecords).filter((entry) => entry.applies)) {
    const key = [row.record_kind, row.supplier_id ?? ''].join('|');
    languages.set(key, [...(languages.get(key) ?? []), row.language_code]);
  }
  const languageItems = [...languages].map(([key, codes]) => {
    const [kind, supplierId] = key.split('|');
    return {
      ref: kind === 'declaration_of_conformity' ? 'Article 39(2)' : 'Article 16(1)',
      label: [t.languages[kind], supplierId].filter(Boolean).join(' '), status: 'PROVIDED', value: codes.join(', '), optional: true,
    };
  });
  const linkItems = standing(rows.substanceLinks).map((row) => {
    const subject = [t.kinds[row.result_kind], row.subject, row.sample_id, row.component_id].filter(Boolean).join(', ');
    const provided = listed.has(row.report_reference);
    return {
      ref: 'Annex VII point 2(f), Article 5(6)', label: `${t.link}: ${subject}`, status: provided ? 'PROVIDED' : 'MISSING',
      value: provided ? row.report_reference : null, ...(provided ? {} : { note: t.noReport }), optional: true,
    };
  });
  return [...linkItems, ...languageItems];
}
