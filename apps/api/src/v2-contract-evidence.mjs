// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the evidence routes carried over from `/v1`: the requirements, the files, an upload, a review, a download
// and the document upload for an economic operator. The shapes are read from `app.mjs` (the SELECT lists), `evidence-service.mjs`
// (what an upload and a review answer) and `packages/database/migrations/001_phase4_foundation.sql` (the column types).
//
// `size_bytes` is a bigint, which the driver hands over as a string; the schema accepts both forms of a whole number.

import { TEXT_ID, TIMESTAMP, UUID, closed, enumOf, nullable, text, WHOLE_NUMBER } from './v2-shapes.mjs';

const SCAN_STATUS = enumOf(['pending', 'clean', 'infected', 'error', 'timeout']);
const REVIEW_STATUS = enumOf(['pending', 'accepted', 'rejected']);

const REQUIREMENT = closed({
  id: UUID, packaging_id: TEXT_ID, supplier_id: TEXT_ID, evidence_type: TEXT_ID, rule_id: TEXT_ID, rule_version: TEXT_ID, status: TEXT_ID,
});

const FILE = closed({
  id: UUID, requirement_id: nullable(UUID), supplier_id: nullable(TEXT_ID), packaging_id: nullable(TEXT_ID), operator_id: nullable(UUID),
  document_kind: nullable(TEXT_ID), document_description: nullable(text(200)), evidence_type: TEXT_ID, version: { type: 'integer', minimum: 1 },
  normalized_filename: TEXT_ID, size_bytes: WHOLE_NUMBER, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  scan_status: SCAN_STATUS, review_status: REVIEW_STATUS, expires_at: nullable(TIMESTAMP), created_at: TIMESTAMP,
});

// What an upload answers: the requirement upload has no `documentKind` or `version`, the direct document has both.
export const UPLOAD_RESULT = closed({
  id: UUID, scanStatus: SCAN_STATUS, reviewStatus: REVIEW_STATUS, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
  sizeBytes: { type: 'integer', minimum: 1 }, jobId: UUID, documentKind: TEXT_ID, version: { type: 'integer', minimum: 1 },
}, { optional: ['documentKind', 'version'] });

const MULTIPART = 'multipart/form-data, one file part';
const UUID_PARAM = { id: 'uuid' };

export const EVIDENCE_DESCRIPTORS = Object.freeze({
  'GET /v2/evidence-requirements': {
    summary: 'List the evidence the rules require, one entry per packaging record and evidence type; a supplier account sees its own',
    permission: 'read', alternativePermissions: ['read-own'],
    paged: { item: REQUIREMENT }, response: { status: 200 },
  },
  'GET /v2/evidence': {
    summary: 'List the evidence files with their scan and review state; a supplier account sees its own',
    permission: 'read', alternativePermissions: ['read-own'],
    paged: { item: FILE }, response: { status: 200 },
  },
  'POST /v2/evidence': {
    summary: `Upload one file against an evidence requirement (${MULTIPART}; fields requirementId, expiresAt); it is scanned before download`,
    permission: 'evidence:upload', requestContentTypes: ['multipart/form-data'],
    response: { status: 202, schema: UPLOAD_RESULT }, errors: [400, 401, 404, 413, 415, 429],
  },
  'POST /v2/economic-operators/:id/documents': {
    summary: `Upload a document for an economic operator (${MULTIPART}; fields documentKind, description, expiresAt); not for a supplier account`,
    permission: 'evidence:upload', paramFormats: UUID_PARAM, requestContentTypes: ['multipart/form-data'],
    response: { status: 202, schema: UPLOAD_RESULT }, errors: [400, 401, 404, 413, 415, 429],
  },
  'POST /v2/evidence/:id/review': {
    summary: 'Accept or reject an evidence file; only a clean, unexpired file can be accepted',
    permission: 'evidence:review', paramFormats: UUID_PARAM,
    request: { body: closed({ decision: enumOf(['accepted', 'rejected']), rejectionCode: nullable(text(128)) }, { optional: ['rejectionCode'] }) },
    response: { status: 200, schema: closed({ id: UUID, scanStatus: SCAN_STATUS, reviewStatus: enumOf(['accepted', 'rejected']) }) },
    errors: [400, 401, 404, 409, 413, 429],
  },
  'GET /v2/evidence/:id/download': {
    summary: 'Download the stored file in the media type it was detected as; a supplier account reads only its own files',
    permission: 'evidence:download', alternativePermissions: ['evidence:download-own'], paramFormats: UUID_PARAM,
    response: { status: 200, contentType: 'application/octet-stream' }, errors: [400, 401, 404, 429],
  },
});
