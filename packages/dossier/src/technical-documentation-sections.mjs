// SPDX-License-Identifier: Apache-2.0
//
// The sections of the technical documentation that Articles 10(4), 11(3), 14 (second paragraph) and 26(2) of Regulation (EU) 2025/40 name, built from the
// registers (workstream RULES3, point 2). The judgement of what is present is `packages/packaging-master/src/documentation-sections.mjs`, the same code
// the assessment reads (`apps/api/src/assessment-bulk-inputs.mjs`), so the document and the rules cannot disagree.
//
// What a reader sees: every element the provision names is an item with the provision as its reference and the status PROVIDED or MISSING, with the
// recorded text as its value. A section whose register holds no record at all is shown as not recorded and is not counted as a gap of the document (the
// rules answer UNKNOWN there); a section with a record and a missing element is a gap named in the document and in `gaps`.

import { RECORDED_MARKETS_CURRENT } from '../../packaging-master/src/market-origin.mjs';
import {
  computeClaimsDocumentation, computeMinimisationDocumentation, computeReuseConditionsDocumentation, computeReuseSystemDescription,
} from '../../packaging-master/src/documentation-sections.mjs';

const camel = (key) => key.replace(/_([a-z])/gu, (_, letter) => letter.toUpperCase());
const rowsOf = async (client, sql, parameters) => (await client.query(sql, parameters)).rows.map(({ row }) => Object.fromEntries(Object.entries(row).map(([key, value]) => [camel(key), value])));

export const SECTION_TEXT = Object.freeze({
  en: {
    documentCited: 'document cited',
    notRecorded: 'Nothing is recorded in the register for this provision; it is not assessed.',
    minimisation: {
      a: 'Explanation of the technical specifications, standards and conditions used to assess the packaging against the performance criteria and methodology of Annex IV',
      b: 'For each performance criterion, the design requirements that prevent a further reduction of the weight or volume',
      c: 'Test results, studies or other sources (modelling, simulation) used to assess the minimum necessary volume or weight',
      criteriaMissing: 'Criteria without a recorded design requirement',
    },
    reuseCondition: 'Compliance with the condition of Article 11(1) is demonstrated by a document',
    reuseConditions: {
      a: 'conceived, designed and placed on the market to be re-used multiple times', b: 'designed to accomplish as many rotations as possible', c: 'consumer health, safety and hygiene',
      d: 'can be emptied or unloaded without damage that prevents re-use', e: 'can be emptied, refilled or reloaded keeping quality and safety', f: 'can be reconditioned (Annex VI, Part B)',
      g: 'allows labels and information', h: 'can be handled without risk to health and safety', i: 'meets the requirements for recyclable packaging (Article 6)',
    },
    notMet: 'recorded as not met (a finding of the rule on Article 11(1))', noRecord: 'no record', noDocument: 'no usable document',
    claim: 'Environmental claim (Article 14)', claimMissing: 'Missing', claimParts: { minimum: 'minimum requirement exceeded', method: 'criterion or method', scope: 'scope (point (b))', evidence: 'document' },
    systemPoint: 'Description of compliance with Annex VI, point', systemMarket: 'Description of the incentive or the existing system in Member State', basis: 'basis',
  },
  pl: {
    documentCited: 'dokument wskazany',
    notRecorded: 'W rejestrze nie ma zapisu dla tego przepisu; nie jest oceniany.',
    minimisation: {
      a: 'Wyjaśnienie specyfikacji technicznych, norm i warunków użytych do oceny opakowania względem kryteriów skuteczności i metodyki z załącznika IV',
      b: 'Dla każdego kryterium skuteczności: wymagania projektowe uniemożliwiające dalsze zmniejszenie masy lub objętości',
      c: 'Wyniki badań, studia lub inne źródła (modelowanie, symulacja) użyte do oceny minimalnej koniecznej objętości lub masy',
      criteriaMissing: 'Kryteria bez zapisanego wymagania projektowego',
    },
    reuseCondition: 'Spełnienie warunku z art. 11 ust. 1 wykazuje dokument',
    reuseConditions: {
      a: 'opakowanie zaprojektowane i wprowadzone do obrotu w celu wielokrotnego użycia', b: 'zaprojektowane tak, by wykonać jak najwięcej rotacji', c: 'zdrowie, bezpieczeństwo i higiena konsumentów',
      d: 'można je opróżnić lub rozładować bez uszkodzenia uniemożliwiającego ponowne użycie', e: 'można je opróżnić, napełnić lub załadować z zachowaniem jakości i bezpieczeństwa', f: 'można je regenerować (załącznik VI, część B)',
      g: 'umożliwia umieszczenie etykiet i informacji', h: 'można nim obsługiwać bez ryzyka dla zdrowia i bezpieczeństwa', i: 'spełnia wymagania dla opakowań nadających się do recyklingu (art. 6)',
    },
    notMet: 'zapisano jako niespełniony (ustalenie reguły z art. 11 ust. 1)', noRecord: 'brak zapisu', noDocument: 'brak użytecznego dokumentu',
    claim: 'Oświadczenie środowiskowe (art. 14)', claimMissing: 'Brakuje', claimParts: { minimum: 'przekroczone wymaganie minimalne', method: 'kryterium lub metoda', scope: 'zakres (lit. b)', evidence: 'dokument' },
    systemPoint: 'Opis zgodności z załącznikiem VI, punkt', systemMarket: 'Opis zachęty lub istniejącego systemu w państwie członkowskim', basis: 'podstawa',
  },
  de: {
    documentCited: 'Dokument benannt',
    notRecorded: 'Im Register ist zu dieser Vorschrift nichts erfasst; sie wird nicht bewertet.',
    minimisation: {
      a: 'Erläuterung der technischen Spezifikationen, Normen und Bedingungen, mit denen die Verpackung anhand der Leistungskriterien und der Methodik nach Anhang IV bewertet wurde',
      b: 'Für jedes Leistungskriterium die Konstruktionsanforderungen, die eine weitere Verringerung von Gewicht oder Volumen verhindern',
      c: 'Prüfergebnisse, Studien oder andere Quellen (Modellierung, Simulation) zur Bewertung des erforderlichen Mindestvolumens oder -gewichts',
      criteriaMissing: 'Kriterien ohne erfasste Konstruktionsanforderung',
    },
    reuseCondition: 'Die Einhaltung der Bedingung nach Artikel 11 Absatz 1 wird durch ein Dokument nachgewiesen',
    reuseConditions: {
      a: 'für die mehrfache Wiederverwendung konzipiert, gestaltet und in Verkehr gebracht', b: 'für möglichst viele Umläufe gestaltet', c: 'Gesundheit, Sicherheit und Hygiene der Verbraucher',
      d: 'kann ohne Beschädigung entleert oder entladen werden, die die Wiederverwendung verhindert', e: 'kann unter Wahrung von Qualität und Sicherheit entleert, befüllt oder beladen werden', f: 'kann aufbereitet werden (Anhang VI Teil B)',
      g: 'erlaubt Etiketten und Informationen', h: 'kann ohne Gefahr für Gesundheit und Sicherheit gehandhabt werden', i: 'erfüllt die Anforderungen an recycelbare Verpackungen (Artikel 6)',
    },
    notMet: 'als nicht erfüllt erfasst (Feststellung der Regel zu Artikel 11 Absatz 1)', noRecord: 'keine Erfassung', noDocument: 'kein verwendbares Dokument',
    claim: 'Umweltbezogene Angabe (Artikel 14)', claimMissing: 'Es fehlt', claimParts: { minimum: 'überschrittene Mindestanforderung', method: 'Kriterium oder Methode', scope: 'Bezug (Buchstabe b)', evidence: 'Dokument' },
    systemPoint: 'Beschreibung der Einhaltung von Anhang VI, Punkt', systemMarket: 'Beschreibung des Anreizes oder des bestehenden Systems im Mitgliedstaat', basis: 'Grundlage',
  },
});

// The rows and the files the four sections read, for one packaging, as of `at`. Every table is read through its `*_current` view.
export async function loadDocumentationSectionRows(client, { packagingId, at = new Date() } = {}) {
  const tenant = (await client.query('SELECT tenant_id, reusable FROM packaging WHERE id = $1', [packagingId])).rows[0];
  if (!tenant) return null;
  const tenantId = tenant.tenant_id;
  const scoped = (table) => rowsOf(client, `SELECT to_jsonb(t) AS row FROM ${table}_current t WHERE t.tenant_id = $1 AND t.packaging_id = $2 ORDER BY t.created_at, t.id`, [tenantId, packagingId]);
  const bySystem = (table, ids) => rowsOf(client, `SELECT to_jsonb(t) AS row FROM ${table}_current t WHERE t.tenant_id = $1 AND t.reuse_system_id = ANY($2::uuid[]) ORDER BY t.created_at, t.id`, [tenantId, ids]);
  const accepted = new Set((await client.query(
    `SELECT DISTINCT e.id FROM evidence_files e LEFT JOIN evidence_requirements r ON r.tenant_id = e.tenant_id AND r.id = e.requirement_id
      WHERE e.tenant_id = $1 AND coalesce(r.packaging_id, e.packaging_id) = $2 AND (r.id IS NULL OR r.status <> 'superseded') AND e.scan_status = 'clean' AND e.review_status = 'accepted'
        AND (e.expires_at IS NULL OR e.expires_at > $3::timestamptz)
        AND NOT EXISTS (SELECT 1 FROM evidence_files n WHERE n.tenant_id = e.tenant_id AND n.version > e.version
                           AND ((n.requirement_id = e.requirement_id AND e.requirement_id IS NOT NULL) OR (n.packaging_id = e.packaging_id AND n.document_kind = e.document_kind AND e.document_kind IS NOT NULL))
                           AND n.scan_status = 'clean' AND n.review_status = 'accepted')`,
    [tenantId, packagingId, at.toISOString()],
  )).rows.map((row) => row.id));
  const [assessments, criteria, conditions, claims, declarations] = await Promise.all([
    scoped('minimisation_assessments'), scoped('minimisation_assessment_criteria'), scoped('packaging_reuse_conditions'), scoped('packaging_environmental_claims'), scoped('packaging_reuse_declarations'),
  ]);
  const declared = declarations.filter((row) => row.reuseSystemId).at(-1)?.reuseSystemId ?? null;
  let reuse = { system: null, facts: [], marketRows: [], requirements: [] };
  let markets = [];
  if (declared) {
    // The correction chain of the system (a correction is a new row naming the one it replaces), walked in both directions.
    const all = (await client.query('SELECT id, supersedes_id FROM reuse_systems WHERE tenant_id = $1', [tenantId])).rows;
    const chain = new Set([declared]);
    for (let changed = true; changed;) {
      changed = false;
      for (const row of all) {
        const linked = chain.has(row.id) !== (row.supersedes_id !== null && chain.has(row.supersedes_id));
        if (linked) { if (!chain.has(row.id)) chain.add(row.id); if (row.supersedes_id && !chain.has(row.supersedes_id)) chain.add(row.supersedes_id); changed = true; }
      }
    }
    const ids = [...chain];
    const [systems, facts, marketRows, requirements] = await Promise.all([
      rowsOf(client, 'SELECT to_jsonb(t) AS row FROM reuse_systems_current t WHERE t.tenant_id = $1 AND t.id = ANY($2::uuid[]) ORDER BY t.created_at, t.id', [tenantId, ids]),
      bySystem('reuse_system_facts', ids), bySystem('reuse_system_markets', ids), bySystem('reuse_system_requirements', ids),
    ]);
    reuse = { system: systems.at(-1) ?? null, facts, marketRows, requirements };
    const day = at.toISOString().slice(0, 10);
    markets = (await client.query(
      `SELECT DISTINCT country_code FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets WHERE tenant_id = $1 AND packaging_id = $2
          AND (first_made_available_on IS NULL OR first_made_available_on <= $3::date) AND (withdrawn_on IS NULL OR withdrawn_on > $3::date)`,
      [tenantId, packagingId, day],
    )).rows.map((row) => row.country_code);
  }
  return { reusable: tenant.reusable ?? null, assessments, criteria, conditions, claims, reuse, markets, accepted };
}

// The four judgements for the rows `loadDocumentationSectionRows` returned.
export function judgeDocumentationSections(rows, { at = new Date() } = {}) {
  const accepted = rows.accepted;
  return {
    minimisation: computeMinimisationDocumentation({ assessment: rows.assessments.at(-1) ?? null, criteria: rows.criteria, acceptedEvidenceIds: accepted, at }),
    reuseConditions: computeReuseConditionsDocumentation({ conditions: rows.conditions, reusable: rows.reusable, acceptedEvidenceIds: accepted, at }),
    claims: computeClaimsDocumentation({ claims: rows.claims, acceptedEvidenceIds: accepted }),
    reuseSystem: computeReuseSystemDescription({ reusable: rows.reusable, system: rows.reuse.system, facts: rows.reuse.facts, marketRows: rows.reuse.marketRows, requirements: rows.reuse.requirements, packagingMarkets: rows.markets, at }),
  };
}

// The items of the document for the four sections. `optional` is true where the register holds no record (not a gap); a missing element of a
// recorded section is required (a gap).
export function documentationSectionItems(rows, judged, locale) {
  const t = SECTION_TEXT[locale];
  const items = [];
  const push = (ref, label, status, value, { optional = false, note = null, ...extra } = {}) => items.push({ ref, label, status, value: status === 'PROVIDED' ? (value ?? null) : null, ...(note ? { note } : {}), ...(optional ? { optional: true } : {}), ...extra });
  const section = (result) => ({ optional: !result.recordStated });
  const assessment = rows.assessments.at(-1) ?? null;

  const m = judged.minimisation;
  const text10 = { a: assessment?.assessmentMethodDescription, b: null, c: assessment?.testResultsDescription ?? (assessment?.evidenceId ? t.documentCited : null) };
  for (const e of m.elements) {
    const note = e.id === 'b' && e.criteriaMissing?.length && m.recordStated ? `${t.minimisation.criteriaMissing}: ${e.criteriaMissing.join(', ')}` : (!m.recordStated ? t.notRecorded : null);
    push(e.ref, t.minimisation[e.id], e.status, e.id === 'b' ? rows.criteria.map((c) => c.designRequirementDescription).filter(Boolean).join('\n') || null : text10[e.id], { ...section(m), note });
  }
  const rc = judged.reuseConditions;
  for (const e of rc.elements) {
    const letter = e.ref.slice(-2, -1);
    const base = `${t.reuseCondition}: ${t.reuseConditions[letter]}`;
    const note = !e.recorded ? t.noRecord : (e.met === false ? t.notMet : (e.status === 'MISSING' ? t.noDocument : null));
    push(e.ref, base, e.status, e.status === 'PROVIDED' ? t.documentCited : null, { optional: !rc.recordStated || !e.recorded || e.met === false, note: rc.recordStated ? note : t.notRecorded });
  }
  const cl = judged.claims;
  for (const claim of rows.claims) {
    const parts = cl.elements.filter((e) => e.claimId === (claim.id ?? '')).map((e) => [e.id.split(':')[1], e.status]);
    const lacking = parts.filter(([, status]) => status === 'MISSING').map(([part]) => t.claimParts[part]);
    push('Article 14, second paragraph', `${t.claim}: ${claim.claimText ?? ''}`.trim(), lacking.length ? 'MISSING' : 'PROVIDED', claim.claimText, { note: lacking.length ? `${t.claimMissing}: ${lacking.join(', ')}` : null });
  }
  const rs = judged.reuseSystem;
  for (const e of rs.elements) {
    const row = e.country ? rows.reuse.marketRows.filter((r) => r.countryCode === e.country).at(-1) : rows.reuse.requirements.filter((r) => r.requirementPoint === e.id).at(-1);
    const label = e.country ? `${t.systemMarket} ${e.country}` : `${t.systemPoint} ${e.id}`;
    push(e.ref, label, e.status, e.country ? (row?.incentiveDescription ?? null) : (row?.basisDescription ?? null), { note: e.status === 'MISSING' ? t.basis : null });
  }
  return items;
}
