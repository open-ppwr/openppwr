// SPDX-License-Identifier: Apache-2.0
//
// A document delivered straight to a packaging or to an economic operator.
//
// Evidence normally answers a requirement of a supplier. Some documents have no requirement behind them: the signed EU declaration
// of an importer, an authorisation letter, a mandate. The API takes them on `POST /v2/packaging/:id/documents` and
// `POST /v2/economic-operators/:id/documents` (migration 087) as a multipart upload with a document kind and an optional
// description. A register field that names an evidence file offers the result, so the person records the entry and cites the file
// without leaving the register. Nothing here concludes anything about the document; the scan and the review decide what it is worth.

export const DOCUMENT_UPLOAD_ROUTES = Object.freeze(['POST /v2/packaging/:id/documents', 'POST /v2/economic-operators/:id/documents']);
// The API's own limits (`evidence-service.mjs`); it checks again and is the authority.
export const DOCUMENT_KIND_PATTERN = /^[A-Z][A-Z0-9_]{2,63}$/u;
export const DOCUMENT_DESCRIPTION_MAX = 200;
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const DOCUMENT_EXTENSIONS = Object.freeze(['.pdf', '.png', '.jpg', '.jpeg', '.txt', '.csv']);
// Suggestions only; any kind that fits the pattern is accepted.
export const DOCUMENT_KIND_SUGGESTIONS = Object.freeze([
  'EU_DECLARATION_OF_CONFORMITY', 'TECHNICAL_DOCUMENTATION', 'AUTHORISED_REPRESENTATIVE_MANDATE', 'TEST_REPORT', 'EPR_AUTHORISATION', 'IMPORTER_RETENTION_RECORD', 'OTHER_DOCUMENT',
]);

// "eu declaration" -> EU_DECLARATION: what a person types is brought to the form the API accepts, instead of being refused for a space.
export function normaliseKind(text) {
  return String(text ?? '').trim().toUpperCase().replace(/[\s-]+/gu, '_').replace(/[^A-Z0-9_]/gu, '').slice(0, 64);
}

// The subject a register's rows belong to, from the target the person selected: a packaging for packaging and child registers, an
// operator for operator registers; none for a register with neither (the sets of a re-use system).
export function uploadSubject(register, { packagingId = '', operatorId = '' } = {}) {
  if (!register) return null;
  if (register.scope === 'packaging' || register.scope === 'child') return { kind: 'packaging', id: packagingId || '' };
  if (register.scope === 'operator') return { kind: 'operator', id: operatorId || '' };
  return null;
}

export function uploadPath(subject) {
  return subject.kind === 'packaging' ? `/v2/packaging/${encodeURIComponent(subject.id)}/documents` : `/v2/economic-operators/${encodeURIComponent(subject.id)}/documents`;
}

const extensionOf = (name) => { const match = /\.[A-Za-z0-9]+$/u.exec(String(name ?? '')); return match ? match[0].toLowerCase() : ''; };

// The key of the problem, or null. Checked before the file leaves the page.
export function documentProblem({ file, kind, description }) {
  if (!file) return 'docProblemNoFile';
  if (file.size === 0) return 'docProblemEmpty';
  if (file.size > DOCUMENT_MAX_BYTES) return 'docProblemTooLarge';
  if (!DOCUMENT_EXTENSIONS.includes(extensionOf(file.name))) return 'docProblemType';
  if (!DOCUMENT_KIND_PATTERN.test(String(kind ?? ''))) return 'docProblemKind';
  if (String(description ?? '').length > DOCUMENT_DESCRIPTION_MAX) return 'docProblemDescription';
  return null;
}

// The fields come before the file, the way the API reads a multipart body.
export function documentFormFields({ kind, description, expiresAt }) {
  const fields = [['documentKind', kind]];
  if (String(description ?? '').trim() !== '') fields.push(['description', String(description).trim()]);
  if (String(expiresAt ?? '') !== '') fields.push(['expiresAt', expiresAt]);
  return fields;
}

export function buildDocumentForm({ kind, description, expiresAt, file }) {
  const form = new FormData();
  for (const [name, value] of documentFormFields({ kind, description, expiresAt })) form.set(name, value);
  form.set('file', file);
  return form;
}

// The refusals of the upload that have their own sentence; the rest read through `describeRefusal`.
export function uploadRefusalKey(code) {
  switch (String(code || '')) {
    case 'DOCUMENT_KIND_INVALID': return 'docProblemKind';
    case 'DOCUMENT_DESCRIPTION_INVALID': return 'docProblemDescription';
    case 'EVIDENCE_MIME_MISMATCH': return 'docProblemMime';
    case 'EVIDENCE_MULTIPART_REQUIRED': return 'docProblemMultipart';
    default: return null;
  }
}
