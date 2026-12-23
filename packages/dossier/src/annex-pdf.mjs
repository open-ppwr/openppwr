// PDF rendering of the two documents Annexes VII and VIII of Regulation (EU) 2025/40 call for: the technical
// documentation and the EU declaration of conformity.
//
// The PDF is a second rendering of the same document object the JSON and text forms come from. The body is the
// document's own `text`, so the three forms cannot disagree about what the document says; this module adds only
// what a reader of a printed page needs and a text file does not show: a banner that states, before anything
// else, that the document is a draft, unsigned or inconsistent. A document with gaps or without a signature must
// say so on the page that is handed to somebody else.
//
// Same font and PDF settings as `renderDossierPdf` (embedded DejaVu Sans, uncompressed, fixed timestamps), so the
// output is reproducible byte for byte and Polish and German characters have outlines.
import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { DE_REGULATORY_REVIEW_MARKER } from './technical-documentation.mjs';

const require = createRequire(import.meta.url);
const regularFont = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const boldFont = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');

export const ANNEX_PDF_KINDS = Object.freeze(['technical-documentation', 'eu-declaration-of-conformity']);

// What the banner says, per locale. `gaps` takes the number of required items still missing.
const BANNER = {
  en: {
    gaps: (n) => `INCOMPLETE DRAFT - ${n} required item(s) missing. Not for submission.`,
    unsigned: 'NOT SIGNED - no signature is recorded for this declaration.',
    mismatch: 'SIGNATURE DOES NOT MATCH - the content changed after it was signed.',
    complete: 'Complete. Signature recorded.',
    completeUnsignedDoc: 'All required items are provided.',
  },
  pl: {
    gaps: (n) => `NIEKOMPLETNY PROJEKT - brakuje wymaganych pozycji: ${n}. Nie do przekazania.`,
    unsigned: 'BEZ PODPISU - dla tej deklaracji nie zapisano podpisu.',
    mismatch: 'PODPIS NIE ZGADZA SIĘ Z TREŚCIĄ - treść zmieniono po podpisaniu.',
    complete: 'Kompletna. Podpis zapisany.',
    completeUnsignedDoc: 'Wszystkie wymagane pozycje są uzupełnione.',
  },
  de: {
    gaps: (n) => `UNVOLLSTÄNDIGER ENTWURF - ${n} erforderliche Angabe(n) fehlen. Nicht zur Vorlage.`,
    unsigned: 'NICHT UNTERSCHRIEBEN - für diese Erklärung ist keine Unterschrift erfasst.',
    mismatch: 'UNTERSCHRIFT PASST NICHT - der Inhalt wurde nach der Unterschrift geändert.',
    complete: 'Vollständig. Unterschrift erfasst.',
    completeUnsignedDoc: 'Alle erforderlichen Angaben sind vorhanden.',
  },
};

// Pure function so the tests and the interface can read the same verdict the page shows.
// level: 'blocking' (red), 'ok' (neutral).
export function annexDocumentBanner(document) {
  const text = BANNER[document?.locale] ?? BANNER.en;
  const gapCount = Array.isArray(document?.gaps) ? document.gaps.length : 0;
  if (document?.kind === 'eu-declaration-of-conformity') {
    if (document.status === 'SIGNATURE_DIGEST_MISMATCH') return { level: 'blocking', code: 'SIGNATURE_DIGEST_MISMATCH', text: text.mismatch };
    if (document.status === 'INCOMPLETE' || gapCount > 0) return { level: 'blocking', code: 'INCOMPLETE', text: text.gaps(gapCount) };
    if (document.status === 'COMPLETE_UNSIGNED') return { level: 'blocking', code: 'UNSIGNED', text: text.unsigned };
    return { level: 'ok', code: 'COMPLETE_SIGNED', text: text.complete };
  }
  if (document?.status === 'INCOMPLETE' || gapCount > 0) return { level: 'blocking', code: 'INCOMPLETE', text: text.gaps(gapCount) };
  return { level: 'ok', code: 'COMPLETE', text: text.completeUnsignedDoc };
}

export async function renderAnnexDocumentPdf(document) {
  if (!document || !ANNEX_PDF_KINDS.includes(document.kind) || typeof document.text !== 'string') {
    throw new TypeError('renderAnnexDocumentPdf needs a generated technical documentation or declaration of conformity.');
  }
  const banner = annexDocumentBanner(document);
  const lines = document.text.split('\n');
  const title = lines[0];
  const timestamp = new Date(document.generatedAt);
  const pdf = new PDFDocument({
    size: 'A4', margin: 56, pdfVersion: '1.4', compress: false,
    info: { Title: title, Author: 'OpenPPWR Community', Creator: 'OpenPPWR', Producer: 'OpenPPWR', Subject: document.regulation, CreationDate: timestamp, ModDate: timestamp },
  });
  const chunks = [];
  pdf.on('data', (chunk) => chunks.push(chunk));
  const finished = new Promise((resolvePdf, rejectPdf) => { pdf.on('end', () => resolvePdf(Buffer.concat(chunks))); pdf.on('error', rejectPdf); });

  const width = pdf.page.width - 112;
  pdf.font(boldFont).fontSize(16).fillColor('#000000').text(title, { width });
  pdf.moveDown(0.4);
  // The banner: dark red on white text for a blocking state (contrast 9.4:1), dark green for a clean one (7.1:1).
  pdf.font(boldFont).fontSize(10);
  const fill = banner.level === 'blocking' ? '#8B0000' : '#1B5E20';
  const boxHeight = pdf.heightOfString(banner.text, { width: width - 16 }) + 12;
  const top = pdf.y;
  pdf.rect(56, top, width, boxHeight).fill(fill);
  pdf.fillColor('#FFFFFF').text(banner.text, 64, top + 6, { width: width - 16 });
  pdf.fillColor('#000000');
  pdf.x = 56; pdf.y = top + boxHeight + 10;

  // The German marker is part of the document text (second line) and is also shown in bold so it cannot be missed.
  for (const line of lines.slice(1)) {
    if (line === '') { pdf.moveDown(0.5); continue; }
    const indent = Math.floor((line.length - line.trimStart().length) / 2) * 6;
    const body = line.trimStart();
    const heading = /^\[/u.test(body) || body === DE_REGULATORY_REVIEW_MARKER;
    pdf.font(heading ? boldFont : regularFont).fontSize(10).text(body, 56 + Math.min(indent, 60), undefined, { width: width - Math.min(indent, 60), lineGap: 2 });
  }
  pdf.end();
  return finished;
}
