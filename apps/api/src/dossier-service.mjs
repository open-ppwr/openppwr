import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { subjectKey } from '@openppwr/assessment';
import { annexPathSegment, buildDossierArtifacts, buildDossierIsolated, elementDigest, sectionDigest, stableStringify, verifyDossierArchive, SCHEMA_VERSION_2, SCHEMA_VERSION_2_NAMED, SCHEMA_VERSION_2_SUBJECTS, isSchema2 } from '@openppwr/dossier';
import { appendAudit, verifyAuditChain, withTenantTransaction } from '@openppwr/database';
import { generateTechnicalDocumentation } from '@openppwr/dossier/technical-documentation';
import { generateDeclarationOfConformity } from '@openppwr/dossier/declaration-of-conformity';
import { renderAnnexDocumentPdf } from '@openppwr/dossier/annex-pdf';
import { confinedEvidencePath, readVerifiedEvidence } from './evidence-service.mjs';
import { recomputeAssessments, reviewSerializationKey, withReviewSlot } from './assessment-service.mjs';
import { labelHistoricalRules, readinessError, readinessRefusal, reviewReadiness, standingResolver } from './review-readiness.mjs';
import { ruleExplanations } from './rule-explanations.mjs';

function dossierError(code, message, status = 400) { return Object.assign(new Error(message), { code, status }); }
// The refusal names what is missing, with exact counts and lists cut at a readable length (`review-readiness.mjs`).
// R2b-02: the assessments on record are compared with a recomputation of every packaging x rule in force, made by the function a run
// uses, at the date of the freeze, in this transaction and under the lock the run takes, writing nothing. A difference in the inputs,
// the evidence or the outcome means the data (or the time, or the rules) moved after the run: the review is refused and names the
// packaging. The time stamps of migration 085 stay as a fast hint for the screen; this is the check that decides.
// Counts of days that grow with the calendar and that no check reads. Compared, they would make every assessment stale at midnight.
const CALENDAR_COUNTS = new Set(['derived.importerCorrectiveMeasureDaysSinceIdentified', 'derived.distributorCorrectiveMeasureDaysSinceIdentified']);
const comparedInputs = (input) => Object.fromEntries(Object.entries(input ?? {}).filter(([key]) => !CALENDAR_COUNTS.has(key)));

export async function staleAgainstRecomputation(client, identity, { at }) {
  const key = (kind, subjectKeyText, ruleId, ruleVersion) => `${kind}\u0000${subjectKeyText}\u0000${ruleId}\u0000${ruleVersion}`;
  const same = (left, right) => stableStringify(left ?? null) === stableStringify(right ?? null);
  const stale = new Map();
  // What is stored is read once per packaging (its results about the packaging and about its markets) and once per subject of another kind;
  // the results arrive packaging by packaging, then subject by subject.
  let held = null;
  let stored = new Map();
  const storedOf = async (query, parameters) => new Map((await client.query(query, parameters)).rows.map((row) => [key(row.subject_kind, row.subject_key, row.rule_id, row.rule_version), row]));
  const SELECT = `SELECT a.subject_kind, a.subject_key, a.rule_id, a.rule_version, a.input_snapshot, a.evidence_snapshot, r.outcome, r.missing_inputs, r.missing_evidence
           FROM assessments a JOIN assessment_results r ON r.tenant_id = a.tenant_id AND r.assessment_id = a.id WHERE a.status = 'completed'`;
  const heldSubjects = new Map();
  await recomputeAssessments(client, identity, { at, onResult: async (result) => {
    const kind = result.subjectKind ?? 'packaging';
    const subject = result.subject ?? { packagingId: result.packagingId };
    const text = subjectKey(kind, subject);
    const staleKey = result.packagingId !== null && result.packagingId !== undefined ? result.packagingId : `${kind}\u0000${text}`;
    if (stale.has(staleKey)) return;
    let row;
    if (result.packagingId !== null && result.packagingId !== undefined) {
      if (held !== result.packagingId) {
        held = result.packagingId;
        stored = await storedOf(`${SELECT} AND a.packaging_id = $1`, [held]);
      }
      row = stored.get(key(kind, text, result.ruleId, result.ruleVersion));
    } else {
      if (!heldSubjects.has(`${kind}\u0000${text}`)) heldSubjects.set(`${kind}\u0000${text}`, await storedOf(`${SELECT} AND a.subject_kind = $1 AND a.subject_key = $2`, [kind, text]));
      row = heldSubjects.get(`${kind}\u0000${text}`).get(key(kind, text, result.ruleId, result.ruleVersion));
    }
    const mark = () => stale.set(staleKey, result.packagingId !== null && result.packagingId !== undefined ? { packagingId: result.packagingId } : { packagingId: null, subjectKind: kind, subject });
    if (!row) { mark(); return; }
    const now = result.recomputed;
    if (row.outcome !== result.outcome || !same(comparedInputs(row.input_snapshot), comparedInputs(now.input)) || !same(row.evidence_snapshot, now.evidence)
      || !same(row.missing_inputs, now.missingInputs) || !same(row.missing_evidence, now.missingEvidence)) {
      mark();
    }
  } });
  return [...stale.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1)).map(([, value]) => value);
}

function readinessRefused(code, readiness) {
  const message = code === 'READY_FOR_REVIEW_STALE' ? 'Data changed after the assessment. Run the assessment again for the listed packaging.' : code === 'READY_FOR_REVIEW_BLOCKED' ? 'Blocking gaps remain.' : 'Every packaging record needs a non-blocking current assessment for every rule in force.';
  return Object.assign(dossierError(code, message, 409), { readiness: readinessRefusal(readiness) });
}
function sha256(content) { return createHash('sha256').update(content).digest('hex'); }

// What a trace line says in the reader's language.
//
// Two kinds of message, and the distinction matters. A `code` is produced by the engine itself — a missing
// input, a missing document, a rule that does not apply — so the product owns the sentence and translates
// it. An `explanationKey` comes from the rule, and a rule can come from a package this repository never
// saw; the product translates the keys its own example package uses and shows any other key verbatim.
//
// Showing the key verbatim is the honest fallback, not a defect. Inventing a sentence for a key whose
// meaning we do not know would put words into a compliance document on behalf of a rule author who never
// wrote them. It is visible, it names the rule that produced it, and a maintainer of that package can add
// the sentence where the rest of its content lives.
//
// This replaced a single hardcoded comparison against one key, which was correct while exactly one rule
// could exist and became a gap the moment a deployment could load a second one.
// The reasons a result about a packaging says the rule of another subject kind does not apply (or that the packaging belongs to no subject), in every language.
const reasonMessages={
  en:{
    subject_unassigned:'The packaging belongs to no subject this rule judges: a link is missing, named in the missing inputs.',
    subject_assigned:'The packaging now belongs to a subject this rule judges; that subject carries the result.',
    market_outside_union:'Not applicable: the packaging is on a market outside the Member States, which this rule does not reach.',
    market_withdrawn:'Not applicable: the packaging has been withdrawn from the market this rule is about.',
    not_a_first_market:'Not applicable: the market is not the market where the packaging was first made available, which this rule is about.',
    no_plastic:'Not applicable: the packaging holds no plastic part of the size this rule counts.',
    exempt:'Not applicable: the operator records a ground that places the packaging outside this rule.',
    no_full_year_due:'Not applicable: no full year is due yet for this packaging under this rule.',
  },
  pl:{
    subject_unassigned:'Opakowanie nie należy do żadnego podmiotu, który ocenia ta reguła: brakuje powiązania, wskazanego wśród brakujących danych.',
    subject_assigned:'Opakowanie należy teraz do podmiotu, który ocenia ta reguła; wynik niesie ten podmiot.',
    market_outside_union:'Nie dotyczy: opakowanie jest na rynku poza państwami członkowskimi, do którego ta reguła nie sięga.',
    market_withdrawn:'Nie dotyczy: opakowanie zostało wycofane z rynku, którego dotyczy ta reguła.',
    not_a_first_market:'Nie dotyczy: ten rynek nie jest rynkiem, na którym opakowanie udostępniono po raz pierwszy, a o nim mówi ta reguła.',
    no_plastic:'Nie dotyczy: opakowanie nie zawiera części z tworzywa sztucznego, którą liczy ta reguła.',
    exempt:'Nie dotyczy: operator zapisał podstawę, która wyłącza opakowanie spod tej reguły.',
    no_full_year_due:'Nie dotyczy: dla tego opakowania nie upłynął jeszcze żaden pełny rok objęty tą regułą.',
  },
  de:{
    subject_unassigned:'Die Verpackung gehört zu keinem Gegenstand, den diese Regel beurteilt: eine Verknüpfung fehlt, genannt bei den fehlenden Eingaben.',
    subject_assigned:'Die Verpackung gehört jetzt zu einem Gegenstand, den diese Regel beurteilt; dieser trägt das Ergebnis.',
    market_outside_union:'Nicht anwendbar: Die Verpackung ist auf einem Markt außerhalb der Mitgliedstaaten, den diese Regel nicht erfasst.',
    market_withdrawn:'Nicht anwendbar: Die Verpackung wurde von dem Markt genommen, auf den sich diese Regel bezieht.',
    not_a_first_market:'Nicht anwendbar: Der Markt ist nicht der Markt, auf dem die Verpackung erstmals bereitgestellt wurde, auf den sich diese Regel bezieht.',
    no_plastic:'Nicht anwendbar: Die Verpackung enthält keinen Kunststoffteil von der Größe, die diese Regel zählt.',
    exempt:'Nicht anwendbar: Der Wirtschaftsakteur hat einen Grund erfasst, der die Verpackung außerhalb dieser Regel stellt.',
    no_full_year_due:'Nicht anwendbar: Für diese Verpackung ist nach dieser Regel noch kein volles Jahr fällig.',
  },
};
const codeMessages={
  en:{...reasonMessages.en,required_input_missing:'A required input is missing.',required_evidence_missing:'Required evidence is missing.',packaging_type_out_of_scope:'The packaging type is outside this rule.',country_out_of_scope:'The country is outside this rule.',input_condition_not_met:'A condition of the scope of this rule is not met by this record, so the rule does not apply to it.',applicability_condition_unresolved:'Whether the rule applies cannot be told, because a datum of its scope is missing.',before_effective_date:'The rule was not yet in force on the assessment date.',after_effective_date:'The rule was no longer in force on the assessment date.',withdrawn:'The rule has been withdrawn.',closed:'Closed',open:'Open'},
  pl:{...reasonMessages.pl,required_input_missing:'Brakuje wymaganej danej.',required_evidence_missing:'Brakuje wymaganego dowodu.',packaging_type_out_of_scope:'Typ opakowania nie podlega tej regule.',country_out_of_scope:'Państwo nie podlega tej regule.',input_condition_not_met:'Warunek zakresu tej reguły nie jest spełniony przez ten rekord, więc reguła go nie dotyczy.',applicability_condition_unresolved:'Nie wiadomo, czy reguła ma zastosowanie, bo brakuje danej z jej zakresu.',before_effective_date:'Reguła nie obowiązywała jeszcze w dniu oceny.',after_effective_date:'Reguła nie obowiązywała już w dniu oceny.',withdrawn:'Reguła została wycofana.',closed:'Zamknięta',open:'Otwarta'},
  de:{...reasonMessages.de,required_input_missing:'Eine erforderliche Eingabe fehlt.',required_evidence_missing:'Ein erforderlicher Nachweis fehlt.',packaging_type_out_of_scope:'Der Verpackungstyp liegt außerhalb dieser Regel.',country_out_of_scope:'Das Land liegt außerhalb dieser Regel.',input_condition_not_met:'Eine Bedingung des Geltungsbereichs dieser Regel ist für diesen Datensatz nicht erfüllt, daher gilt die Regel dafür nicht.',applicability_condition_unresolved:'Ob die Regel gilt, ist nicht feststellbar, weil eine Angabe ihres Geltungsbereichs fehlt.',before_effective_date:'Die Regel galt am Bewertungsstichtag noch nicht.',after_effective_date:'Die Regel galt am Bewertungsstichtag nicht mehr.',withdrawn:'Die Regel wurde zurückgezogen.',closed:'Geschlossen',open:'Offen'},
};
const explanationMessages={
  'assessment.recycled_content.minimum':{
    en:{pass:'Recycled content meets the demonstrated minimum.',fail:'Recycled content is below the demonstrated minimum.'},
    pl:{pass:'Zawartość recyklatu spełnia demonstracyjne minimum.',fail:'Zawartość recyklatu jest niższa od demonstracyjnego minimum.'},
    de:{pass:'Der Rezyklatanteil erfüllt den demonstrierten Mindestwert.',fail:'Der Rezyklatanteil liegt unter dem demonstrierten Mindestwert.'},
  },
  'assessment.mass_balance.within_tolerance':{
    en:{pass:'The bill of materials agrees with the declared mass.',fail:'The bill of materials disagrees with the declared mass beyond the tolerance.'},
    pl:{pass:'Zestawienie materiałowe zgadza się z masą deklarowaną.',fail:'Zestawienie materiałowe rozbiega się z masą deklarowaną poza tolerancję.'},
    de:{pass:'Die Stückliste stimmt mit der deklarierten Masse überein.',fail:'Die Stückliste weicht über die Toleranz hinaus von der deklarierten Masse ab.'},
  },
  'assessment.recycled_content.declaration_matches_components':{
    en:{pass:'The declared recycled share agrees with the components it is made of.',fail:'The declared recycled share disagrees with the components it is made of.'},
    pl:{pass:'Deklarowany udział recyklatu zgadza się z komponentami.',fail:'Deklarowany udział recyklatu rozbiega się z komponentami.'},
    de:{pass:'Der deklarierte Rezyklatanteil stimmt mit den Komponenten überein.',fail:'Der deklarierte Rezyklatanteil weicht von den Komponenten ab.'},
  },
  'assessment.empty_space.maximum':{
    en:{pass:'The empty-space ratio is within the ratio this rule states.',fail:'The empty-space ratio exceeds the ratio this rule states.'},
    pl:{pass:'Współczynnik pustej przestrzeni mieści się w wartości podanej przez regułę.',fail:'Współczynnik pustej przestrzeni przekracza wartość podaną przez regułę.'},
    de:{pass:'Das Leerraumverhältnis liegt innerhalb des von dieser Regel genannten Werts.',fail:'Das Leerraumverhältnis überschreitet den von dieser Regel genannten Wert.'},
  },
  'assessment.containment.children_fit':{
    en:{pass:'The packaging inside fits within the enclosing volume.',fail:'The packaging inside does not fit within the enclosing volume, which is a data error rather than a non-conformity.'},
    pl:{pass:'Opakowania wewnątrz mieszczą się w objętości rodzica.',fail:'Opakowania wewnątrz nie mieszczą się w objętości rodzica — to błąd danych, nie niezgodność.'},
    de:{pass:'Die enthaltenen Verpackungen passen in das umschließende Volumen.',fail:'Die enthaltenen Verpackungen passen nicht in das umschließende Volumen; das ist ein Datenfehler, keine Nichtkonformität.'},
  },
  // K1 rule pack (docs/regulatory/K1_RULE_PACK.md). Each sentence states what the recorded data shows against
  // the figure the rule carries, or what is recorded; none says the packaging is or is not compliant.
  'assessment.k1.heavy_metals.sum_limit':{
    en:{pass:'The recorded sum of lead, cadmium, mercury and hexavalent chromium is at or below the figure stated in Article 5(4).',fail:'The recorded sum of lead, cadmium, mercury and hexavalent chromium is above the figure stated in Article 5(4).'},
    pl:{pass:'Zapisana suma ołowiu, kadmu, rtęci i chromu sześciowartościowego nie przekracza wartości podanej w art. 5 ust. 4.',fail:'Zapisana suma ołowiu, kadmu, rtęci i chromu sześciowartościowego przekracza wartość podaną w art. 5 ust. 4.'},
    de:{pass:'Die erfasste Summe aus Blei, Cadmium, Quecksilber und sechswertigem Chrom liegt höchstens bei dem in Artikel 5 Absatz 4 genannten Wert.',fail:'Die erfasste Summe aus Blei, Cadmium, Quecksilber und sechswertigem Chrom liegt über dem in Artikel 5 Absatz 4 genannten Wert.'},
  },
  'assessment.k1.heavy_metals.limit_enforceable':{
    en:{pass:'The recorded data does not place the packaging under a derogation from the Article 5(4) figure.',fail:'The recorded data places the packaging under a derogation from the Article 5(4) figure, so that figure is not compared.'},
    pl:{pass:'Zapisane dane nie obejmują opakowania odstępstwem od wartości z art. 5 ust. 4.',fail:'Zapisane dane obejmują opakowanie odstępstwem od wartości z art. 5 ust. 4, więc tej wartości nie porównano.'},
    de:{pass:'Die erfassten Daten stellen die Verpackung nicht unter eine Ausnahmeregelung von dem Wert nach Artikel 5 Absatz 4.',fail:'Die erfassten Daten stellen die Verpackung unter eine Ausnahmeregelung von dem Wert nach Artikel 5 Absatz 4; dieser Wert wird daher nicht verglichen.'},
  },
  'assessment.k1.pfas.single_limit':{
    en:{pass:'The highest recorded content of a single PFAS (targeted analysis) is below the figure stated in Article 5(5), point (a).',fail:'The highest recorded content of a single PFAS is not below the figure stated in Article 5(5), point (a).'},
    pl:{pass:'Najwyższa zapisana zawartość pojedynczej PFAS (analiza ukierunkowana) jest niższa od wartości podanej w art. 5 ust. 5 lit. a.',fail:'Najwyższa zapisana zawartość pojedynczej PFAS (analiza ukierunkowana) nie jest niższa od wartości podanej w art. 5 ust. 5 lit. a.'},
    de:{pass:'Der höchste erfasste Gehalt einer einzelnen PFAS (gezielte Analyse) liegt unter dem in Artikel 5 Absatz 5 Buchstabe a genannten Wert.',fail:'Der höchste erfasste Gehalt einer einzelnen PFAS (gezielte Analyse) liegt nicht unter dem in Artikel 5 Absatz 5 Buchstabe a genannten Wert.'},
  },
  'assessment.k1.pfas.sum_limit':{
    en:{pass:'The recorded sum of the targeted PFAS is below the figure stated in Article 5(5), point (b).',fail:'The recorded sum of the targeted PFAS is not below the figure stated in Article 5(5), point (b).'},
    pl:{pass:'Zapisana suma docelowo oznaczanych PFAS jest niższa od wartości podanej w art. 5 ust. 5 lit. b.',fail:'Zapisana suma docelowo oznaczanych PFAS nie jest niższa od wartości podanej w art. 5 ust. 5 lit. b.'},
    de:{pass:'Die erfasste Summe der gezielt bestimmten PFAS liegt unter dem in Artikel 5 Absatz 5 Buchstabe b genannten Wert.',fail:'Die erfasste Summe der gezielt bestimmten PFAS liegt nicht unter dem in Artikel 5 Absatz 5 Buchstabe b genannten Wert.'},
  },
  'assessment.k1.pfas.total_limit':{
    en:{pass:'The recorded total PFAS content, including polymeric PFAS, is below the figure stated in Article 5(5), point (c).',fail:'The recorded total PFAS content, including polymeric PFAS, is not below the figure stated in Article 5(5), point (c).'},
    pl:{pass:'Zapisana całkowita zawartość PFAS, w tym polimerowych, jest niższa od wartości podanej w art. 5 ust. 5 lit. c.',fail:'Zapisana całkowita zawartość PFAS, w tym polimerowych, nie jest niższa od wartości podanej w art. 5 ust. 5 lit. c.'},
    de:{pass:'Der erfasste Gesamtgehalt an PFAS einschließlich polymerer PFAS liegt unter dem in Artikel 5 Absatz 5 Buchstabe c genannten Wert.',fail:'Der erfasste Gesamtgehalt an PFAS einschließlich polymerer PFAS liegt nicht unter dem in Artikel 5 Absatz 5 Buchstabe c genannten Wert.'},
  },
  'assessment.k1.environmental_claims.beyond_minimum':{
    en:{pass:'No recorded environmental claim is marked as going beyond the minimum requirements (Article 14, first paragraph, point (a)).',fail:'At least one recorded environmental claim is not marked as going beyond the minimum requirements (Article 14, first paragraph, point (a)).'},
    pl:{pass:'Żadne zapisane oświadczenie środowiskowe nie jest oznaczone jako niewykraczające poza minimalne wymogi (art. 14 akapit pierwszy lit. a).',fail:'Co najmniej jedno zapisane oświadczenie środowiskowe nie jest oznaczone jako wykraczające poza minimalne wymogi (art. 14 akapit pierwszy lit. a).'},
    de:{pass:'Keine erfasste Umweltaussage ist als nicht über die Mindestanforderungen hinausgehend gekennzeichnet (Artikel 14 Buchstabe a).',fail:'Mindestens eine erfasste Umweltaussage ist nicht als über die Mindestanforderungen hinausgehend gekennzeichnet (Artikel 14 Buchstabe a).'},
  },
  'assessment.k1.environmental_claims.scope_stated':{
    en:{pass:'Every recorded environmental claim states whether it applies to the packaging unit, a part of it or all packaging of the producer (Article 14, first paragraph, point (b)).',fail:'At least one recorded environmental claim does not state whether it applies to the packaging unit, a part of it or all packaging of the producer (Article 14, first paragraph, point (b)).'},
    pl:{pass:'Każde zapisane oświadczenie środowiskowe wskazuje, czy dotyczy jednostki opakowania, jej części czy wszystkich opakowań producenta (art. 14 akapit pierwszy lit. b).',fail:'Co najmniej jedno zapisane oświadczenie środowiskowe nie wskazuje, czy dotyczy jednostki opakowania, jej części czy wszystkich opakowań producenta (art. 14 akapit pierwszy lit. b).'},
    de:{pass:'Jede erfasste Umweltaussage gibt an, ob sie sich auf die Verpackungseinheit, einen Teil davon oder alle Verpackungen des Wirtschaftsakteurs bezieht (Artikel 14 Buchstabe b).',fail:'Mindestens eine erfasste Umweltaussage gibt nicht an, ob sie sich auf die Verpackungseinheit, einen Teil davon oder alle Verpackungen des Wirtschaftsakteurs bezieht (Artikel 14 Buchstabe b).'},
  },
  'assessment.k1.identification.element_present':{
    en:{pass:'An identification element is recorded for the packaging (Article 15(5)).',fail:'No identification element is recorded for the packaging (Article 15(5)).'},
    pl:{pass:'Dla opakowania zapisano element identyfikacyjny (art. 15 ust. 5).',fail:'Dla opakowania nie zapisano elementu identyfikacyjnego (art. 15 ust. 5).'},
    de:{pass:'Für die Verpackung ist ein Kennzeichen zur Identifikation erfasst (Artikel 15 Absatz 5).',fail:'Für die Verpackung ist kein Kennzeichen zur Identifikation erfasst (Artikel 15 Absatz 5).'},
  },
  'assessment.k1.manufacturer.details_complete':{
    en:{pass:'The manufacturer details are recorded: name, trade name or trademark, postal address and the medium on which they are given (Article 15(6)).',fail:'The manufacturer details are incomplete: one or more of name, trade name or trademark, postal address and the medium on which they are given is not recorded (Article 15(6)).'},
    pl:{pass:'Dane producenta są zapisane: nazwa, nazwa handlowa lub znak towarowy, adres pocztowy i nośnik, na którym je podano (art. 15 ust. 6).',fail:'Dane producenta są niekompletne: nie zapisano co najmniej jednej z pozycji: nazwa, nazwa handlowa lub znak towarowy, adres pocztowy, nośnik, na którym je podano (art. 15 ust. 6).'},
    de:{pass:'Die Angaben des Erzeugers sind erfasst: Name, eingetragener Handelsname oder eingetragene Handelsmarke, Postanschrift und das Medium, auf dem sie angegeben sind (Artikel 15 Absatz 6).',fail:'Die Angaben des Erzeugers sind unvollständig: Name, eingetragener Handelsname oder eingetragene Handelsmarke, Postanschrift oder das Medium, auf dem sie angegeben sind, ist nicht erfasst (Artikel 15 Absatz 6).'},
  },
  // Operator duties, Articles 15(8) to 21. Every sentence says what the record holds or lacks. None says the
  // packaging is or is not in conformity, and none says the operator breached a duty: the record can show that
  // a measure or a verification is not written down, which is not the same finding.
  'assessment.k1.corrective_measure.recorded':{
    en:{pass:'A corrective measure is recorded for the finding, dated on or after the day it was identified (Article 15(8)).',fail:'Every corrective measure recorded for the packaging is dated before the day the finding was identified (Article 15(8)).'},
    pl:{pass:'Dla ustalenia zapisano środek naprawczy z datą nie wcześniejszą niż dzień jego stwierdzenia (art. 15 ust. 8).',fail:'Każdy środek naprawczy zapisany dla opakowania ma datę wcześniejszą niż dzień stwierdzenia (art. 15 ust. 8).'},
    de:{pass:'Zu der Feststellung ist eine Korrekturmaßnahme erfasst, datiert auf den Tag der Feststellung oder später (Artikel 15 Absatz 8).',fail:'Jede für die Verpackung erfasste Korrekturmaßnahme ist auf einen Tag vor der Feststellung datiert (Artikel 15 Absatz 8).'},
  },
  'assessment.k1.corrective_measure.authorities_informed':{
    en:{pass:'Every recorded corrective measure carries a notification to the market surveillance authority of each Member State recorded for the packaging (Article 15(8)).',fail:'At least one recorded notification to a market surveillance authority does not state both what is suspected and the measure taken (Article 15(8)).'},
    pl:{pass:'Każdy zapisany środek naprawczy ma powiadomienie organu nadzoru rynku każdego państwa zapisanego dla opakowania (art. 15 ust. 8).',fail:'Co najmniej jedno zapisane powiadomienie organu nadzoru rynku nie podaje i podejrzenia naruszenia wymogów, i podjętego środka (art. 15 ust. 8).'},
    de:{pass:'Zu jeder erfassten Korrekturmaßnahme ist eine Unterrichtung der Marktüberwachungsbehörde jedes für die Verpackung erfassten Mitgliedstaats erfasst (Artikel 15 Absatz 8).',fail:'Mindestens eine erfasste Unterrichtung einer Marktüberwachungsbehörde nennt nicht sowohl den vermuteten Verstoß als auch die ergriffene Maßnahme (Artikel 15 Absatz 8).'},
  },
  'assessment.k1.authority_request.answered_in_time':{
    en:{pass:'Every recorded request from a national authority was answered on or before the day it fell due (Article 15(10)).',fail:'At least one recorded request from a national authority was answered after the day it fell due, or is still open past that day (Article 15(10)).'},
    pl:{pass:'Każde zapisane żądanie organu krajowego zostało rozpatrzone nie później niż w dniu upływu terminu (art. 15 ust. 10).',fail:'Co najmniej jedno zapisane żądanie organu krajowego rozpatrzono po upływie terminu albo pozostaje otwarte po tym dniu (art. 15 ust. 10).'},
    de:{pass:'Jedes erfasste Verlangen einer nationalen Behörde wurde spätestens am Fälligkeitstag beantwortet (Artikel 15 Absatz 10).',fail:'Mindestens ein erfasstes Verlangen einer nationalen Behörde wurde nach dem Fälligkeitstag beantwortet oder ist über diesen Tag hinaus offen (Artikel 15 Absatz 10).'},
  },
  'assessment.k1.authority_request.response_complete':{
    en:{pass:'Every recorded request from a national authority has a response recorded as complete (Article 15(10)).',fail:'At least one recorded request from a national authority has only a partial response, or none after the day it fell due (Article 15(10)).'},
    pl:{pass:'Każde zapisane żądanie organu krajowego ma odpowiedź oznaczoną jako kompletna (art. 15 ust. 10).',fail:'Co najmniej jedno zapisane żądanie organu krajowego ma tylko odpowiedź częściową albo nie ma żadnej po upływie terminu (art. 15 ust. 10).'},
    de:{pass:'Zu jedem erfassten Verlangen einer nationalen Behörde ist eine vollständige Antwort erfasst (Artikel 15 Absatz 10).',fail:'Zu mindestens einem erfassten Verlangen einer nationalen Behörde ist nur eine Teilantwort oder nach dem Fälligkeitstag keine Antwort erfasst (Artikel 15 Absatz 10).'},
  },
  'assessment.k1.technical_documentation.complete':{
    en:{pass:'Every element that Annex VII lists for the technical documentation is recorded for the current version (Article 15(2)).',fail:'At least one element that Annex VII lists for the technical documentation is not recorded for the current version (Article 15(2)).'},
    pl:{pass:'Każdy element dokumentacji technicznej wymieniony w załączniku VII jest zapisany dla bieżącej wersji (art. 15 ust. 2).',fail:'Co najmniej jeden element dokumentacji technicznej wymieniony w załączniku VII nie jest zapisany dla bieżącej wersji (art. 15 ust. 2).'},
    de:{pass:'Jedes im Anhang VII genannte Element der technischen Dokumentation ist für die aktuelle Fassung erfasst (Artikel 15 Absatz 2).',fail:'Mindestens ein im Anhang VII genanntes Element der technischen Dokumentation ist für die aktuelle Fassung nicht erfasst (Artikel 15 Absatz 2).'},
  },
  'assessment.k1.eu_declaration.signed':{
    en:{pass:'An EU declaration is recorded for the current version of the documentation and carries a signature with a date of issue and a signatory (Article 15(2), Annex VIII).',fail:'No EU declaration is recorded for the current version of the documentation, or the latest one carries no signature with a date of issue and a signatory (Article 15(2), Annex VIII).'},
    pl:{pass:'Dla bieżącej wersji dokumentacji zapisano deklarację UE z podpisem, datą wystawienia i podpisującym (art. 15 ust. 2, załącznik VIII).',fail:'Dla bieżącej wersji dokumentacji nie zapisano deklaracji UE albo najnowsza nie ma podpisu z datą wystawienia i podpisującym (art. 15 ust. 2, załącznik VIII).'},
    de:{pass:'Für die aktuelle Fassung der Dokumentation ist eine EU-Konformitätserklärung erfasst, die eine Unterschrift mit Ausstellungsdatum und Unterzeichner trägt (Artikel 15 Absatz 2, Anhang VIII).',fail:'Für die aktuelle Fassung der Dokumentation ist keine EU-Konformitätserklärung erfasst, oder die neueste trägt keine Unterschrift mit Ausstellungsdatum und Unterzeichner (Artikel 15 Absatz 2, Anhang VIII).'},
  },
  'assessment.k1.documentation_retention.observed':{
    en:{pass:'The recorded retention of the technical documentation and the EU declaration covers 5 years (single-use packaging) or 10 years (reusable packaging) from the date of placing on the market (Article 15(3)).',fail:'The recorded retention of the technical documentation and the EU declaration ends before 5 years (single-use packaging) or 10 years (reusable packaging) after the date of placing on the market (Article 15(3)).'},
    pl:{pass:'Zapisany okres przechowywania dokumentacji technicznej i deklaracji UE obejmuje 5 lat (opakowania jednorazowe) lub 10 lat (opakowania wielokrotnego użytku) od wprowadzenia do obrotu (art. 15 ust. 3).',fail:'Zapisany okres przechowywania dokumentacji technicznej i deklaracji UE kończy się przed upływem 5 lat (opakowania jednorazowe) lub 10 lat (opakowania wielokrotnego użytku) od wprowadzenia do obrotu (art. 15 ust. 3).'},
    de:{pass:'Die erfasste Aufbewahrungsfrist für die technische Dokumentation und die EU-Konformitätserklärung deckt 5 Jahre (Einwegverpackung) bzw. 10 Jahre (wiederverwendbare Verpackung) ab dem Inverkehrbringen ab (Artikel 15 Absatz 3).',fail:'Die erfasste Aufbewahrungsfrist für die technische Dokumentation und die EU-Konformitätserklärung endet vor Ablauf von 5 Jahren (Einwegverpackung) bzw. 10 Jahren (wiederverwendbare Verpackung) ab dem Inverkehrbringen (Artikel 15 Absatz 3).'},
  },
  'assessment.k1.change_reassessment.linked_after_change':{
    en:{pass:'Every change recorded as needing a re-assessment is linked to an assessment run dated on or after the day of the change (Article 15(4)).',fail:'At least one change recorded as needing a re-assessment has no linked assessment run, or the linked run is dated before the day of the change (Article 15(4)).'},
    pl:{pass:'Każda zmiana zapisana jako wymagająca ponownej oceny jest powiązana z oceną z datą nie wcześniejszą niż dzień zmiany (art. 15 ust. 4).',fail:'Co najmniej jedna zmiana zapisana jako wymagająca ponownej oceny nie ma powiązanej oceny albo powiązana ocena ma datę wcześniejszą niż dzień zmiany (art. 15 ust. 4).'},
    de:{pass:'Jede als neubewertungspflichtig erfasste Änderung ist mit einem Bewertungslauf verknüpft, der auf den Tag der Änderung oder später datiert ist (Artikel 15 Absatz 4).',fail:'Mindestens eine als neubewertungspflichtig erfasste Änderung hat keinen verknüpften Bewertungslauf, oder der verknüpfte Lauf ist auf einen Tag vor der Änderung datiert (Artikel 15 Absatz 4).'},
  },
  'assessment.k1.supplier_information.provided':{
    en:{pass:'Every supplier of a component of this packaging has accepted, unexpired information on record (Article 16(1)).',fail:'The information recorded from at least one supplier of a component of this packaging was refused or has expired (Article 16(1)).'},
    pl:{pass:'Każdy dostawca części tego opakowania ma zapisane zaakceptowane i nieprzeterminowane informacje (art. 16 ust. 1).',fail:'Informacje zapisane od co najmniej jednego dostawcy części tego opakowania odrzucono albo straciły ważność (art. 16 ust. 1).'},
    de:{pass:'Für jeden Lieferanten eines Bestandteils dieser Verpackung sind angenommene, nicht abgelaufene Informationen erfasst (Artikel 16 Absatz 1).',fail:'Die von mindestens einem Lieferanten eines Bestandteils dieser Verpackung erfassten Informationen wurden abgelehnt oder sind abgelaufen (Artikel 16 Absatz 1).'},
  },
  'assessment.k1.authorised_representative.mandate_current':{
    en:{pass:'The authorised representative has a written mandate on record that covers the assessment date (Article 17).',fail:'The authorised representative has no written mandate on record covering the assessment date (Article 17).'},
    pl:{pass:'Upoważniony przedstawiciel ma zapisane pisemne pełnomocnictwo obejmujące dzień oceny (art. 17).',fail:'Upoważniony przedstawiciel nie ma zapisanego pisemnego pełnomocnictwa obejmującego dzień oceny (art. 17).'},
    de:{pass:'Für den Bevollmächtigten ist ein schriftlicher Auftrag erfasst, der den Bewertungstag abdeckt (Artikel 17).',fail:'Für den Bevollmächtigten ist kein schriftlicher Auftrag erfasst, der den Bewertungstag abdeckt (Artikel 17).'},
  },
  'assessment.k1.authorised_representative.scope_lawful':{
    en:{pass:'It is recorded that the mandate leaves out the obligations of Article 15(1) and the drawing up of the Annex VII technical documentation, neither of which may form part of it (Article 17(2)). The product has not read the mandate.',fail:'It is recorded that the mandate includes the obligations of Article 15(1) or the drawing up of the Annex VII technical documentation, which may not form part of a mandate (Article 17(2)).'},
    pl:{pass:'Zapisano, że pełnomocnictwo nie obejmuje obowiązków z art. 15 ust. 1 ani sporządzenia dokumentacji technicznej z załącznika VII; żadne z nich nie może wchodzić w jego skład (art. 17 ust. 2). Produkt nie czytał pełnomocnictwa.',fail:'Zapisano, że pełnomocnictwo obejmuje obowiązki z art. 15 ust. 1 albo sporządzenie dokumentacji technicznej z załącznika VII, czego pełnomocnictwo obejmować nie może (art. 17 ust. 2).'},
    de:{pass:'Es ist erfasst, dass der Auftrag weder die Pflichten nach Artikel 15 Absatz 1 noch das Erstellen der technischen Dokumentation nach Anhang VII umfasst; beides darf nicht Teil des Auftrags sein (Artikel 17 Absatz 2). Das Produkt hat den Auftrag nicht gelesen.',fail:'Es ist erfasst, dass der Auftrag die Pflichten nach Artikel 15 Absatz 1 oder das Erstellen der technischen Dokumentation nach Anhang VII umfasst, was nicht Teil eines Auftrags sein darf (Artikel 17 Absatz 2).'},
  },
  'assessment.k1.importer.verifications_recorded':{
    en:{pass:'All four verifications of Article 18(2), points (a) to (d), are recorded as carried out for the importer.',fail:'At least one of the four verifications of Article 18(2), points (a) to (d), is recorded as not confirmed, or as confirmed only after the placing on the market.'},
    pl:{pass:'Dla importera zapisano wszystkie cztery weryfikacje z art. 18 ust. 2 lit. a-d.',fail:'Co najmniej jedną z czterech weryfikacji z art. 18 ust. 2 lit. a-d zapisano jako niepotwierdzoną albo potwierdzoną dopiero po wprowadzeniu do obrotu.'},
    de:{pass:'Für den Importeur sind alle vier Prüfungen nach Artikel 18 Absatz 2 Buchstaben a bis d als durchgeführt erfasst.',fail:'Für den Importeur ist mindestens eine der vier Prüfungen nach Artikel 18 Absatz 2 Buchstaben a bis d als nicht bestätigt oder erst nach dem Inverkehrbringen bestätigt erfasst.'},
  },
  'assessment.k1.importer.details_complete':{
    en:{pass:'The importer details are recorded: name, trade name or trademark and postal address (Article 18(3)).',fail:'The importer details are incomplete: one or more of name, trade name or trademark and postal address is not recorded (Article 18(3)).'},
    pl:{pass:'Dane importera są zapisane: nazwa, nazwa handlowa lub znak towarowy i adres pocztowy (art. 18 ust. 3).',fail:'Dane importera są niekompletne: nie zapisano co najmniej jednej z pozycji: nazwa, nazwa handlowa lub znak towarowy, adres pocztowy (art. 18 ust. 3).'},
    de:{pass:'Die Angaben des Importeurs sind erfasst: Name, eingetragener Handelsname oder eingetragene Handelsmarke und Postanschrift (Artikel 18 Absatz 3).',fail:'Die Angaben des Importeurs sind unvollständig: Name, eingetragener Handelsname oder eingetragene Handelsmarke oder Postanschrift ist nicht erfasst (Artikel 18 Absatz 3).'},
  },
  'assessment.k1.distributor.verifications_recorded':{
    en:{pass:'All three verifications of Article 19(2), points (a) to (c), are recorded as carried out for the distributor.',fail:'At least one of the three verifications of Article 19(2), points (a) to (c), is recorded as not confirmed.'},
    pl:{pass:'Dla dystrybutora zapisano wszystkie trzy weryfikacje z art. 19 ust. 2 lit. a-c.',fail:'Co najmniej jedną z trzech weryfikacji z art. 19 ust. 2 lit. a-c zapisano jako niepotwierdzoną.'},
    de:{pass:'Für den Vertreiber sind alle drei Prüfungen nach Artikel 19 Absatz 2 Buchstaben a bis c als durchgeführt erfasst.',fail:'Für den Vertreiber ist mindestens eine der drei Prüfungen nach Artikel 19 Absatz 2 Buchstaben a bis c als nicht bestätigt erfasst.'},
  },
  'assessment.k1.deemed_manufacturer.obligations_assigned':{
    en:{pass:'Where an importer or distributor is recorded as placing the packaging under its own name or trademark, or as having modified it, the manufacturer role is recorded against that operator or its Union supplier (Article 21).',fail:'An importer or distributor is recorded as placing the packaging under its own name or trademark, or as having modified it, and the manufacturer role is recorded against neither that operator nor its Union supplier (Article 21).'},
    pl:{pass:'Gdy zapisano, że importer lub dystrybutor wprowadza opakowanie pod własną nazwą lub znakiem towarowym albo je zmodyfikował, rolę producenta zapisano temu podmiotowi albo jego unijnemu dostawcy (art. 21).',fail:'Zapisano, że importer lub dystrybutor wprowadza opakowanie pod własną nazwą lub znakiem towarowym albo je zmodyfikował, a roli producenta nie zapisano ani temu podmiotowi, ani jego unijnemu dostawcy (art. 21).'},
    de:{pass:'Ist erfasst, dass ein Importeur oder Vertreiber die Verpackung unter eigenem Namen oder eigener Marke in Verkehr bringt oder sie verändert hat, so ist die Rolle des Erzeugers diesem Akteur oder seinem Lieferanten in der Union zugeordnet (Artikel 21).',fail:'Es ist erfasst, dass ein Importeur oder Vertreiber die Verpackung unter eigenem Namen oder eigener Marke in Verkehr bringt oder sie verändert hat, und die Rolle des Erzeugers ist weder diesem Akteur noch seinem Lieferanten in der Union zugeordnet (Artikel 21).'},
  },
  'assessment.k1.chain_of_custody.recorded':{
    en:{pass:'Transfers of the packaging are recorded, and every importer and distributor linked to it is recorded as the receiving party of a transfer (Article 22(1)).',fail:'Transfers of the packaging are recorded, but at least one importer or distributor linked to it is not recorded as the receiving party of any transfer, so the identity of its supplier is not on record (Article 22(1)).'},
    pl:{pass:'Zapisano przekazania opakowania, a każdy powiązany z nim importer i dystrybutor jest zapisany jako strona przyjmująca przekazanie (art. 22 ust. 1).',fail:'Zapisano przekazania opakowania, ale co najmniej jeden powiązany z nim importer lub dystrybutor nie jest zapisany jako strona przyjmująca żadne przekazanie, więc tożsamość jego dostawcy nie jest zapisana (art. 22 ust. 1).'},
    de:{pass:'Übergaben der Verpackung sind erfasst, und jeder mit ihr verknüpfte Importeur und Vertreiber ist als empfangende Partei einer Übergabe erfasst (Artikel 22 Absatz 1).',fail:'Übergaben der Verpackung sind erfasst, aber mindestens ein mit ihr verknüpfter Importeur oder Vertreiber ist bei keiner Übergabe als empfangende Partei erfasst, sodass die Identität seines Lieferanten nicht erfasst ist (Artikel 22 Absatz 1).'},
  },
  'assessment.k1.chain_of_custody.retention_observed':{
    en:{pass:'Every recorded transfer carries a retention date that is not earlier than 5 years (single-use) or 10 years (reusable) after the transfer (Article 22(2)).',fail:'At least one recorded transfer carries a retention date earlier than 5 years (single-use) or 10 years (reusable) after the transfer, for the reusability recorded on the packaging (Article 22(2)).'},
    pl:{pass:'Każde zapisane przekazanie ma datę przechowywania nie wcześniejszą niż 5 lat (opakowanie jednorazowe) lub 10 lat (opakowanie wielokrotnego użytku) po przekazaniu (art. 22 ust. 2).',fail:'Co najmniej jedno zapisane przekazanie ma datę przechowywania wcześniejszą niż 5 lat (opakowanie jednorazowe) lub 10 lat (opakowanie wielokrotnego użytku) po przekazaniu, przy wielokrotności użycia zapisanej dla opakowania (art. 22 ust. 2).'},
    de:{pass:'Jede erfasste Übergabe trägt ein Aufbewahrungsdatum, das nicht früher als 5 Jahre (Einwegverpackung) oder 10 Jahre (wiederverwendbare Verpackung) nach der Übergabe liegt (Artikel 22 Absatz 2).',fail:'Mindestens eine erfasste Übergabe trägt ein Aufbewahrungsdatum, das früher als 5 Jahre (Einwegverpackung) oder 10 Jahre (wiederverwendbare Verpackung) nach der Übergabe liegt, bezogen auf die für die Verpackung erfasste Wiederverwendbarkeit (Artikel 22 Absatz 2).'},
  },
  'assessment.k1.substances.assessment_recorded':{
    en:{pass:'An assessment of substances of concern is recorded for the packaging, backed by an accepted evidence file, and names its substances and measures where it identified substances (Article 5(1)). The record is not a judgement that the presence of substances is minimised.',fail:'The assessment of substances of concern recorded for the packaging is incomplete: no accepted evidence file is linked, or substances were identified and no substance or no measure is recorded (Article 5(1)).'},
    pl:{pass:'Dla opakowania zapisano ocenę substancji zanieczyszczających, popartą zaakceptowanym plikiem dowodowym, a jeśli wskazała substancje, zapisuje ich nazwy i środki (art. 5 ust. 1). Zapis nie jest oceną, że obecność substancji zminimalizowano.',fail:'Zapisana dla opakowania ocena substancji zanieczyszczających jest niepełna: nie powiązano zaakceptowanego pliku dowodowego albo wskazano substancje, a nie zapisano żadnej substancji lub żadnego środka (art. 5 ust. 1).'},
    de:{pass:'Für die Verpackung ist eine Bewertung bedenklicher Stoffe erfasst, belegt durch eine akzeptierte Nachweisdatei, und sie nennt bei festgestellten Stoffen diese und die Maßnahmen (Artikel 5 Absatz 1). Die Erfassung ist kein Urteil, dass das Vorhandensein der Stoffe minimiert ist.',fail:'Die für die Verpackung erfasste Bewertung bedenklicher Stoffe ist unvollständig: Es ist keine akzeptierte Nachweisdatei verknüpft, oder es wurden Stoffe festgestellt und kein Stoff oder keine Maßnahme ist erfasst (Artikel 5 Absatz 1).'},
  },
  'assessment.k1.reuse_conditions.recorded':{
    en:{pass:'For the packaging recorded as reusable, all nine conditions of Article 11(1), points (a) to (i), are recorded as met. The minimum number of rotations is not compared.',fail:'For the packaging recorded as reusable, at least one of the nine conditions of Article 11(1), points (a) to (i), is recorded as not met. The minimum number of rotations is not compared.'},
    pl:{pass:'Dla opakowania zapisanego jako wielokrotnego użytku wszystkie dziewięć warunków z art. 11 ust. 1 lit. a-i zapisano jako spełnione. Minimalnej liczby rotacji nie porównuje się.',fail:'Dla opakowania zapisanego jako wielokrotnego użytku co najmniej jeden z dziewięciu warunków z art. 11 ust. 1 lit. a-i zapisano jako niespełniony. Minimalnej liczby rotacji nie porównuje się.'},
    de:{pass:'Für die als wiederverwendbar erfasste Verpackung sind alle neun Bedingungen des Artikels 11 Absatz 1 Buchstaben a bis i als erfüllt erfasst. Die Mindestzahl der Umläufe wird nicht verglichen.',fail:'Für die als wiederverwendbar erfasste Verpackung ist mindestens eine der neun Bedingungen des Artikels 11 Absatz 1 Buchstaben a bis i als nicht erfüllt erfasst. Die Mindestzahl der Umläufe wird nicht verglichen.'},
  },
  'assessment.k1.prohibited_formats.markets_covered':{
    en:{pass:'The packaging is not recorded in a format listed in Annex V, or in every Member State where it is placed on the market a derogation shown to be in force covers the format (Article 25(1), Annex V).',fail:'The packaging is recorded in a format listed in Annex V and is placed on the market in at least one Member State where no derogation shown to be in force covers it; the States are named in the input derived.prohibitedFormatUnexemptedMarkets (Article 25(1), Annex V).'},
    pl:{pass:'Opakowanie nie jest zapisane w formacie wymienionym w załączniku V albo w każdym państwie członkowskim, w którym jest wprowadzane do obrotu, format obejmuje odstępstwo wykazane jako obowiązujące (art. 25 ust. 1, załącznik V).',fail:'Opakowanie jest zapisane w formacie wymienionym w załączniku V i jest wprowadzane do obrotu w co najmniej jednym państwie członkowskim, w którym nie obejmuje go żadne odstępstwo wykazane jako obowiązujące; państwa wymieniono w wejściu derived.prohibitedFormatUnexemptedMarkets (art. 25 ust. 1, załącznik V).'},
    de:{pass:'Die Verpackung ist nicht in einem in Anhang V aufgeführten Format erfasst, oder in jedem Mitgliedstaat, in dem sie in Verkehr gebracht wird, deckt eine als geltend nachgewiesene Ausnahme das Format ab (Artikel 25 Absatz 1, Anhang V).',fail:'Die Verpackung ist in einem in Anhang V aufgeführten Format erfasst und wird in mindestens einem Mitgliedstaat in Verkehr gebracht, in dem keine als geltend nachgewiesene Ausnahme sie abdeckt; die Staaten sind in der Eingabe derived.prohibitedFormatUnexemptedMarkets genannt (Artikel 25 Absatz 1, Anhang V).'},
  },
  'assessment.k1.recycled_content.contact_sensitive_pet':{
    en:{pass:'The recycled share of the plastic mass computed from the bill of materials is at least 30 % for this contact-sensitive PET packaging (Article 7(1), point (a)). The method of Article 7(8) does not exist yet.',fail:'The recycled share of the plastic mass computed from the bill of materials is below 30 % for this contact-sensitive PET packaging (Article 7(1), point (a)). The method of Article 7(8) does not exist yet.'},
    pl:{pass:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi co najmniej 30 % dla tego opakowania z PET wrażliwego na kontakt (art. 7 ust. 1 lit. a). Metoda z art. 7 ust. 8 jeszcze nie istnieje.',fail:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi poniżej 30 % dla tego opakowania z PET wrażliwego na kontakt (art. 7 ust. 1 lit. a). Metoda z art. 7 ust. 8 jeszcze nie istnieje.'},
    de:{pass:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser kontaktsensiblen PET-Verpackung mindestens 30 % (Artikel 7 Absatz 1 Buchstabe a). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.',fail:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser kontaktsensiblen PET-Verpackung weniger als 30 % (Artikel 7 Absatz 1 Buchstabe a). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.'},
  },
  'assessment.k1.recycled_content.contact_sensitive_other_plastic':{
    en:{pass:'The recycled share of the plastic mass computed from the bill of materials is at least 10 % for this contact-sensitive packaging of plastic other than PET (Article 7(1), point (b)). The method of Article 7(8) does not exist yet.',fail:'The recycled share of the plastic mass computed from the bill of materials is below 10 % for this contact-sensitive packaging of plastic other than PET (Article 7(1), point (b)). The method of Article 7(8) does not exist yet.'},
    pl:{pass:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi co najmniej 10 % dla tego opakowania wrażliwego na kontakt z tworzywa innego niż PET (art. 7 ust. 1 lit. b). Metoda z art. 7 ust. 8 jeszcze nie istnieje.',fail:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi poniżej 10 % dla tego opakowania wrażliwego na kontakt z tworzywa innego niż PET (art. 7 ust. 1 lit. b). Metoda z art. 7 ust. 8 jeszcze nie istnieje.'},
    de:{pass:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser kontaktsensiblen Verpackung aus einem anderen Kunststoff als PET mindestens 10 % (Artikel 7 Absatz 1 Buchstabe b). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.',fail:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser kontaktsensiblen Verpackung aus einem anderen Kunststoff als PET weniger als 10 % (Artikel 7 Absatz 1 Buchstabe b). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.'},
  },
  'assessment.k1.recycled_content.single_use_plastic_beverage_bottle':{
    en:{pass:'The recycled share of the plastic mass computed from the bill of materials is at least 30 % for this single-use plastic beverage bottle (Article 7(1), point (c)). The method of Article 7(8) does not exist yet.',fail:'The recycled share of the plastic mass computed from the bill of materials is below 30 % for this single-use plastic beverage bottle (Article 7(1), point (c)). The method of Article 7(8) does not exist yet.'},
    pl:{pass:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi co najmniej 30 % dla tej jednorazowej plastikowej butelki na napoje (art. 7 ust. 1 lit. c). Metoda z art. 7 ust. 8 jeszcze nie istnieje.',fail:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi poniżej 30 % dla tej jednorazowej plastikowej butelki na napoje (art. 7 ust. 1 lit. c). Metoda z art. 7 ust. 8 jeszcze nie istnieje.'},
    de:{pass:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser Einweg-Getränkeflasche aus Kunststoff mindestens 30 % (Artikel 7 Absatz 1 Buchstabe c). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.',fail:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser Einweg-Getränkeflasche aus Kunststoff weniger als 30 % (Artikel 7 Absatz 1 Buchstabe c). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.'},
  },
  'assessment.k1.recycled_content.other_plastic':{
    en:{pass:'The recycled share of the plastic mass computed from the bill of materials is at least 35 % for this plastic packaging in the remaining category (Article 7(1), point (d)). The method of Article 7(8) does not exist yet.',fail:'The recycled share of the plastic mass computed from the bill of materials is below 35 % for this plastic packaging in the remaining category (Article 7(1), point (d)). The method of Article 7(8) does not exist yet.'},
    pl:{pass:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi co najmniej 35 % dla tego opakowania z tworzywa w pozostałej kategorii (art. 7 ust. 1 lit. d). Metoda z art. 7 ust. 8 jeszcze nie istnieje.',fail:'Udział tworzywa z recyklingu w masie tworzywa, obliczony z zestawienia materiałowego, wynosi poniżej 35 % dla tego opakowania z tworzywa w pozostałej kategorii (art. 7 ust. 1 lit. d). Metoda z art. 7 ust. 8 jeszcze nie istnieje.'},
    de:{pass:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser Kunststoffverpackung der übrigen Kategorie mindestens 35 % (Artikel 7 Absatz 1 Buchstabe d). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.',fail:'Der aus der Stückliste berechnete Rezyklatanteil an der Kunststoffmasse beträgt bei dieser Kunststoffverpackung der übrigen Kategorie weniger als 35 % (Artikel 7 Absatz 1 Buchstabe d). Die Methode nach Artikel 7 Absatz 8 gibt es noch nicht.'},
  },
};
// Texts of the rules added after the first K1 pass live in their own module; its entries win over the ones above.
Object.assign(explanationMessages,ruleExplanations);
// Exported so the fallback can be tested against the producer rather than against a copy of it. The
// behaviour worth pinning is the one nobody sees until it happens: a key from a package this repository
// never saw must reach the dossier verbatim, not as an invented sentence.
export function localizedTrace(trace,locale){
  const language=explanationMessages['assessment.recycled_content.minimum'][locale]?locale:'en';
  const codes=codeMessages[language];
  return (trace||[]).map((item)=>{
    const explanation=explanationMessages[item.explanationKey]?.[language];
    if(explanation)return {...item,message:item.passed?explanation.pass:explanation.fail};
    return {...item,message:codes[item.code]||item.explanationKey||item.code};
  });
}

function safeStoragePath(rootInput, key) {
  const root = resolve(rootInput);
  const target = resolve(root, key);
  if (!target.startsWith(`${root}${sep}`)) throw dossierError('DOSSIER_STORAGE_PATH_INVALID', 'Dossier storage path is invalid.', 500);
  return target;
}

// The tenant-prefixed key a dossier artifact must have, checked rather than assumed.
//
// `safeStoragePath` is lexical: it stops `..` from leaving the root, and it stops nothing else. On its own
// it does not establish that the key belongs to the caller's tenant, nor that the path it resolves is a
// regular file rather than a symlink pointing anywhere the process can read. Both were relied on
// implicitly on the download path.
function confinedArtifactPath(storageRoot, tenantId, storageKey) {
  const expectedPrefix = `${tenantId}/dossiers/`;
  const remainder = storageKey?.startsWith(expectedPrefix) ? storageKey.slice(expectedPrefix.length) : null;
  // `<tenant>/dossiers/<snapshot>/<file>` — exactly two further segments, so a key cannot climb or branch.
  if (!remainder || remainder.split('/').length !== 2 || remainder.split('/').some((segment) => !segment || segment === '.' || segment === '..')) {
    throw dossierError('DOSSIER_STORAGE_PATH_INVALID', 'Dossier storage path is invalid.', 500);
  }
  return safeStoragePath(storageRoot, storageKey);
}

// A tenant reset deletes the dossier_artifacts row; the file on disk was never removed by anything
// until this helper existed. Called after the row deletion already committed, so this is best-effort
// cleanup, not part
// of the reset's own success criteria — a missing file or a key that fails confinement is swallowed here.
export async function removeDossierStorageKey(storageRoot, tenantId, storageKey) {
  let target;
  try {
    target = confinedArtifactPath(storageRoot, tenantId, storageKey);
  } catch {
    return false;
  }
  try {
    // `confinedArtifactPath` is lexical, same as the equivalent evidence cleanup helper before this fix
    // a symlinked `<tenant>/dossiers` or snapshot directory would let `rm` follow it outside
    // storageRoot despite the string check passing. Checked against the parent's real path, not the file's
    // own — the file may legitimately already be gone. Compared against the exact canonical directory this
    // key's own tenant/snapshot prefix names, not merely "somewhere under root" — a symlink swapped for a
    // different in-root tenant's directory satisfies the weaker check without being the right one.
    const root = resolve(storageRoot);
    const canonicalRoot = await realpath(root);
    const canonicalParent = await realpath(dirname(target)).catch(() => null);
    if (canonicalParent === null) return false;
    const expectedParent = resolve(canonicalRoot, relative(root, dirname(target)));
    if (canonicalParent !== expectedParent) return false;
    await rm(target, { force: true });
    return true;
  } catch {
    return false;
  }
}

async function packagingSnapshot(client) {
  const rows = await client.query(
    `SELECT p.id,p.name,p.packaging_type,p.country,p.supplier_id,p.recycled_content_pct,s.name supplier_name,
            b.id bom_id,b.version bom_version,l.component_id,l.quantity,c.name component_name,c.mass_g,c.material_id,m.name material_name,m.family material_family
     FROM packaging p JOIN suppliers s ON s.tenant_id=p.tenant_id AND s.id=p.supplier_id
     JOIN boms b ON b.tenant_id=p.tenant_id AND b.packaging_id=p.id AND b.status='approved'
     LEFT JOIN bom_lines l ON l.tenant_id=b.tenant_id AND l.bom_id=b.id
     LEFT JOIN components c ON c.tenant_id=l.tenant_id AND c.id=l.component_id
     LEFT JOIN materials m ON m.tenant_id=c.tenant_id AND m.id=c.material_id
     ORDER BY p.id,l.component_id`,
  );
  return packagingItems(rows.rows);
}

// ---- the sections of a review ------------------------------------------------------------------------------------------------
// One shape for two callers: the freeze builds a review from the live rows, the dossier builds the same from what the database recorded at the freeze and requires
// the review to equal it. A field added to a review is added here (and to the record of migration 119), or the dossier refuses the review.
const byCodeUnit = (field) => (left, right) => (String(left[field]) < String(right[field]) ? -1 : String(left[field]) > String(right[field]) ? 1 : 0);
const instant = (value) => (value === null || value === undefined ? null : new Date(value).toISOString());

function packagingItems(rows) {
  const packages = new Map();
  for (const row of rows) {
    const pct = row.recycled_content_pct === null ? null : Number(row.recycled_content_pct);
    if (!packages.has(row.id)) packages.set(row.id, {
      id:row.id,name:row.name,packagingType:row.packaging_type,country:row.country,
      recycledContentPct:pct,
      // The columns of 1.4.0, stated again as the block the reader of schema 2 looks for; nothing is derived: a column that is empty is null.
      legacy:{country:row.country ?? null,packagingType:row.packaging_type ?? null,recycledContentPct:pct},
      supplier:{id:row.supplier_id,name:row.supplier_name},bom:{id:row.bom_id,version:row.bom_version,lines:[]},
    });
    if (row.component_id) packages.get(row.id).bom.lines.push({componentId:row.component_id,name:row.component_name,quantity:Number(row.quantity),massG:Number(row.mass_g),material:{id:row.material_id,name:row.material_name,family:row.material_family}});
  }
  for (const item of packages.values()) item.bom.lines.sort(byCodeUnit('componentId'));
  return [...packages.values()].sort(byCodeUnit('id'));
}

const assessmentItem = (base, locale) => ({ ...base, localizedExplanation:localizedTrace(base.explanation,locale), evaluatedAt:instant(base.evaluatedAt) });
const gapItem = (row, locale) => ({ ...row, localizedStatus:(codeMessages[locale]||codeMessages.en)[row.status]||row.status });
// The dates are read as text (`YYYY-MM-DD`): a date object is local midnight and can name the day before in UTC.
const ruleItem = ({ packageFormat, ...row }) => ({ ...row, ...(packageFormat ? { packageFormat } : {}) });
const infringementItem = (row) => ({ ...row, recordedAt:instant(row.recordedAt) });
const infringementsSection = (items) => (items.length ? [...items].sort(byCodeUnit('id')) : undefined);
const evidenceItem = (row) => ({id:row.id,requirementId:row.requirement_id,supplierId:row.supplier_id,evidenceType:row.evidence_type,version:row.version,filename:row.normalized_filename,mimeType:row.detected_mime,sizeBytes:Number(row.size_bytes),sha256:row.sha256,storageKey:row.storage_key,scanStatus:row.scan_status,reviewStatus:row.review_status,expiresAt:instant(row.expires_at),reviewedAt:instant(row.reviewed_at)});
// The records of the attached registers (migration 133): statements of the operator, never results. Read by one database function, so the freeze and the
// record of the freeze have the same shape; present only when there is one, so that a review without any is what it was before.
const registerRecords = async (client, locale) => (await client.query('SELECT item FROM openppwr_current_register_records($1)', [locale])).rows.map((row) => row.item);
const subjectKindsOf = (assessments, gaps) => [...new Set([...assessments, ...gaps].map((item) => item.subject.kind))].sort();

// The digests of the sections a review of schema 2 must have, composed from the record of the freeze (migrations 118 and 119), a page at a time.
export async function recordedSections(client, snapshotId, { locale, frozenAt }) {
  const of = async (kind) => (await client.query('SELECT facts FROM review_snapshot_basis WHERE snapshot_id = $1 AND kind = $2', [snapshotId, kind])).rows.map((row) => row.facts);
  const rules = await of('rule');
  const inForce = (await of('rule_in_force')).sort(byCodeUnit('ruleId'));
  const standingOf = standingResolver(inForce, rules, new Date(frozenAt ?? 0).toISOString().slice(0, 10));
  const label = (assessments, gaps) => labelHistoricalRules({ readiness:{ standingOf }, assessments, gaps, locale });
  const used = new Set();
  const kinds = new Set();
  const forWarnings = { assessments:[], gaps:[] };
  const digests = { assessments:[], gaps:[] };
  for (const kind of ['assessment', 'gap']) {
    let after = '';
    for (;;) {
      const page = (await client.query(
        `SELECT b.item_id, b.facts, t.facts -> 'evaluatedAt' AS evaluated_at FROM review_snapshot_basis b
           LEFT JOIN review_snapshot_basis t ON t.tenant_id = b.tenant_id AND t.snapshot_id = b.snapshot_id AND t.kind = 'assessment_time' AND t.item_id = b.item_id
          WHERE b.snapshot_id = $1 AND b.kind = $2 AND b.item_id > $3 ORDER BY b.item_id LIMIT 500`, [snapshotId, kind, after])).rows;
      if (!page.length) break;
      after = page[page.length - 1].item_id;
      for (const row of page) kinds.add(row.facts.subject.kind);
      if (kind === 'assessment') {
        const items = page.map((row) => assessmentItem({ ...row.facts, evaluatedAt:row.evaluated_at }, locale));
        for (const item of items) { used.add(`${item.ruleId}\u0000${item.ruleVersion}`); forWarnings.assessments.push({ ruleId:item.ruleId, ruleVersion:item.ruleVersion }); }
        for (const item of label(items, []).assessments) digests.assessments.push(elementDigest(item));
      } else {
        const items = page.map((row) => gapItem(row.facts, locale));
        for (const item of items) forWarnings.gaps.push({ rule_id:item.rule_id, rule_version:item.rule_version, status:item.status });
        for (const item of label([], items).gaps) digests.gaps.push(elementDigest(item));
      }
    }
  }
  const [organization] = await of('organization');
  const records = [];
  let afterRecord = '';
  for (;;) {
    const page = (await client.query(`SELECT item_id, facts FROM review_snapshot_basis WHERE snapshot_id = $1 AND kind = 'register_record' AND item_id > $2 ORDER BY item_id LIMIT 500`, [snapshotId, afterRecord])).rows;
    if (!page.length) break;
    afterRecord = page[page.length - 1].item_id;
    for (const row of page) records.push(elementDigest(row.facts));
  }
  return {
    organization:sectionDigest(organization),
    subjectKinds:sectionDigest([...kinds].sort()),
    // Present only when a result, gap or stated infringement is about an operator (migration 136).
    subjectNames:sectionDigest(await of('subject_name').then((names) => (names.length ? names : undefined))),
    packaging:sectionDigest(packagingItems(await of('packaging_line'))),
    annexDocuments:sectionDigest(await of('annex')),
    assessments:elementDigest(digests.assessments.sort()),
    // Present only when there is one, so that a review without any is what it was before the record existed.
    recordedInfringements:sectionDigest(infringementsSection((await of('recorded_infringement')).map(infringementItem))),
    rulesInForce:sectionDigest(inForce),
    historicalRuleWarnings:sectionDigest(label(forWarnings.assessments, forWarnings.gaps).warnings),
    rules:sectionDigest(rules.filter((row) => used.has(`${row.rule_id}\u0000${row.version}`)).map(ruleItem)),
    evidence:sectionDigest((await of('evidence')).map(evidenceItem)),
    // As `sectionDigest` of the list in the review, of items digested a page at a time.
    operatorRecords:records.length ? elementDigest(records.sort()) : sectionDigest(undefined),
    gaps:elementDigest(digests.gaps.sort()),
  };
}

// The generator version is stamped into the frozen snapshot, the dossier and the audit event, and is
// the thing a reader uses to know which build produced an artifact they are relying on. It was a
// hardcoded literal that stopped matching the build at 0.2.0-beta.1, so every dossier this candidate
// produced claimed to come from a version that had not built it — in a product whose central claim is
// that its artifacts are reproducible from a known revision. Read from the same build metadata
// `/v1/version` reports, so the two can never disagree again.
export async function freezeReviewSnapshot(pool, identity, { locale = 'en', at = new Date(), generatorVersion = process.env.OPENPPWR_VERSION || 'unknown' } = {}) {
  if (!['en','pl','de'].includes(locale)) throw dossierError('LOCALE_NOT_AVAILABLE', 'Requested locale is unavailable.', 409);
  // The extended deadline class: this transaction reads a whole tenant's packaging, assessments, rules,
  // evidence and gaps and then verifies every audit event the tenant has. Whatever bound a deployment
  // chooses for an interactive read is the wrong bound for this, which is why the class is named here
  // rather than a number chosen here.
  return withReviewSlot(identity, 'review', () => withTenantTransaction(pool, identity, async (client) => {
    // Serialise the freeze against concurrent work in the same tenant, before reading anything.
    //
    // The transaction runs at READ COMMITTED, so each statement sees a newer committed snapshot than the
    // last. The readiness check ran first and the gap list was read many statements later, which left a
    // window: a gap committed in between passed the check and then appeared *inside* the frozen review. The
    // freeze still succeeded, and the artifact it produced said the review was complete while containing an
    // open gap.
    //
    // An advisory lock rather than SERIALIZABLE: this codebase already uses `pg_advisory_xact_lock` for
    // bootstrap and for the audit chain, so the pattern is established, and a serialisation failure here
    // would surface to the caller as a retry they did not ask for. The lock is released with the
    // transaction. The key is namespaced away from the audit chain's, which locks on the tenant identifier
    // alone — two different exclusions sharing one key would deadlock the pair for no reason.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [reviewSerializationKey(identity.tenantId)]);
    // What "ready" means is decided in `review-readiness.mjs`: every packaging record has a current, non-blocking
    // assessment for every rule version in force today and no open gap for a rule in force. Results under rules
    // that are no longer in force do not block and are labelled historical in the snapshot below.
    const readiness = await reviewReadiness(client, { at });
    const refusal = readinessError(readiness);
    if (refusal) throw readinessRefused(refusal, readiness);
    const tenant = await client.query('SELECT id,slug,name,disclaimer FROM tenants WHERE id=$1', [identity.tenantId]);
    const assessments = await client.query(
      `SELECT a.id,a.packaging_id,a.subject_kind,a.subject,a.rule_id,a.rule_version,a.supersedes_id,a.input_snapshot,a.evidence_snapshot,a.evaluated_at,r.outcome,r.explanation,r.evidence_ids
       FROM assessments a JOIN assessment_results r ON r.tenant_id=a.tenant_id AND r.assessment_id=a.id WHERE a.status='completed' ORDER BY a.subject_kind,a.subject_key,a.id`,
    );
    const rules = await client.query(`SELECT rule_id,version,source_reference,publication_date::text AS publication_date,effective_from::text AS effective_from,effective_to::text AS effective_to,lifecycle_status,reviewer_status,required_inputs,required_evidence,applicability,checks FROM rule_versions WHERE (rule_id,version) IN (SELECT rule_id,rule_version FROM assessments WHERE status='completed') ORDER BY rule_id,version`);
    // The format of the package a rule version came from, where the version came from a package the deployment holds. A rule version loaded without a
    // package (the fixture rule of a test installation) states none: the field is left out, not guessed.
    const packageFormats = new Map((await client.query(`SELECT rv.rule_id, rv.version, p.schema_version FROM rule_versions rv JOIN rule_packages p ON p.tenant_id=rv.tenant_id AND p.package_id=rv.package_id AND p.package_version=rv.package_version`)).rows.map((row) => [`${row.rule_id}\u0000${row.version}`, row.schema_version]));
    const evidence = await client.query(`SELECT tenant_id,id,requirement_id,supplier_id,evidence_type,version,normalized_filename,detected_mime,size_bytes,sha256,storage_key,scan_status,review_status,expires_at,reviewed_at FROM evidence_files WHERE scan_status='clean' AND review_status='accepted' ORDER BY supplier_id,evidence_type,version,id`);
    const gaps = await client.query(`SELECT id,packaging_id,subject_kind,subject,rule_id,rule_version,deduplication_key,current_assessment_id,status,owner_id,remediation_notes,remediation_evidence_ids,history FROM gaps ORDER BY id`);
    // The stated infringements that let the review be complete (migration 125): shown, never folded into the results, which stay FAIL.
    const infringements = await client.query(
      `SELECT i.id, jsonb_build_object('kind', i.subject_kind) || i.subject AS subject, i.rule_id, i.rule_version, e.assessment_id, i.note, i.actions, i.recorded_by, i.recorded_at
         FROM openppwr_effective_infringements($1::uuid, $2::timestamptz) e JOIN recorded_infringements i ON i.tenant_id = $1::uuid AND i.id = e.infringement_id`, [identity.tenantId, at.toISOString()]);
    const recordedInfringements = infringementsSection(infringements.rows.map((row) => infringementItem({ id:row.id, subject:row.subject, ruleId:row.rule_id, ruleVersion:row.rule_version, assessmentId:row.assessment_id, note:row.note, actions:row.actions, recordedBy:row.recorded_by, recordedAt:row.recorded_at })));
    const operatorRecords = await registerRecords(client, locale);
    const audit = await verifyAuditChain(client);
    if (!audit.valid) throw dossierError('AUDIT_CHAIN_INVALID', 'Audit verification failed.', 409);
    const frozenAt = at.toISOString();
    const assessmentItems = assessments.rows.map((row) => assessmentItem({id:row.id,packagingId:row.packaging_id,subject:{kind:row.subject_kind,...row.subject},ruleId:row.rule_id,ruleVersion:row.rule_version,supersedesId:row.supersedes_id,inputSnapshot:row.input_snapshot,evidenceSnapshot:row.evidence_snapshot,outcome:row.outcome,explanation:row.explanation,evidenceIds:row.evidence_ids,evaluatedAt:row.evaluated_at}, locale));
    const gapItems = gaps.rows.map(({subject_kind:subjectKind,subject,...row})=>gapItem({...row,subject:{kind:subjectKind,...subject}}, locale));
    // Results and gaps under rules that are not in force are kept and labelled, never dropped: `ruleStanding` on each
    // entry, and one `historicalRuleWarnings` entry per rule version that the dossier prints in the snapshot's language.
    const labelled = labelHistoricalRules({ readiness, assessments:assessmentItems, gaps:gapItems, locale });
    const operatorIds = [...new Set([...assessmentItems, ...gapItems, ...(recordedInfringements ?? [])].map((item) => item.subject?.operatorId).filter(Boolean))].sort();
    const subjectNames = operatorIds.length
      ? (await client.query('SELECT id::text AS id, legal_name AS name FROM economic_operators WHERE id::text = ANY($1::text[]) ORDER BY id', [operatorIds])).rows.map(({ id, name }) => ({ id, name }))
      : [];
    const snapshot = {
      schemaVersion:subjectNames.length ? SCHEMA_VERSION_2_SUBJECTS : operatorRecords.length ? SCHEMA_VERSION_2_NAMED : SCHEMA_VERSION_2,generatorVersion,locale,frozenAt,generatedAt:frozenAt,
      subjectKinds:subjectKindsOf(assessmentItems, gapItems),
      organization:tenant.rows[0],
      packaging:await packagingSnapshot(client),
      annexDocuments:await annexDocumentVersions(client),
      assessments:labelled.assessments,
      rulesInForce:readiness.inForce.map((rule) => ({ruleId:rule.ruleId,version:rule.version})),
      historicalRuleWarnings:labelled.warnings,
      rules:rules.rows.map((row) => ruleItem({ ...row, packageFormat:packageFormats.get(`${row.rule_id}\u0000${row.version}`) })),
      evidence:evidence.rows.map(evidenceItem),
      gaps:labelled.gaps,
      auditVerification:audit,
      ...(recordedInfringements ? { recordedInfringements } : {}),
      ...(operatorRecords.length ? { operatorRecords } : {}),
      ...(subjectNames.length ? { subjectNames } : {}),
    };
    // Re-checked immediately before the row is written, against the same view the snapshot was built from.
    // The lock above is what makes this hold; this assertion is what makes a future writer that forgets the
    // lock fail loudly rather than silently produce an artifact claiming a completeness it does not have.
    const changed = await staleAgainstRecomputation(client, identity, { at });
    if (changed.length) throw readinessRefused('READY_FOR_REVIEW_STALE', { ...readiness, stale: [...new Map([...(readiness.stale ?? []), ...changed].map((item) => [item.packagingId ?? `${item.subjectKind}\u0000${JSON.stringify(item.subject)}`, item])).values()] });
    const recheck = await reviewReadiness(client, { at });
    const recheckRefusal = readinessError(recheck);
    if (recheckRefusal) throw readinessRefused(recheckRefusal, recheck);
    const snapshotId = randomUUID();
    const snapshotHash = sha256(stableStringify(snapshot));
    await client.query(`INSERT INTO review_snapshots (tenant_id,id,locale,generator_version,frozen_at,frozen_by,snapshot,snapshot_sha256) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`, [identity.tenantId,snapshotId,locale,generatorVersion,frozenAt,identity.actorId,stableStringify(snapshot),snapshotHash]);
    // The register writes take no lock of the freeze: one committed between the read above and the record the insert made would leave a review that no
    // dossier accepts. Read again; a difference refuses the freeze and rolls it back. The registers only grow, so equal before and after means equal between.
    if (sectionDigest(await registerRecords(client, locale)) !== sectionDigest(operatorRecords)) {
      throw dossierError('REVIEW_RECORDS_CHANGED', 'A register record was added while the review was being frozen. Freeze the review again.', 409);
    }
    await appendAudit(client, { tenantId:identity.tenantId,actorId:identity.actorId,action:'review_snapshot.frozen',entityType:'review_snapshot',entityId:snapshotId,payload:{snapshotHash,locale,generatorVersion,auditHead:audit.head},occurredAt:frozenAt });
    return { id:snapshotId,status:'READY_FOR_REVIEW',locale,generatorVersion,frozenAt,snapshotSha256:snapshotHash,auditVerification:audit };
  }, { deadline: 'extended' }));
}

// The Annex VII technical documentation and the Annex VIII declaration of conformity of every packaging in the
// snapshot that has them, as PDF and JSON, named annex/<packaging id>/<document>.<ext>. They are generated in the
// snapshot's locale with the snapshot's own timestamp, so regenerating gives the same bytes. A packaging with no
// recorded document contributes nothing; a document with gaps or without a signature is included and says so on its
// own first page (the banner), because leaving it out would hide the gap from the reviewer.
// Documents are append-only and versioned: the latest recorded version at generation time is the one included.
// The versions of the Annex VII and VIII documents that exist at the freeze, per packaging. The dossier takes these versions and no
// later ones (R2-06): a document recorded, or a declaration signed, after the freeze is not part of what was frozen.
export async function annexDocumentVersions(client) {
  const documentation = await client.query('SELECT packaging_id, max(version)::int AS version FROM technical_documentation GROUP BY packaging_id ORDER BY packaging_id');
  const declaration = await client.query('SELECT packaging_id, max(version)::int AS version FROM eu_declarations_of_conformity GROUP BY packaging_id ORDER BY packaging_id');
  const byPackaging = new Map();
  for (const row of documentation.rows) byPackaging.set(row.packaging_id, { packagingId: row.packaging_id, technicalDocumentationVersion: row.version, declarationVersion: null });
  for (const row of declaration.rows) byPackaging.set(row.packaging_id, { ...(byPackaging.get(row.packaging_id) ?? { packagingId: row.packaging_id, technicalDocumentationVersion: null }), declarationVersion: row.version });
  return [...byPackaging.values()];
}

export async function annexDocumentFiles(client, snapshot) {
  const files = [];
  const generators = [['technical-documentation', generateTechnicalDocumentation], ['declaration-of-conformity', generateDeclarationOfConformity]];
  // A snapshot frozen before the versions were recorded has no `annexDocuments`: it keeps the earlier behaviour (the latest version).
  const frozenVersions = Array.isArray(snapshot.annexDocuments) ? new Map(snapshot.annexDocuments.map((entry) => [entry.packagingId, entry])) : null;
  for (const item of snapshot.packaging || []) {
    for (const [name, generate] of generators) {
      let document;
      let pinned = {};
      if (frozenVersions) {
        const version = frozenVersions.get(item.id)?.[name === 'technical-documentation' ? 'technicalDocumentationVersion' : 'declarationVersion'];
        if (!version) continue;
        pinned = { version, ...(name === 'declaration-of-conformity' ? { signedUntil: snapshot.frozenAt } : {}) };
      }
      try {
        document = await generate(client, { packagingId: item.id, locale: snapshot.locale, generatedAt: snapshot.frozenAt || snapshot.generatedAt, ...pinned });
      } catch (error) {
        if (error?.code === 'DOCUMENT_NOT_FOUND') continue;
        throw error;
      }
      files.push({ name: `annex/${annexPathSegment(item.id)}/${name}.pdf`, content: await renderAnnexDocumentPdf(document) });
      files.push({ name: `annex/${annexPathSegment(item.id)}/${name}.json`, content: Buffer.from(stableStringify(document)) });
    }
  }
  return files;
}

export async function generateDossier(pool, identity, { snapshotId, storageRoot, at = new Date() }) {
  const createdPaths = [];
  try {
    return await withTenantTransaction(pool, identity, async (client) => {
      // The review is not parsed here: its text goes to the thread that builds the dossier. What this request needs from it is the schema, the digest and
      // the three short lists that say which files to read.
      const selected = await client.query(`SELECT snapshot_sha256, snapshot->>'schemaVersion' AS schema_version FROM review_snapshots WHERE id=$1`, [snapshotId]);
      if (!selected.rowCount) throw dossierError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
      const existing = await client.query('SELECT id,artifact_type,sha256,size_bytes FROM dossier_artifacts WHERE snapshot_id=$1 ORDER BY artifact_type', [snapshotId]);
      if (existing.rowCount) return { snapshotId, replayed:true, artifacts:existing.rows };
      if (isSchema2(selected.rows[0].schema_version)) return await generateDossier2(client, identity, { snapshotId, storageRoot, recorded: selected.rows[0].snapshot_sha256, createdPaths, at });
      selected.rows[0] = (await client.query('SELECT * FROM review_snapshots WHERE id=$1', [snapshotId])).rows[0];
      const snapshot = selected.rows[0].snapshot;
      // The frozen snapshot is verified against the digest recorded beside it, before anything is built from
      // it. That digest was computed at freeze time and then never read again.
      //
      // The runtime role cannot UPDATE `review_snapshots`, and that is correctly enforced — so this is not
      // guarding against the application. It guards against the cases a stored digest exists for at all:
      // storage corruption, a partial or mismatched restore, and a privileged owner. A dossier is produced to
      // be relied on by a third party; building one from a snapshot that no longer matches what was frozen
      // would put that party's name on the wrong facts, and the manifest would verify perfectly against them.
      const recorded = selected.rows[0].snapshot_sha256;
      if (recorded && sha256(stableStringify(snapshot)) !== recorded) {
        throw dossierError('REVIEW_SNAPSHOT_INTEGRITY_MISMATCH', 'The frozen review no longer matches its recorded digest.', 500);
      }
      const evidenceFiles = [];
      for (const item of snapshot.evidence || []) evidenceFiles.push({ name:`${item.id}-${item.filename}`, content:await readVerifiedEvidence(storageRoot,{tenantId:identity.tenantId,storageKey:item.storageKey,sizeBytes:item.sizeBytes,sha256:item.sha256}) });
      const annexFiles = await annexDocumentFiles(client,snapshot);
      let built;
      try { built = await buildDossierArtifacts(snapshot,evidenceFiles,annexFiles); } catch (error) {
        // The two refusals of the builder are about the snapshot and not about the request: the schema is one this release cannot render, or the snapshot does not fit
        // the schema it names. Both are stated with their code and, for the second, the first problems found, and are not an anonymous 500.
        // The PDF is drawn in a worker thread with a time, a memory and an input limit; a refusal keeps its code and status (503, 413, 500).
        if (error?.code?.startsWith('DOSSIER_PDF_')) throw dossierError(error.code, error.message, error.status ?? 500);
        if (error?.code === 'DOSSIER_SCHEMA_UNSUPPORTED') throw Object.assign(dossierError('DOSSIER_SCHEMA_UNSUPPORTED', error.message, 422), { details: { schemaVersion: snapshot?.schemaVersion ?? null } });
        if (error?.code === 'DOSSIER_SNAPSHOT_INVALID') throw Object.assign(dossierError('DOSSIER_SNAPSHOT_INVALID', error.message, 422), { details: { problems: (error.problems ?? error.details?.problems ?? []).slice(0, 20) } });
        throw error;
      }
      // Schema 2 carries the digest of the snapshot it was built from; it must be the one recorded at the freeze.
      if (built.snapshotSha256 !== undefined && recorded && built.snapshotSha256 !== recorded) {
        throw dossierError('REVIEW_SNAPSHOT_INTEGRITY_MISMATCH', 'The digest of the built dossier differs from the one recorded at the freeze.', 500);
      }
      if (isSchema2(snapshot?.schemaVersion)) {
        // The PDF was drawn a moment ago, in a worker thread, from this very snapshot: drawing it a second time here would double the cost for no
        // evidence (and the verifier's own drawing is the limited, isolated one). What this check adds is the rest: the manifest against the files,
        // the evidence against the snapshot, the scope, the disclaimer. The manifest hash given is the one of the manifest just built.
        const checked = await verifyDossierArchive(built.zip, { expectedSnapshotSha256: recorded, expectedManifestSha256: sha256(Buffer.from(built.manifest)), reproducePdf: false });
        if (!checked.valid) throw Object.assign(dossierError('DOSSIER_SELF_CHECK_FAILED', 'The archive that was built does not verify against the frozen review.', 500), { details: { errors: checked.errors.slice(0, 5).map((error) => error.code) } });
      }
      const files = [
        {type:'json',name:'dossier.json',content:Buffer.from(built.json)},
        {type:'pdf',name:'dossier.pdf',content:built.pdf},
        {type:'manifest',name:'checksum-manifest.json',content:Buffer.from(built.manifest)},
        {type:'zip',name:'dossier.zip',content:built.zip},
      ];
      const directoryKey = `${identity.tenantId}/dossiers/${snapshotId}`;
      const directory = safeStoragePath(storageRoot,`${directoryKey}/placeholder`).replace(/[\\/]placeholder$/,'');
      await mkdir(directory,{recursive:true,mode:0o700});
      const metadata = [];
      for (const file of files) {
        const key = `${directoryKey}/${file.name}`;
        const path = safeStoragePath(storageRoot,key);
        await writeFile(path,file.content,{flag:'wx',mode:0o600});
        createdPaths.push(path);
        const id = randomUUID();
        const checksum = sha256(file.content);
        await client.query(`INSERT INTO dossier_artifacts (tenant_id,id,snapshot_id,artifact_type,storage_key,sha256,size_bytes,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [identity.tenantId,id,snapshotId,file.type,key,checksum,file.content.length,identity.actorId,at.toISOString()]);
        metadata.push({id,artifactType:file.type,sha256:checksum,sizeBytes:file.content.length});
      }
      await appendAudit(client, { tenantId:identity.tenantId,actorId:identity.actorId,action:'dossier.generated',entityType:'review_snapshot',entityId:snapshotId,payload:{artifacts:metadata.map((item) => ({type:item.artifactType,sha256:item.sha256,sizeBytes:item.sizeBytes}))},occurredAt:at.toISOString() });
      return { snapshotId,replayed:false,artifacts:metadata,annexDocuments:annexFiles.length };
      // Extended for the same reason as the freeze above, and for one more: this transaction stays open
      // across evidence reads, PDF and ZIP construction and four file writes, so the connection is held
      // for work that is not a database statement at all.
    }, { deadline: 'extended' });
  } catch (error) {
    for (const path of createdPaths) await rm(path,{force:true}).catch(() => {});
    // A review that differs from the database is an event in the audit chain (migration 117). The transaction that raised it is rolled back, so the event is
    // written in one of its own; the line of the process log is the second record, for when the database is what is in doubt.
    if (error?.code === 'REVIEW_SNAPSHOT_DATABASE_MISMATCH' || error?.code === 'REVIEW_SNAPSHOT_INTEGRITY_MISMATCH') {
      const differences = (error.details?.differences ?? []).slice(0, 20);
      process.stderr.write(`${JSON.stringify({ level: 'error', event: 'dossier.refused', code: error.code, tenantId: identity.tenantId, actorId: identity.actorId, snapshotId, differences })}\n`);
      await withTenantTransaction(pool, identity, (client) => appendAudit(client, { action:'dossier.refused', entityType:'review_snapshot', entityId:snapshotId, payload:{ code:error.code, differences } })).catch((auditError) => process.stderr.write(`${JSON.stringify({ level: 'error', event: 'dossier.refused.audit_failed', code: auditError?.code ?? null, snapshotId })}\n`));
    }
    throw error;
  }
}

// One dossier is built at a time in a process: the build holds the review, the PDF and the archive in memory (about 800 MB at 1000 packagings judged by 128 rules,
// against a container limit of 1 GB), so a second request is told to come back instead of being built beside the first.
let dossierBuilding = false;
export const dossierBuildBusy = () => dossierBuilding;
// A seam for tests only: a function awaited while the build is held, so a test can place a second request inside the first one's build without timing.
export const dossierBuildHooks = { afterAcquire: null };

const IDENTITIES_SQL = `SELECT json_build_object(
  'basis', (SELECT coalesce(json_agg(json_build_object('kind', kind, 'id', item_id, 'why', why)), '[]'::json) FROM openppwr_snapshot_basis_differences($1::uuid)),
  'evidence', (SELECT coalesce(json_agg(json_build_array(id, sha256)), '[]'::json) FROM evidence_files),
  'packaging', (SELECT coalesce(json_agg(id), '[]'::json) FROM packaging),
  'rules', (SELECT coalesce(json_agg(json_build_array(rule_id, version)), '[]'::json) FROM rule_versions)
)::text AS identities`;

// Schema 2: the database is read, the thread builds, the result is written. Nothing between is made of the review in the thread of the request.
async function generateDossier2(client, identity, { snapshotId, storageRoot, recorded, createdPaths, at }) {
  if (dossierBuilding) throw Object.assign(dossierError('DOSSIER_BUSY', 'Another dossier is being built; try again in a minute.', 429), { retryAfterSeconds: 60 });
  dossierBuilding = true;
  try {
    await dossierBuildHooks.afterAcquire?.();
    const row = (await client.query(`SELECT snapshot::text AS snapshot_text, snapshot->'evidence' AS evidence, snapshot->'packaging' AS packaging, snapshot->'annexDocuments' AS annex_documents, snapshot->>'locale' AS locale, snapshot->>'frozenAt' AS frozen_at, snapshot->>'generatedAt' AS generated_at FROM review_snapshots WHERE id=$1`, [snapshotId])).rows[0];
    // The files the review quotes are named here (the paths are confined to the storage root) and read and verified by the process that builds: the digest of a large file is
    // seconds of work, and the bytes are not held by this process.
    const evidence = [];
    for (const item of row.evidence || []) evidence.push({ name:`${item.id}-${item.filename}`, path:await confinedEvidencePath(storageRoot,{tenantId:identity.tenantId,storageKey:item.storageKey}), expect:{ sizeBytes:item.sizeBytes, sha256:item.sha256 } });
    const annex = await annexDocumentFiles(client, { packaging:row.packaging, annexDocuments:row.annex_documents, locale:row.locale, frozenAt:row.frozen_at, generatedAt:row.generated_at });
    const recordedRows = JSON.parse((await client.query(IDENTITIES_SQL, [snapshotId])).rows[0].identities);
    recordedRows.sections = await recordedSections(client, snapshotId, { locale:row.locale, frozenAt:row.frozen_at });
    const identities = JSON.stringify(recordedRows);
    const directoryKey = `${identity.tenantId}/dossiers/${snapshotId}`;
    const directory = safeStoragePath(storageRoot,`${directoryKey}/placeholder`).replace(/[\\/]placeholder$/,'');
    await mkdir(directory,{recursive:true,mode:0o700});
    const input = { snapshotText:row.snapshot_text, recordedSha256:recorded, identitiesText:identities, evidence, annex, outputDir:directory, workDir:resolve(storageRoot) };
    row.snapshot_text = null;
    let built;
    try { built = await buildDossierIsolated(input); } catch (error) {
      await rmdir(directory).catch(() => {});
      if (error?.code === 'DOSSIER_SCHEMA_UNSUPPORTED' || error?.code === 'DOSSIER_SNAPSHOT_INVALID' || error?.code === 'REVIEW_SNAPSHOT_DATABASE_MISMATCH' || error?.code === 'DOSSIER_SELF_CHECK_FAILED' || error?.code === 'EVIDENCE_INTEGRITY_MISMATCH' || error?.code === 'REVIEW_SNAPSHOT_INTEGRITY_MISMATCH' || error?.code === 'DOSSIER_INPUT_TOO_LARGE' || error?.code?.startsWith('DOSSIER_PDF_')) {
        throw Object.assign(dossierError(error.code, error.message, error.status ?? 500), { details: error.details ?? (error.problems ? { problems: error.problems.slice(0, 20) } : undefined) });
      }
      throw error;
    }
    const metadata = [];
    for (const file of built.files) {
      createdPaths.push(file.path);
      const key = `${directoryKey}/${file.name}`;
      const id = randomUUID();
      await client.query(`INSERT INTO dossier_artifacts (tenant_id,id,snapshot_id,artifact_type,storage_key,sha256,size_bytes,created_by,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [identity.tenantId,id,snapshotId,file.type,key,file.sha256,file.size,identity.actorId,at.toISOString()]);
      metadata.push({id,artifactType:file.type,sha256:file.sha256,sizeBytes:file.size});
    }
    await appendAudit(client, { tenantId:identity.tenantId,actorId:identity.actorId,action:'dossier.generated',entityType:'review_snapshot',entityId:snapshotId,payload:{artifacts:metadata.map((item) => ({type:item.artifactType,sha256:item.sha256,sizeBytes:item.sizeBytes}))},occurredAt:at.toISOString() });
    return { snapshotId,replayed:false,artifacts:metadata,annexDocuments:annex.length };
  } finally {
    dossierBuilding = false;
  }
}

// Authorization decides *whether* the caller may have the artifact. It says nothing about whether the bytes
// on disk are still the bytes the dossier attests to, and until 2026-07-30 this function read the file and
// sent it unchecked — while the row beside it carried the digest and the length the whole time.
//
// A dossier exists to be relied on by a third party. Serving content that no longer matches its recorded
// digest, from the endpoint whose purpose is to produce evidence, is the failure that matters most here: the
// manifest would still verify against itself, and the delivered file would not be what it describes.
//
// `readVerifiedEvidence` had done this for evidence files since Stage 2. The dossier path simply never
// adopted it, which is the ordinary way a control ends up applied to one of two similar routes.
export async function downloadDossierArtifact(client, { artifactId, storageRoot }) {
  const selected = await client.query('SELECT * FROM dossier_artifacts WHERE id=$1', [artifactId]);
  if (!selected.rowCount) throw dossierError('RESOURCE_NOT_FOUND', 'Resource not found.', 404);
  const artifact = selected.rows[0];
  const target = confinedArtifactPath(storageRoot, artifact.tenant_id, artifact.storage_key);
  // O_NOFOLLOW on the final component, and a stat that insists on a regular file: a symlink placed where the
  // artifact should be would otherwise be followed wherever it points.
  let handle;
  let content;
  let digest;
  try {
    handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const metadata = await handle.stat();
    if (!metadata.isFile()) throw dossierError('DOSSIER_STORAGE_PATH_INVALID', 'Dossier storage path is invalid.', 500);
    // Read in pieces and hashed as they arrive: a file of 90 MB hashed in one call is a quarter of a second in which no other request is answered.
    const chunks = [];
    const hash = createHash('sha256');
    let length = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: 1 << 20 })) { chunks.push(chunk); hash.update(chunk); length += chunk.length; }
    content = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, length);
    digest = hash.digest('hex');
  } catch (error) {
    if (error.code === 'DOSSIER_STORAGE_PATH_INVALID') throw error;
    throw dossierError('DOSSIER_STORAGE_UNAVAILABLE', 'Dossier storage is unavailable.', 500);
  } finally {
    await handle?.close().catch(() => {});
  }
  // Size first, because it is the cheap half of the same question, then the digest. A deliberate 500 rather
  // than a 404: the caller was entitled to this artifact, and "we hold something that does not match what we
  // recorded" is a fact they must not be allowed to mistake for "it does not exist".
  if (content.length !== Number(artifact.size_bytes) || digest !== artifact.sha256) {
    throw dossierError('DOSSIER_INTEGRITY_MISMATCH', 'Dossier artifact integrity verification failed.', 500);
  }
  return { artifact, content };
}
