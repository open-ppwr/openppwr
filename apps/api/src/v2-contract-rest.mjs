// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the remaining hand-written routes: sign-in and sign-out, the rotation of a credential, the single-use
// beverage bottle fact, the EU declaration of conformity with its signature, and the document upload for a packaging. Each shape is
// read from the code that builds the answer (`signIn`, `revokeSession`, `bottleDto`, `buildDeclarationOfConformity`,
// `recordDeclarationSignature`).

const SIGNATURE_METHODS = ['handwritten_on_printout', 'qualified_electronic_signature', 'other_recorded_by_signatory'];
import { UPLOAD_RESULT } from './v2-contract-evidence.mjs';
import { READ_ERRORS, WRITE_ERRORS, boolOrNull, nullableUuid, recordDescriptor, writeDescriptor } from './v2-contract-s4b-kit.mjs';
import { DAY, TEXT_ID, TIMESTAMP, UUID, array, closed, enumOf, integer, nullable, text } from './v2-shapes.mjs';

const ROLE = text(64, { minLength: 1 });
const NULLABLE_DAY = nullable(DAY);
const LANGUAGES = enumOf(['en', 'pl', 'de']);

// ---------------------------------------------------------------------------------------------------
// The EU declaration of conformity (`buildDeclarationOfConformity`)

const DECLARATION_ITEM = closed({
  ref: text(128, { minLength: 1 }), label: text(2000, { minLength: 1 }), status: enumOf(['PROVIDED', 'MISSING']), value: text(100_000, { nullable: true }),
  optional: { type: 'boolean' }, note: text(2000), entries: array(text(2000)), fixedText: { type: 'boolean' },
}, { optional: ['optional', 'note', 'entries', 'fixedText'] });

const PARTY = nullable(closed({ id: UUID, name: text(300, { minLength: 1 }), address: text(1000, { nullable: true }) }));

const SIGNATURE_BLOCK = {
  oneOf: [
    closed({ state: enumOf(['NONE']) }),
    closed({ state: enumOf(['DIGEST_MISMATCH']), recordedDigest: text(64), currentDigest: text(64) }),
    closed({
      state: enumOf(['RECORDED']), signedOnBehalfOf: text(300), placeOfIssue: text(300), dateOfIssue: DAY, signatoryName: text(300), signatoryFunction: text(300),
      method: enumOf(SIGNATURE_METHODS), reference: text(500, { nullable: true }), recordedAt: TIMESTAMP,
    }),
  ],
};

const DECLARATION = closed({
  schema: enumOf(['openppwr.declaration-of-conformity.v1']), kind: enumOf(['eu-declaration-of-conformity']), regulation: text(128), locale: LANGUAGES,
  status: enumOf(['INCOMPLETE', 'COMPLETE_UNSIGNED', 'COMPLETE_SIGNATURE_RECORDED', 'SIGNATURE_DIGEST_MISMATCH']), generatedAt: TIMESTAMP,
  packaging: closed({ id: TEXT_ID, name: text(512, { nullable: true }) }), version: integer(1),
  technicalDocumentation: closed({ id: UUID, version: integer(1, undefined, { nullable: true }), status: enumOf(['COMPLETE', 'INCOMPLETE'], { nullable: true }) }),
  manufacturer: PARTY, authorisedRepresentative: PARTY, conformityStatementByManufacturer: boolOrNull,
  items: array(DECLARATION_ITEM), gaps: array(closed({ ref: text(128, { minLength: 1 }), label: text(2000, { minLength: 1 }) })), warnings: array(text(2000)),
  signature: SIGNATURE_BLOCK, contentSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' }, regulatoryReview: text(128, { nullable: true }),
  disclaimer: text(2000), text: text(1_000_000),
});

const LONG = text(20_000, { nullable: true });
const SHORT = text(4000, { nullable: true });
const DECLARATION_REQUEST = closed({
  documentationId: UUID, manufacturerOperatorId: UUID, authorisedRepresentativeOperatorId: nullableUuid,
  fields: closed({
    declarationNumber: SHORT, packagingUniqueIdentification: SHORT, packagingDescription: LONG, otherUnionActsReference: SHORT, notifiedBodyName: SHORT,
    notifiedBodyAddress: SHORT, notifiedBodyNumber: SHORT, notifiedBodyIntervention: SHORT, notifiedBodyCertificateDetails: SHORT, additionalInformation: LONG,
  }, { optional: ['declarationNumber', 'packagingUniqueIdentification', 'packagingDescription', 'otherUnionActsReference', 'notifiedBodyName', 'notifiedBodyAddress', 'notifiedBodyNumber', 'notifiedBodyIntervention', 'notifiedBodyCertificateDetails', 'additionalInformation'] }),
  otherUnionActsNoneApplicable: boolOrNull, notifiedBodyApplicable: boolOrNull, manufacturerConfirmsConformityDemonstrated: boolOrNull,
}, { optional: ['authorisedRepresentativeOperatorId', 'fields', 'otherUnionActsNoneApplicable', 'notifiedBodyApplicable', 'manufacturerConfirmsConformityDemonstrated'] });

const SIGNATURE_REQUEST = closed({
  version: integer(1, 999_999_999), signedOnBehalfOf: text(300, { minLength: 1 }), placeOfIssue: text(300, { minLength: 1 }), dateOfIssue: DAY,
  signatoryName: text(300, { minLength: 1 }), signatoryFunction: text(300, { minLength: 1 }), signatureMethod: enumOf(SIGNATURE_METHODS), signatureReference: text(500, { nullable: true }),
}, { optional: ['signatureReference'] });

const ANNEX_QUERY = Object.freeze({
  version: { type: 'string', pattern: '^[1-9][0-9]{0,8}$', description: 'The version of the document; the latest when left out.' },
  locale: enumOf(['en', 'pl', 'de']),
});

const BOTTLE = closed({ packagingId: TEXT_ID, singleUseBeverageBottle: boolOrNull, updatedAt: TIMESTAMP });

export const REST_DESCRIPTORS = Object.freeze({
  'POST /v2/login': {
    summary: 'Sign in with a demonstration account and receive a bearer session token; no cookie is set, and the route is absent unless demonstration sign-in is on',
    access: 'public',
    request: { body: closed({ email: text(320, { minLength: 1 }), password: text(256, { minLength: 1 }) }) },
    response: { status: 200, schema: closed({ token: text(512, { minLength: 1 }), expiresAt: TIMESTAMP, role: ROLE, tenantId: UUID }) },
    errors: [400, 401, 404, 413, 429],
  },
  'POST /v2/logout': {
    summary: 'End the session that made the request; a static credential cannot be revoked and the answer says so with 200 instead of 204',
    access: 'identity',
    response: { status: 204 },
    otherResponses: [{ status: 200, schema: closed({ revoked: { type: 'boolean' }, reason: enumOf(['SESSION_ALREADY_ENDED', 'STATIC_CREDENTIAL_NOT_REVOCABLE']) }) }],
    errors: [401, 429],
  },
  'POST /v2/identities/:id/rotate-credential': {
    summary: 'Replace the bearer credential of one identity, your own always and another with credential:rotate; the new credential is shown once',
    access: 'identity', paramFormats: { id: 'uuid' },
    response: { status: 200, schema: closed({ identityId: UUID, credential: text(512, { minLength: 1 }), expiresAt: TIMESTAMP, revokedSessions: integer(0) }) },
    errors: [400, 401, 404, 429],
  },
  'GET /v2/packaging/:id/beverage-bottle-fact': recordDescriptor({
    summary: 'Read whether the packaging is a single-use beverage bottle; null means not stated', permission: 'read', schema: BOTTLE, errors: READ_ERRORS,
  }),
  'PATCH /v2/packaging/:id/beverage-bottle-fact': recordDescriptor({
    summary: 'State whether the packaging is a single-use beverage bottle; null returns the fact to not stated',
    permission: 'packaging:write', body: closed({ singleUseBeverageBottle: boolOrNull }), schema: BOTTLE, errors: WRITE_ERRORS,
  }),
  'GET /v2/packaging/:id/declaration-of-conformity': recordDescriptor({
    summary: 'Read the EU declaration of conformity as a JSON document, the latest version or the one named; text and PDF are the .txt and .pdf routes',
    permission: 'read', query: ANNEX_QUERY, schema: DECLARATION, errors: [400, 401, 404, 409, 422, 429],
  }),
  'POST /v2/packaging/:id/declaration-of-conformity': writeDescriptor({
    summary: 'Record a new version of the EU declaration of conformity for a recorded technical documentation; a change is a new version',
    permission: 'gap:manage', body: DECLARATION_REQUEST, schema: closed({ id: UUID, version: integer(1), packagingId: TEXT_ID }), errors: WRITE_ERRORS,
  }),
  'POST /v2/packaging/:id/declaration-of-conformity/signatures': writeDescriptor({
    summary: 'Record that a version of the declaration was signed; it binds the content digest and needs a complete declaration with the manufacturer statement',
    permission: 'gap:manage', body: SIGNATURE_REQUEST,
    schema: closed({ id: UUID, version: integer(1), packagingId: TEXT_ID, contentSha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } }), errors: WRITE_ERRORS,
  }),
  'POST /v2/packaging/:id/documents': {
    summary: 'Upload a document for one packaging (multipart/form-data, one file part; fields documentKind, description, expiresAt); it is scanned before download',
    permission: 'evidence:upload', requestContentTypes: ['multipart/form-data'],
    response: { status: 202, schema: UPLOAD_RESULT }, errors: [400, 401, 404, 413, 415, 429],
  },
});
