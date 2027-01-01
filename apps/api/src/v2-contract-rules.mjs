// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the rule routes `POST /v1/rule-packages` and `GET /v1/rules`. The rule shape is the one of the rule package
// formats of `packages/rule-packages` (`rule-package-1` and `rule-package-2`); `listRules` returns the stored rule, so the schema holds
// the keys of both formats (a format 1 rule has `packagingTypes`, a format 2 rule `packagingLevels` and `reusable`). The input
// conditions of the structural scope of format 2 are stored beside the authored keys and are read back as conditions.

import {
  PACKAGING_LEVELS, RULE_LIFECYCLE_STATUSES, SUBJECT_KINDS, SUPPORTED_CONDITION_OPERATORS, SUPPORTED_RULE_OPERATORS, SUPPORTED_RULE_PACKAGE_SCHEMA_VERSIONS,
} from '../../../packages/rule-packages/src/index.mjs';
import { recordDescriptor } from './v2-contract-s4b-kit.mjs';
import { DAY, TIMESTAMP, array, closed, enumOf, nullable, text } from './v2-shapes.mjs';

const IDENTIFIER = { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9_.-]+$' };
const LITERAL = { anyOf: [{ type: 'string', maxLength: 1000 }, { type: 'boolean' }, { type: 'number' }] };
const CHECK_VALUE = { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 1000 }, { type: 'boolean' }, { type: 'number' }, { type: 'array', items: { anyOf: [{ type: 'string', maxLength: 1000 }, { type: 'number' }, { type: 'boolean' }] }, maxItems: 1000 }] };

const CHECK = closed({ id: text(128, { minLength: 1 }), input: text(256, { minLength: 1 }), operator: enumOf(SUPPORTED_RULE_OPERATORS), value: CHECK_VALUE, explanationKey: text(256, { minLength: 1 }) }, { optional: ['value'] });
const CONDITION = closed({ id: text(128, { minLength: 1 }), input: text(256, { minLength: 1 }), operator: enumOf(SUPPORTED_CONDITION_OPERATORS), value: LITERAL });
const APPLICABILITY = closed({
  countries: array(text(8, { minLength: 1 })), packagingTypes: array(text(64, { minLength: 1 })), packagingLevels: array(enumOf(PACKAGING_LEVELS)),
  reusable: { type: 'boolean' }, inputConditions: array(CONDITION),
}, { optional: ['countries', 'packagingTypes', 'packagingLevels', 'reusable', 'inputConditions'] });
const LEGAL_BASIS = closed({ act: text(512, { minLength: 1 }), article: text(256, { minLength: 1 }), paragraph: text(256), url: text(2000) }, { optional: ['paragraph', 'url'] });

// The document a client submits. The rule keys are the ones `validateRule` reads; a key it does not know is ignored by /v1, and the
// schema does not list it.
const SUBMITTED_RULE = closed({
  ruleId: IDENTIFIER, version: IDENTIFIER, subjectKind: enumOf(SUBJECT_KINDS), sourceReference: text(1000, { minLength: 1 }), legalBasis: LEGAL_BASIS,
  publicationDate: DAY, effectiveFrom: DAY, effectiveTo: nullable(DAY), lifecycleStatus: enumOf(RULE_LIFECYCLE_STATUSES), reviewerStatus: text(128, { minLength: 1 }),
  precedence: { type: 'number' }, requiredInputs: array(text(256, { minLength: 1 })), requiredEvidence: array(text(256, { minLength: 1 })), applicability: APPLICABILITY,
  checks: array(CHECK), explanationKeys: array(text(256, { minLength: 1 })),
}, { optional: ['subjectKind', 'effectiveTo', 'precedence', 'explanationKeys'] });
const SUBMITTED_PACKAGE = closed({
  schemaVersion: enumOf(SUPPORTED_RULE_PACKAGE_SCHEMA_VERSIONS), packageId: IDENTIFIER, packageVersion: IDENTIFIER, issuer: text(256, { minLength: 1 }), issuedAt: TIMESTAMP,
  jurisdiction: text(64, { minLength: 1 }), supportedUntil: nullable(TIMESTAMP), rules: array(SUBMITTED_RULE),
  signature: closed({ algorithm: enumOf(['ed25519', 'ecdsa-p384', 'ecdsa-p521', 'ml-dsa-65', 'ml-dsa-87']), value: text(8192, { minLength: 1 }), publicKeySha256: text(128) }, { optional: ['publicKeySha256'] }),
}, { optional: ['supportedUntil', 'signature'] });

const STORED_RULE = closed({
  ruleId: text(128, { minLength: 1 }), version: text(128, { minLength: 1 }), sourceReference: text(1000, { minLength: 1 }), legalBasis: nullable(LEGAL_BASIS),
  publicationDate: DAY, effectiveFrom: DAY, effectiveTo: nullable(DAY), lifecycleStatus: enumOf(RULE_LIFECYCLE_STATUSES), reviewerStatus: text(128, { minLength: 1 }),
  precedence: { type: 'number' }, subjectKind: enumOf(SUBJECT_KINDS), packageId: nullable(text(128, { minLength: 1 })), packageVersion: nullable(text(128, { minLength: 1 })),
  requiredInputs: array(text(256, { minLength: 1 })), requiredEvidence: array(text(256, { minLength: 1 })), applicability: APPLICABILITY, checks: array(CHECK),
  inForce: { type: 'boolean' },
});

const IMPORT_RESULT = closed({
  packageId: text(128, { minLength: 1 }), packageVersion: text(128, { minLength: 1 }), digest: text(128, { minLength: 1 }), imported: { type: 'boolean' },
  rulesAdded: { type: 'integer', minimum: 0 }, rulesUnchanged: { type: 'integer', minimum: 0 }, evidenceRequirementsCreated: { type: 'integer', minimum: 0 },
  signatureState: enumOf(['unsigned', 'verified']), signatureKeySha256: text(128, { nullable: true }),
  // What the loader tells about the package: a format 1 package is read as rules about packaging (RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING) and, where its
  // rules are scoped by a field version 2 data no longer carries, RULE_PACKAGE_FORMAT_1_NEEDS_REMOVED_FIELDS names the rules. Empty for a format 2 package.
  warnings: array(closed({ code: text(64, { minLength: 1 }), message: text(2000, { minLength: 1 }), ruleCount: { type: 'integer', minimum: 0 }, ruleIds: array(text(128, { minLength: 1 })), fields: array(text(64, { minLength: 1 })) }, { optional: ['ruleIds', 'fields'] })),
});

export const RULES_DESCRIPTORS = Object.freeze({
  'POST /v2/rule-packages': {
    summary: 'Load a rule package (rule-package-1 or rule-package-2); 201 for a package that was loaded, 200 for one that was already loaded with the same digest',
    permission: 'rules:manage', bodyLimit: 2 * 1024 * 1024, request: { body: SUBMITTED_PACKAGE },
    response: { status: 201, schema: IMPORT_RESULT }, otherResponses: [{ status: 200, schema: IMPORT_RESULT }],
    errors: [400, 401, 409, 413, 422, 429],
  },
  'GET /v2/rules': recordDescriptor({
    summary: 'List every stored rule version with its legal basis, inputs, applicability and checks, whether it is in force today, and the versions that lost a collision',
    permission: 'read',
    schema: closed({
      items: array(STORED_RULE), evaluatedAt: TIMESTAMP,
      collisions: array(closed({ ruleId: text(128, { minLength: 1 }), selectedVersion: nullable(text(128, { minLength: 1 })), supersededVersions: array(text(128, { minLength: 1 })) })),
    }),
  }),
});
