// SPDX-License-Identifier: Apache-2.0
//
// EU declaration of conformity in the model structure of Annex VIII to Regulation (EU) 2025/40 (Article 39),
// assembled from the data the manufacturer entered (migration 049) and from the technical documentation it refers to.
//
// What this module is, and is not
//
//   * It ASSEMBLES a document. The product does not declare conformity and does not decide it. The declaration is
//     the manufacturer's: Annex VIII item 3 ("issued under the sole responsibility of the manufacturer") is the
//     wording of the annex, and Article 39(4) puts the responsibility on the manufacturer that draws it up.
//   * The document states conformity only when the manufacturer entered that statement
//     (`manufacturer_confirms_conformity_demonstrated = true`, Article 39(1)). Without it the sentence of Annex VIII
//     item 5 ("the object of the declaration ... is in conformity ...") is not written at all; the item shows its
//     label and what was entered.
//   * An item that was not entered leaves the document as an explicitly named gap with the point of the annex it
//     belongs to. Nothing is defaulted. A document with gaps is INCOMPLETE and says it is a draft.
//   * A document is presented as carrying a signature only when a signature record exists, is bound by digest to the
//     exact content being shown, and the declaration has no gaps. The product records the act of signing; it holds
//     no signature image and does not sign.
//   * German text carries the German-dossier marker `REQUIRES HUMAN DE REGULATORY REVIEW`.
//   * It is not a declaration of conformity of the product with the Regulation and not legal advice.

import { createHash } from 'node:crypto';
import {
  DE_REGULATORY_REVIEW_MARKER, DOCUMENT_STATUS, DocumentValidationError, SHARED_TEXT,
  buildTechnicalDocumentation, formatOperatorAddress, isPresent, loadTechnicalDocumentation, optionalIsoDate, optionalText,
  rejectUnknownKeys, requireUuid, resolveDocumentLocale,
} from './technical-documentation.mjs';

export const DECLARATION_OF_CONFORMITY_SCHEMA = 'openppwr.declaration-of-conformity.v1';

export const DECLARATION_STATUS = Object.freeze({
  INCOMPLETE: 'INCOMPLETE',
  COMPLETE_UNSIGNED: 'COMPLETE_UNSIGNED',
  COMPLETE_SIGNATURE_RECORDED: 'COMPLETE_SIGNATURE_RECORDED',
  SIGNATURE_DIGEST_MISMATCH: 'SIGNATURE_DIGEST_MISMATCH',
});

// The columns whose content a signature binds. Everything the declaration says, nothing that is housekeeping.
export const DECLARATION_CONTENT_FIELDS = Object.freeze([
  'packaging_id', 'version', 'documentation_id', 'declaration_number', 'packaging_unique_identification',
  'manufacturer_operator_id', 'authorised_representative_operator_id', 'packaging_description',
  'other_union_acts_reference', 'other_union_acts_none_applicable', 'notified_body_applicable', 'notified_body_name',
  'notified_body_address', 'notified_body_number', 'notified_body_intervention', 'notified_body_certificate_details',
  'additional_information', 'manufacturer_confirms_conformity_demonstrated',
]);

export function declarationContentDigest(declaration) {
  const content = {};
  for (const field of DECLARATION_CONTENT_FIELDS) content[field] = declaration[field] ?? null;
  const canonical = JSON.stringify(Object.fromEntries(Object.keys(content).sort().map((key) => [key, content[key]])));
  return createHash('sha256').update(canonical).digest('hex');
}

const DECLARATION_TEXT = Object.freeze({
  en: {
    title: 'EU declaration of conformity',
    numberLabel: 'EU declaration of conformity No',
    draftBanner: 'DRAFT - NOT A DECLARATION OF CONFORMITY. Items of Annex VIII are missing or the document is not signed. The text below becomes a declaration only when the manufacturer has completed it and signed it on its own responsibility.',
    unsignedBanner: 'NOT SIGNED. The data is complete, but no signature of the manufacturer is recorded: this is not yet a declaration.',
    signedBanner: 'A signature of the manufacturer is recorded in the product for exactly this content. The product has not assessed conformity; the declaration is the manufacturer\'s.',
    mismatchBanner: 'THE RECORDED SIGNATURE DOES NOT MATCH THE CONTENT SHOWN. This document is not presented as signed.',
    disclaimer: 'Assembled by OpenPPWR Community from data entered by the manufacturer. The product does not make the declaration, does not assess or certify conformity with Regulation (EU) 2025/40 and is not legal advice. By drawing up the declaration, the manufacturer assumes responsibility for the compliance of the packaging with the Regulation (Article 39(4)).',
    i1: 'No ... (unique identification of the packaging):',
    i2: 'Name and address of the manufacturer and, where applicable, the manufacturer\'s authorised representative:',
    i3: 'This declaration of conformity is issued under the sole responsibility of the manufacturer.',
    i4: 'Object of the declaration (identification of the packaging allowing traceability): description of the packaging:',
    i5: 'The object of the declaration referred to point 4 is in conformity with the relevant Union harmonisation legislation: ... (reference to the other Union acts applied).',
    i5Label: 'Reference to the other Union acts applied:',
    i5None: 'No other Union act applies (stated by the manufacturer).',
    i6: 'References to the relevant harmonised standards or the common specifications used or references to the other technical specifications in relation to which conformity is declared:',
    i7: 'Where applicable, the notified body ... (name, address, number) ... performed ... (description of intervention) ... and issued the certificate(s): ... (details, including the date of the certificate(s), and, where appropriate, information on the duration and conditions of validity):',
    i7None: 'No notified body was involved (stated by the manufacturer).',
    i7Name: 'name', i7Address: 'address', i7Number: 'number', i7Intervention: 'intervention', i7Certificates: 'certificate(s)',
    i8: 'Additional information:',
    conformityStatement: 'Statement that the requirements laid down in or pursuant to Articles 5 to 12 have been demonstrated',
    conformityMade: 'Made by the manufacturer (entered in the product).',
    conformityNegative: 'The manufacturer entered that this has NOT been demonstrated. This cannot be issued as a declaration.',
    signedFor: 'Signed for and on behalf of:',
    place: '(place and date of issue):',
    nameFunction: '(name, function)',
    signature: '(signature)',
    signatureNone: 'NOT SIGNED - no signature recorded',
    signatureRecorded: 'signature recorded in the product',
    signatureMethods: { handwritten_on_printout: 'handwritten on a printout', qualified_electronic_signature: 'qualified electronic signature', other_recorded_by_signatory: 'other act recorded by the signatory' },
    signatureRef: 'signed copy / signature at',
    mismatch: 'recorded signature does not match this content',
    docWarning: 'The technical documentation this declaration refers to is incomplete',
    docRef: 'Technical documentation (Annex VII point 4: kept together with the declaration)',
    version: 'version',
    retention: 'Annex VII point 4: kept together with the technical documentation for 5 years after single-use packaging has been placed on the market and 10 years after reusable packaging has been placed on the market.',
    language: 'Article 39(2): drawn up in, or translated into, the language(s) required by the Member State in which the packaging is placed on the market.',
  },
  pl: {
    title: 'Deklaracja zgodności UE',
    numberLabel: 'Deklaracja zgodności UE nr',
    draftBanner: 'SZKIC - TO NIE JEST DEKLARACJA ZGODNOŚCI. Brakuje pozycji załącznika VIII albo dokument nie jest podpisany. Poniższy tekst staje się deklaracją dopiero po uzupełnieniu go przez wytwórcę i podpisaniu na jego odpowiedzialność.',
    unsignedBanner: 'NIEPODPISANA. Dane są kompletne, ale nie zapisano podpisu wytwórcy: to jeszcze nie jest deklaracja.',
    signedBanner: 'W produkcie zapisano podpis wytwórcy dla dokładnie tej treści. Produkt nie ocenił zgodności; deklaracja jest deklaracją wytwórcy.',
    mismatchBanner: 'ZAPISANY PODPIS NIE ODPOWIADA POKAZANEJ TREŚCI. Dokument nie jest przedstawiany jako podpisany.',
    disclaimer: 'Złożone przez OpenPPWR Community z danych wprowadzonych przez wytwórcę. Produkt nie wydaje deklaracji, nie ocenia ani nie poświadcza zgodności z rozporządzeniem (UE) 2025/40 i nie jest poradą prawną. Sporządzając deklarację, wytwórca przyjmuje odpowiedzialność za zgodność opakowania z rozporządzeniem (art. 39 ust. 4).',
    i1: 'Nr ... (jednoznaczna identyfikacja opakowania):',
    i2: 'Nazwa i adres wytwórcy oraz, w stosownych przypadkach, jego upoważnionego przedstawiciela:',
    i3: 'Niniejsza deklaracja zgodności wydana zostaje na wyłączną odpowiedzialność wytwórcy:',
    i4: 'Przedmiot deklaracji (identyfikacja opakowania umożliwiająca jego identyfikowalność): opis opakowania:',
    i5: 'Opisany w pkt 4 przedmiot deklaracji jest zgodny z odpowiednimi przepisami unijnego prawodawstwa harmonizacyjnego: ... (odniesienie do innych zastosowanych aktów Unii):',
    i5Label: 'Odniesienie do innych zastosowanych aktów Unii:',
    i5None: 'Żaden inny akt Unii nie ma zastosowania (oświadczenie wytwórcy).',
    i6: 'Odniesienia do odpowiednich norm zharmonizowanych lub wspólnych specyfikacji, które zastosowano, lub do innych specyfikacji technicznych, w oparciu o które deklarowana jest zgodność:',
    i7: 'W stosownych przypadkach - jednostka notyfikowana ... (nazwa, adres, numer) przeprowadziła ... (opis interwencji) i wydała certyfikat/certyfikaty: ... (szczegółowe informacje, w tym data certyfikatu/certyfikatów oraz, w stosownych przypadkach, informacja o okresie i warunkach ważności):',
    i7None: 'Nie zaangażowano jednostki notyfikowanej (oświadczenie wytwórcy).',
    i7Name: 'nazwa', i7Address: 'adres', i7Number: 'numer', i7Intervention: 'interwencja', i7Certificates: 'certyfikat(y)',
    i8: 'Informacje dodatkowe:',
    conformityStatement: 'Oświadczenie, że wykazano spełnienie wymogów ustanowionych w art. 5-12 lub zgodnie z nimi',
    conformityMade: 'Złożone przez wytwórcę (wprowadzone w produkcie).',
    conformityNegative: 'Wytwórca wprowadził, że tego NIE wykazano. Nie można tego wydać jako deklaracji.',
    signedFor: 'Podpisano w imieniu:',
    place: '(miejsce i data wydania):',
    nameFunction: '(imię i nazwisko, stanowisko)',
    signature: '(podpis)',
    signatureNone: 'NIEPODPISANA - nie zapisano podpisu',
    signatureRecorded: 'podpis zapisany w produkcie',
    signatureMethods: { handwritten_on_printout: 'odręcznie na wydruku', qualified_electronic_signature: 'kwalifikowany podpis elektroniczny', other_recorded_by_signatory: 'inna czynność zapisana przez podpisującego' },
    signatureRef: 'podpisana kopia / podpis dostępny w',
    mismatch: 'zapisany podpis nie odpowiada tej treści',
    docWarning: 'Dokumentacja techniczna, do której odnosi się deklaracja, jest niekompletna',
    docRef: 'Dokumentacja techniczna (załącznik VII pkt 4: przechowywana razem z deklaracją)',
    version: 'wersja',
    retention: 'Załącznik VII pkt 4: przechowywana razem z dokumentacją techniczną przez pięć lat po wprowadzeniu do obrotu opakowania jednorazowego użytku i dziesięć lat po wprowadzeniu do obrotu opakowania wielokrotnego użytku.',
    language: 'Art. 39 ust. 2: sporządzona w języku lub językach wymaganych przez państwo członkowskie, w którym opakowanie wprowadza się do obrotu, albo przetłumaczona na nie.',
  },
  de: {
    title: 'EU-Konformitätserklärung',
    numberLabel: 'EU-Konformitätserklärung Nr.',
    draftBanner: 'ENTWURF - KEINE KONFORMITÄTSERKLÄRUNG. Angaben des Anhangs VIII fehlen oder das Dokument ist nicht unterzeichnet. Der folgende Text wird erst zur Erklärung, wenn der Erzeuger ihn vervollständigt und in eigener Verantwortung unterzeichnet hat.',
    unsignedBanner: 'NICHT UNTERZEICHNET. Die Daten sind vollständig, aber es ist keine Unterschrift des Erzeugers erfasst: Dies ist noch keine Erklärung.',
    signedBanner: 'Im Produkt ist eine Unterschrift des Erzeugers für genau diesen Inhalt erfasst. Das Produkt hat die Konformität nicht bewertet; die Erklärung ist die des Erzeugers.',
    mismatchBanner: 'DIE ERFASSTE UNTERSCHRIFT PASST NICHT ZUM GEZEIGTEN INHALT. Dieses Dokument wird nicht als unterzeichnet dargestellt.',
    disclaimer: 'Von OpenPPWR Community aus den vom Erzeuger erfassten Daten zusammengestellt. Das Produkt gibt die Erklärung nicht ab, bewertet oder bescheinigt die Konformität mit der Verordnung (EU) 2025/40 nicht und ist keine Rechtsberatung. Mit der Ausstellung der Erklärung übernimmt der Erzeuger die Verantwortung dafür, dass die Verpackungen den Anforderungen der Verordnung genügen (Artikel 39 Absatz 4).',
    i1: 'Nr. ... (eindeutige Kennung der Verpackung):',
    i2: 'Name und Anschrift des Erzeugers und gegebenenfalls des Bevollmächtigten des Erzeugers:',
    i3: 'Die alleinige Verantwortung für die Ausstellung dieser Konformitätserklärung trägt der Erzeuger.',
    i4: 'Gegenstand der Erklärung (Kennung der Verpackung zwecks Rückverfolgbarkeit): Beschreibung der Verpackung:',
    i5: 'Der unter Nummer 4 genannte Gegenstand der Erklärung erfüllt die einschlägigen Rechtsvorschriften der Union in Bezug auf die Harmonisierung: ... (Verweis auf die anderen angewandten Rechtsakte der Union).',
    i5Label: 'Verweis auf die anderen angewandten Rechtsakte der Union:',
    i5None: 'Keine anderen Rechtsakte der Union sind anwendbar (Erklärung des Erzeugers).',
    i6: 'Angabe der einschlägigen harmonisierten Normen oder gemeinsamen Spezifikationen, die zugrunde gelegt wurden, oder Angabe anderer technischer Spezifikationen, für die die Konformität erklärt wird:',
    i7: 'Die notifizierte Stelle ... (Name, Anschrift, Kennnummer) ... hat, falls anwendbar, ... (Beschreibung ihrer Maßnahme) durchgeführt und die folgende(n) Bescheinigung(en) ausgestellt: ... (Einzelheiten, einschließlich des Datums der Bescheinigung(en), und gegebenenfalls Angaben zur Dauer und zu den Gültigkeitsbedingungen):',
    i7None: 'Keine notifizierte Stelle war beteiligt (Erklärung des Erzeugers).',
    i7Name: 'Name', i7Address: 'Anschrift', i7Number: 'Kennnummer', i7Intervention: 'Maßnahme', i7Certificates: 'Bescheinigung(en)',
    i8: 'Zusätzliche Angaben:',
    conformityStatement: 'Erklärung, dass die Erfüllung der Anforderungen nach oder gemäß den Artikeln 5 bis 12 nachgewiesen wurde',
    conformityMade: 'Vom Erzeuger abgegeben (im Produkt erfasst).',
    conformityNegative: 'Der Erzeuger hat erfasst, dass dies NICHT nachgewiesen wurde. Dies kann nicht als Erklärung ausgestellt werden.',
    signedFor: 'Unterzeichnet für und im Namen von:',
    place: '(Ort und Datum der Ausstellung):',
    nameFunction: '(Name, Funktion)',
    signature: '(Unterschrift)',
    signatureNone: 'NICHT UNTERZEICHNET - keine Unterschrift erfasst',
    signatureRecorded: 'Unterschrift im Produkt erfasst',
    signatureMethods: { handwritten_on_printout: 'handschriftlich auf einem Ausdruck', qualified_electronic_signature: 'qualifizierte elektronische Signatur', other_recorded_by_signatory: 'andere vom Unterzeichner erfasste Handlung' },
    signatureRef: 'unterzeichnete Kopie / Signatur abrufbar unter',
    mismatch: 'die erfasste Unterschrift passt nicht zu diesem Inhalt',
    docWarning: 'Die technische Dokumentation, auf die sich diese Erklärung bezieht, ist unvollständig',
    docRef: 'Technische Dokumentation (Anhang VII Nummer 4: zusammen mit der Erklärung aufbewahrt)',
    version: 'Version',
    retention: 'Anhang VII Nummer 4: zusammen mit der technischen Dokumentation fünf Jahre nach dem Inverkehrbringen von Einwegverpackungen und zehn Jahre nach dem Inverkehrbringen von wiederverwendbaren Verpackungen aufbewahrt.',
    language: 'Artikel 39 Absatz 2: in der oder den Sprachen abgefasst oder in diese übersetzt, die der Mitgliedstaat verlangt, in dem die Verpackung in Verkehr gebracht wird.',
  },
});

function entry(ref, label, value, extra = {}) {
  return { ref, label, status: isPresent(value) ? 'PROVIDED' : 'MISSING', value: isPresent(value) ? String(value) : null, ...extra };
}

// ---------------------------------------------------------------------------------------------------
export function buildDeclarationOfConformity(data, { locale = 'en', generatedAt } = {}) {
  resolveDocumentLocale(locale);
  if (!data || typeof data !== 'object' || !data.declaration) {
    throw new DocumentValidationError('buildDeclarationOfConformity needs the data returned by loadDeclarationOfConformity.', { code: 'DOCUMENT_DATA_MISSING' });
  }
  if (!isPresent(generatedAt)) {
    throw new DocumentValidationError('generatedAt is required so that the output is reproducible.', { code: 'DOCUMENT_GENERATED_AT_MISSING' });
  }
  const t = DECLARATION_TEXT[locale];
  const shared = SHARED_TEXT[locale];
  const d = data.declaration;
  const items = [];

  items.push(entry('Annex VIII heading, (*1)', t.numberLabel, d.declaration_number));
  items.push(entry('Annex VIII item 1', t.i1, d.packaging_unique_identification));

  // Item 2: name AND address. A party without an address is a named gap, not a half-filled line.
  const manufacturerAddress = formatOperatorAddress(data.manufacturer);
  const manufacturerLines = [];
  if (isPresent(data.manufacturer?.legal_name)) manufacturerLines.push(data.manufacturer.legal_name);
  if (manufacturerAddress) manufacturerLines.push(manufacturerAddress);
  const item2 = entry('Annex VIII item 2', t.i2, manufacturerLines.join('\n'));
  if (item2.status === 'PROVIDED' && !manufacturerAddress) {
    item2.status = 'MISSING';
    item2.note = `${shared.manufacturer}: ${data.manufacturer.legal_name} - ${shared.missing} (address)`;
  }
  items.push(item2);
  let item2Representative = null;
  if (d.authorised_representative_operator_id) {
    const address = formatOperatorAddress(data.representative);
    const lines = [data.representative?.legal_name, address].filter(isPresent);
    item2Representative = entry('Annex VIII item 2', `${t.i2.split(' and, where')[0]} - ${shared.authorisedRepresentative}`, lines.join('\n'));
    if (item2Representative.status === 'PROVIDED' && !address) { item2Representative.status = 'MISSING'; item2Representative.note = `${shared.authorisedRepresentative} - ${shared.missing} (address)`; }
    items.push(item2Representative);
  }

  // Item 3 is the wording of the annex. It states who is responsible, not that the packaging conforms.
  items.push({ ref: 'Annex VIII item 3', label: t.i3, status: 'PROVIDED', value: null, fixedText: true });

  items.push(entry('Annex VIII item 4', t.i4, d.packaging_description));

  // Article 39(1) and item 5: the sentence of conformity is written only on the manufacturer's own statement.
  const confirms = d.manufacturer_confirms_conformity_demonstrated;
  const item5Value = isPresent(d.other_union_acts_reference) ? d.other_union_acts_reference
    : d.other_union_acts_none_applicable === true ? t.i5None : null;
  const item5 = entry('Annex VIII item 5', confirms === true ? t.i5 : t.i5Label, item5Value);
  items.push(item5);
  const statement = { ref: 'Article 39(1), Annex VII point 1', label: t.conformityStatement, status: confirms === true ? 'PROVIDED' : 'MISSING', value: confirms === true ? t.conformityMade : null };
  if (confirms === false) statement.note = t.conformityNegative;
  items.push(statement);

  // Item 6: what the manufacturer listed in the technical documentation it refers to, nothing else.
  const standards = data.documentationData?.standards ?? [];
  const standardLines = standards.map((s) => s.reference);
  items.push(entry('Annex VIII item 6', t.i6, standardLines.join('\n'), { entries: standardLines }));

  // Item 7.
  if (d.notified_body_applicable === null || d.notified_body_applicable === undefined) {
    items.push(entry('Annex VIII item 7', t.i7, null));
  } else if (d.notified_body_applicable === false) {
    items.push(entry('Annex VIII item 7', t.i7, t.i7None));
  } else {
    const parts = [
      [t.i7Name, d.notified_body_name], [t.i7Address, d.notified_body_address], [t.i7Number, d.notified_body_number],
      [t.i7Intervention, d.notified_body_intervention], [t.i7Certificates, d.notified_body_certificate_details],
    ];
    for (const [label, value] of parts) items.push(entry('Annex VIII item 7', `${t.i7.split(' ... ')[0]} - ${label}`, value));
  }

  // Item 8 is "additional information": optional by nature, never a gap.
  items.push(entry('Annex VIII item 8', t.i8, d.additional_information, { optional: true }));

  const gaps = items.filter((e) => !e.optional && e.status === 'MISSING').map((e) => ({ ref: e.ref, label: e.label }));

  // Signature block (Annex VIII). Never presented as signed unless a record exists, matches the content and there are no gaps.
  const digest = declarationContentDigest(d);
  // The latest signature on the microsecond the database stored (`created_at_us`); the rows arrive ordered by (created_at, id), which breaks a tie.
  const micros = (row) => { try { return BigInt(row.created_at_us); } catch { return null; } };
  const ordered = [...(data.signatures ?? [])];
  if (ordered.every((row) => micros(row) !== null)) ordered.sort((a, b) => { const x = micros(a); const y = micros(b); return x < y ? -1 : x > y ? 1 : 0; });
  const latest = ordered.at(-1) ?? null;
  let signature;
  if (!latest) signature = { state: 'NONE' };
  else if (latest.content_sha256 !== digest) signature = { state: 'DIGEST_MISMATCH', recordedDigest: latest.content_sha256, currentDigest: digest };
  else signature = {
    state: 'RECORDED', signedOnBehalfOf: latest.signed_on_behalf_of, placeOfIssue: latest.place_of_issue, dateOfIssue: latest.date_of_issue,
    signatoryName: latest.signatory_name, signatoryFunction: latest.signatory_function, method: latest.signature_method,
    reference: latest.signature_reference ?? null, recordedAt: latest.created_at instanceof Date ? latest.created_at.toISOString() : latest.created_at,
  };

  let status;
  if (gaps.length > 0) status = DECLARATION_STATUS.INCOMPLETE;
  else if (signature.state === 'RECORDED') status = DECLARATION_STATUS.COMPLETE_SIGNATURE_RECORDED;
  else if (signature.state === 'DIGEST_MISMATCH') status = DECLARATION_STATUS.SIGNATURE_DIGEST_MISMATCH;
  else status = DECLARATION_STATUS.COMPLETE_UNSIGNED;

  const warnings = [];
  const documentationDocument = data.documentationData
    ? buildTechnicalDocumentation(data.documentationData, { locale, generatedAt })
    : null;
  if (!documentationDocument) warnings.push(`${t.docWarning} (${shared.missing})`);
  else if (documentationDocument.status !== DOCUMENT_STATUS.COMPLETE) warnings.push(`${t.docWarning}: ${documentationDocument.gaps.length}`);

  const document = {
    schema: DECLARATION_OF_CONFORMITY_SCHEMA,
    kind: 'eu-declaration-of-conformity',
    regulation: 'Regulation (EU) 2025/40, Annex VIII',
    locale,
    status,
    generatedAt,
    packaging: { id: d.packaging_id, name: data.packaging?.name ?? null },
    version: d.version,
    technicalDocumentation: { id: d.documentation_id, version: data.documentationData?.documentation?.version ?? null, status: documentationDocument?.status ?? null },
    manufacturer: data.manufacturer ? { id: data.manufacturer.id, name: data.manufacturer.legal_name, address: manufacturerAddress } : null,
    authorisedRepresentative: data.representative ? { id: data.representative.id, name: data.representative.legal_name, address: formatOperatorAddress(data.representative) } : null,
    conformityStatementByManufacturer: confirms === true ? true : confirms === false ? false : null,
    items,
    gaps,
    warnings,
    signature,
    contentSha256: digest,
    regulatoryReview: locale === 'de' ? DE_REGULATORY_REVIEW_MARKER : null,
    disclaimer: t.disclaimer,
  };
  document.text = renderDeclarationText(document);
  return document;
}

export function renderDeclarationText(document) {
  const locale = resolveDocumentLocale(document.locale);
  const t = DECLARATION_TEXT[locale];
  const shared = SHARED_TEXT[locale];
  const lines = [];
  lines.push(t.title);
  if (document.regulatoryReview) lines.push(document.regulatoryReview);
  const banners = {
    INCOMPLETE: t.draftBanner, COMPLETE_UNSIGNED: t.unsignedBanner,
    COMPLETE_SIGNATURE_RECORDED: t.signedBanner, SIGNATURE_DIGEST_MISMATCH: t.mismatchBanner,
  };
  lines.push(`${shared.status}: ${document.status} - ${banners[document.status]}`);
  lines.push(`${shared.packaging}: ${document.packaging.id}${document.packaging.name ? ` (${document.packaging.name})` : ''}; ${shared.version}: ${document.version}`);
  lines.push(`${shared.generated}: ${document.generatedAt}`);
  lines.push('');
  for (const e of document.items) {
    if (e.fixedText) { lines.push(`[${e.ref}] ${e.label}`); continue; }
    lines.push(`[${e.ref}] ${e.label}`);
    if (e.status === 'PROVIDED') {
      for (const line of String(e.value).split('\n')) lines.push(`    ${line}`);
    } else if (e.optional) {
      lines.push(`    ${shared.none}`);
    } else {
      lines.push(`    ${shared.missing} [${e.ref}]${e.note ? ` - ${e.note}` : ''}`);
    }
  }
  lines.push('');
  // Signature block: one of three honest states.
  const s = document.signature;
  lines.push(`[Annex VIII] ${t.signedFor}`);
  if (s.state === 'RECORDED') {
    lines.push(`    ${s.signedOnBehalfOf}`);
    lines.push(`    ${t.place} ${s.placeOfIssue}, ${s.dateOfIssue}`);
    lines.push(`    ${t.nameFunction} ${s.signatoryName}, ${s.signatoryFunction}`);
    lines.push(`    ${t.signature} ${t.signatureRecorded}: ${t.signatureMethods[s.method]}${s.reference ? `; ${t.signatureRef}: ${s.reference}` : ''}`);
  } else if (s.state === 'DIGEST_MISMATCH') {
    lines.push(`    ${t.mismatch}`);
  } else {
    lines.push(`    ${t.signatureNone}`);
    lines.push(`    ${t.place} ${shared.missing} [Annex VIII]`);
    lines.push(`    ${t.nameFunction} ${shared.missing} [Annex VIII]`);
    lines.push(`    ${t.signature} ${shared.missing} [Annex VIII]`);
  }
  lines.push('');
  lines.push(`${t.docRef}: ${document.technicalDocumentation.id}${document.technicalDocumentation.version ? ` (${t.version} ${document.technicalDocumentation.version})` : ''}`);
  lines.push(t.retention);
  lines.push(t.language);
  for (const warning of document.warnings) lines.push(`! ${warning}`);
  lines.push('');
  lines.push(`${shared.gaps}: ${document.gaps.length}`);
  if (document.gaps.length === 0) lines.push(shared.noGaps);
  for (const gap of document.gaps) lines.push(`  - [${gap.ref}] ${gap.label}`);
  lines.push('');
  lines.push(document.disclaimer);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------
// Database access. Same conventions as technical-documentation.mjs: a client inside a tenant transaction.
const DECLARATION_FIELDS = Object.freeze({
  declarationNumber: 'declaration_number',
  packagingUniqueIdentification: 'packaging_unique_identification',
  packagingDescription: 'packaging_description',
  otherUnionActsReference: 'other_union_acts_reference',
  notifiedBodyName: 'notified_body_name',
  notifiedBodyAddress: 'notified_body_address',
  notifiedBodyNumber: 'notified_body_number',
  notifiedBodyIntervention: 'notified_body_intervention',
  notifiedBodyCertificateDetails: 'notified_body_certificate_details',
  additionalInformation: 'additional_information',
});

function optionalBoolean(name, value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'boolean') throw new DocumentValidationError(`${name} must be true, false or omitted.`, { details: [name] });
  return value;
}

export async function recordDeclarationOfConformity(client, { actorId, packagingId, documentationId, manufacturerOperatorId, authorisedRepresentativeOperatorId = null, fields = {}, otherUnionActsNoneApplicable = null, notifiedBodyApplicable = null, manufacturerConfirmsConformityDemonstrated = null } = {}) {
  const actor = requireUuid('actorId', actorId);
  if (!isPresent(packagingId) || typeof packagingId !== 'string') throw new DocumentValidationError('packagingId is required.', { details: ['packagingId'] });
  const documentation = requireUuid('documentationId', documentationId);
  const manufacturer = requireUuid('manufacturerOperatorId', manufacturerOperatorId);
  const representative = authorisedRepresentativeOperatorId === null ? null : requireUuid('authorisedRepresentativeOperatorId', authorisedRepresentativeOperatorId);
  rejectUnknownKeys('fields', fields, Object.keys(DECLARATION_FIELDS));
  const columns = {};
  for (const [key, column] of Object.entries(DECLARATION_FIELDS)) columns[column] = optionalText(key, fields[key], key === 'packagingDescription' || key === 'additionalInformation' ? 20000 : 4000);
  const noneApplicable = optionalBoolean('otherUnionActsNoneApplicable', otherUnionActsNoneApplicable);
  if (noneApplicable === false) throw new DocumentValidationError('otherUnionActsNoneApplicable is true or omitted; false is not a statement (Annex VIII item 5).', { details: ['otherUnionActsNoneApplicable'] });
  if (noneApplicable === true && columns.other_union_acts_reference) throw new DocumentValidationError('Annex VIII item 5 is either a reference or the statement that none applies, not both.', { details: ['otherUnionActsReference'] });
  const notified = optionalBoolean('notifiedBodyApplicable', notifiedBodyApplicable);
  const notifiedDetails = ['notified_body_name', 'notified_body_address', 'notified_body_number', 'notified_body_intervention', 'notified_body_certificate_details'];
  if (notified !== true && notifiedDetails.some((c) => columns[c] !== null)) throw new DocumentValidationError('Notified body details are accepted only when notifiedBodyApplicable is true (Annex VIII item 7).', { details: ['notifiedBodyApplicable'] });
  const confirms = optionalBoolean('manufacturerConfirmsConformityDemonstrated', manufacturerConfirmsConformityDemonstrated);

  await client.query(`SELECT pg_advisory_xact_lock(hashtext('eu_declaration:' || openppwr_current_tenant()::text || ':' || $1))`, [packagingId]);
  const next = await client.query('SELECT coalesce(max(version), 0) + 1 AS version FROM eu_declarations_of_conformity WHERE packaging_id = $1', [packagingId]);
  const names = Object.keys(columns);
  const inserted = await client.query(
    `INSERT INTO eu_declarations_of_conformity (tenant_id, id, packaging_id, version, documentation_id, manufacturer_operator_id,
       authorised_representative_operator_id, other_union_acts_none_applicable, notified_body_applicable,
       manufacturer_confirms_conformity_demonstrated, ${names.join(', ')}, recorded_by)
     VALUES (openppwr_current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, ${names.map((_, i) => `$${i + 9}`).join(', ')}, $${names.length + 9})
     RETURNING id, version`,
    [packagingId, next.rows[0].version, documentation, manufacturer, representative, noneApplicable, notified, confirms, ...names.map((n) => columns[n]), actor]);
  return inserted.rows[0];
}

// `signedUntil` (an ISO time) leaves out the signatures recorded after it: the dossier of a frozen review shows the declaration as it
// stood at the freeze.
export async function loadDeclarationOfConformity(client, { packagingId, version = null, signedUntil = null } = {}) {
  if (!isPresent(packagingId) || typeof packagingId !== 'string') throw new DocumentValidationError('packagingId is required.', { details: ['packagingId'] });
  const found = await client.query(
    `SELECT * FROM eu_declarations_of_conformity WHERE packaging_id = $1 AND ($2::int IS NULL OR version = $2) ORDER BY version DESC LIMIT 1`,
    [packagingId, version]);
  if (found.rowCount === 0) return null;
  const declaration = found.rows[0];
  const operator = 'id, legal_name, address_line, postal_code, city, country_code';
  const documentVersion = await client.query('SELECT version FROM technical_documentation WHERE id = $1', [declaration.documentation_id]);
  const [packaging, manufacturer, representative, signatures, documentationData] = await Promise.all([
    client.query('SELECT id, name FROM packaging WHERE id = $1', [packagingId]),
    client.query(`SELECT ${operator} FROM economic_operators WHERE id = $1`, [declaration.manufacturer_operator_id]),
    declaration.authorised_representative_operator_id
      ? client.query(`SELECT ${operator} FROM economic_operators WHERE id = $1`, [declaration.authorised_representative_operator_id])
      : { rows: [] },
    client.query(`SELECT id, signed_on_behalf_of, place_of_issue, date_of_issue::text AS date_of_issue, signatory_name, signatory_function,
                         signature_method, signature_reference, content_sha256, created_at, (extract(epoch from created_at) * 1000000)::bigint::text AS created_at_us
                    FROM eu_declaration_signatures WHERE declaration_id = $1 AND ($2::timestamptz IS NULL OR created_at <= $2::timestamptz) ORDER BY created_at, id`, [declaration.id, signedUntil]),
    documentVersion.rowCount ? loadTechnicalDocumentation(client, { packagingId, version: documentVersion.rows[0].version }) : null,
  ]);
  return {
    declaration, packaging: packaging.rows[0] ?? null, manufacturer: manufacturer.rows[0] ?? null,
    representative: representative.rows[0] ?? null, signatures: signatures.rows, documentationData,
  };
}

// Records that a named person signed THIS version of the declaration. Refuses an incomplete declaration: a signature on
// a declaration with gaps would make the gaps look intended. The digest binds the record to the content.
export async function recordDeclarationSignature(client, { actorId, packagingId, version, signedOnBehalfOf, placeOfIssue, dateOfIssue, signatoryName, signatoryFunction, signatureMethod, signatureReference = null } = {}) {
  const actor = requireUuid('actorId', actorId);
  const data = await loadDeclarationOfConformity(client, { packagingId, version });
  if (!data) throw new DocumentValidationError('No declaration of conformity recorded for this packaging and version.', { code: 'DOCUMENT_NOT_FOUND' });
  const draft = buildDeclarationOfConformity({ ...data, signatures: [] }, { locale: 'en', generatedAt: '1970-01-01T00:00:00.000Z' });
  if (draft.gaps.length > 0) {
    throw new DocumentValidationError(`The declaration has ${draft.gaps.length} missing item(s) and cannot be signed.`, { code: 'DECLARATION_INCOMPLETE', details: draft.gaps });
  }
  if (data.declaration.manufacturer_confirms_conformity_demonstrated !== true) {
    throw new DocumentValidationError('The manufacturer has not stated that conformity was demonstrated (Article 39(1)); the declaration cannot be signed.', { code: 'DECLARATION_INCOMPLETE' });
  }
  const required = (name, value, max = 300) => {
    const clean = optionalText(name, value, max);
    if (!clean) throw new DocumentValidationError(`${name} is required (Annex VIII signature block).`, { details: [name] });
    return clean;
  };
  if (!['handwritten_on_printout', 'qualified_electronic_signature', 'other_recorded_by_signatory'].includes(signatureMethod)) {
    throw new DocumentValidationError('signatureMethod is invalid.', { details: ['signatureMethod'] });
  }
  const issued = optionalIsoDate('dateOfIssue', dateOfIssue);
  if (!issued) throw new DocumentValidationError('dateOfIssue is required (Annex VIII signature block).', { details: ['dateOfIssue'] });
  const inserted = await client.query(
    `INSERT INTO eu_declaration_signatures (tenant_id, id, declaration_id, signed_on_behalf_of, place_of_issue, date_of_issue,
       signatory_name, signatory_function, signature_method, signature_reference, content_sha256, recorded_by)
     VALUES (openppwr_current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, content_sha256`,
    [data.declaration.id, required('signedOnBehalfOf', signedOnBehalfOf), required('placeOfIssue', placeOfIssue), issued,
      required('signatoryName', signatoryName), required('signatoryFunction', signatoryFunction), signatureMethod,
      optionalText('signatureReference', signatureReference, 500), declarationContentDigest(data.declaration), actor]);
  return inserted.rows[0];
}

export async function generateDeclarationOfConformity(client, { packagingId, version = null, locale = 'en', generatedAt = new Date().toISOString(), signedUntil = null } = {}) {
  resolveDocumentLocale(locale);
  const data = await loadDeclarationOfConformity(client, { packagingId, version, signedUntil });
  if (!data) throw new DocumentValidationError('No declaration of conformity recorded for this packaging.', { code: 'DOCUMENT_NOT_FOUND' });
  return buildDeclarationOfConformity(data, { locale, generatedAt });
}
