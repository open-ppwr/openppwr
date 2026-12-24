// SPDX-License-Identifier: Apache-2.0
//
// The `/v2` descriptors of the economic operator routes written by hand in `app.mjs`: the operators, their roles and mandates, the
// single point of contact and the micro-enterprise statements. The shapes come from `operator-service.mjs` (`operatorDto`,
// `mandateDto`) and `substance-service.mjs` (`contactPointDto`); the statements are a register and describe themselves.

import { OPERATOR_ROLES } from './operator-service.mjs';
import { microEnterpriseStatements } from './producer-facts-service.mjs';
import { DAY, TEXT_ID, TIMESTAMP, UUID, array, closed, enumOf, nullable, registerRouteDescriptor, text } from './v2-shapes.mjs';

const ROLE = enumOf(OPERATOR_ROLES);
const COUNTRY = text(2, { minLength: 2 });

const MANDATE = closed({
  id: UUID, representedOperatorId: UUID, representedOperatorName: TEXT_ID, representativeOperatorId: UUID, representativeOperatorName: TEXT_ID,
  scope: text(2000, { minLength: 1 }), writtenMandateReference: text(500, { minLength: 1 }), excludesReservedTasks: { type: ['boolean', 'null'] },
  validFrom: DAY, validTo: nullable(DAY), createdAt: TIMESTAMP,
});

const OPERATOR = closed({
  id: UUID, legalName: text(300, { minLength: 1 }), registeredTradeName: text(300, { nullable: true }), trademark: text(300, { nullable: true }),
  address: nullable(closed({ line: text(300, { nullable: true }), postalCode: text(32, { nullable: true }), city: text(120, { nullable: true }), countryCode: nullable(COUNTRY) })),
  contactEmail: text(320, { nullable: true }), websiteUrl: text(2048, { nullable: true }),
  producerRegistry: nullable(closed({ number: text(128, { minLength: 1 }), country: nullable(COUNTRY) })),
  externalIdentifier: text(128, { nullable: true }), supplierId: nullable(TEXT_ID),
  roles: array(ROLE), mandates: array(MANDATE), createdAt: TIMESTAMP,
});

const MANDATE_REQUEST = {
  representedOperatorId: UUID, scope: text(2000, { minLength: 1 }), writtenMandateReference: text(500, { minLength: 1 }),
  validFrom: DAY, validTo: nullable(DAY), excludesReservedTasks: { type: ['boolean', 'null'] },
};

const CONTACT_POINT = closed({ id: UUID, operatorId: UUID, singlePointOfContact: { type: 'boolean' }, recordedBy: UUID, createdAt: TIMESTAMP });
const OPERATOR_PARAM = { id: 'uuid' };

export const OPERATOR_DESCRIPTORS = Object.freeze({
  'GET /v2/economic-operators': {
    summary: 'List the economic operators with their roles and mandates, optionally those holding one role',
    permission: 'read',
    request: { query: { properties: { role: ROLE } } },
    paged: { item: OPERATOR }, response: { status: 200 },
  },
  'POST /v2/economic-operators': {
    summary: 'Record an economic operator; a postal address is whole or absent',
    permission: 'packaging:write',
    request: {
      body: closed({
        legalName: text(300, { minLength: 1 }), registeredTradeName: text(300, { nullable: true }), trademark: text(300, { nullable: true }),
        address: nullable(closed({ line: text(300, { nullable: true }), postalCode: text(32, { nullable: true }), city: text(120, { nullable: true }), countryCode: nullable(COUNTRY) }, { optional: ['line', 'postalCode', 'city', 'countryCode'] })),
        contactEmail: text(320, { nullable: true }), websiteUrl: text(2048, { nullable: true }), producerRegistryNumber: text(128, { nullable: true }),
        producerRegistryCountry: nullable(COUNTRY), externalIdentifier: text(128, { nullable: true }), supplierId: text(256, { nullable: true }),
      }, { optional: ['registeredTradeName', 'trademark', 'address', 'contactEmail', 'websiteUrl', 'producerRegistryNumber', 'producerRegistryCountry', 'externalIdentifier', 'supplierId'] }),
    },
    response: { status: 201, schema: OPERATOR }, errors: [400, 401, 404, 413, 429],
  },
  'POST /v2/economic-operators/:id/roles': {
    summary: 'Give an operator a role; an authorised representative is given its written mandate in the same request',
    permission: 'packaging:write', paramFormats: OPERATOR_PARAM,
    request: { body: closed({ role: ROLE, mandate: nullable(closed(MANDATE_REQUEST, { optional: ['validTo', 'excludesReservedTasks'] })) }, { optional: ['mandate'] }) },
    response: { status: 201, schema: OPERATOR }, errors: [400, 401, 404, 409, 413, 429],
  },
  'POST /v2/economic-operators/:id/mandates': {
    summary: 'Record a further mandate of an authorised representative, who may act for several manufacturers',
    permission: 'packaging:write', paramFormats: OPERATOR_PARAM,
    request: { body: closed(MANDATE_REQUEST, { optional: ['validTo', 'excludesReservedTasks'] }) },
    response: { status: 201, schema: OPERATOR }, errors: [400, 401, 404, 413, 429],
  },
  'GET /v2/economic-operators/:id/contact-point': {
    summary: 'Read the statement that the operator has a single point of contact, with the history behind it; current is null when nothing was stated',
    permission: 'read', paramFormats: OPERATOR_PARAM,
    response: { status: 200, schema: closed({ operatorId: UUID, current: nullable(CONTACT_POINT), history: array(CONTACT_POINT) }) }, errors: [400, 401, 404, 429],
  },
  'POST /v2/economic-operators/:id/contact-point': {
    summary: 'Record whether the operator\'s postal address is its single point of contact; needs a complete address to state true',
    permission: 'packaging:write', paramFormats: OPERATOR_PARAM,
    request: { body: closed({ singlePointOfContact: { type: 'boolean' } }) },
    response: { status: 201, schema: CONTACT_POINT }, errors: [400, 401, 404, 413, 429],
  },
  'GET /v2/economic-operators/:id/micro-enterprise-statements': {
    ...registerRouteDescriptor(microEnterpriseStatements, { kind: 'list', permission: 'read', subject: 'economic operator', name: 'micro-enterprise-statements' }),
    paramFormats: OPERATOR_PARAM,
  },
  'POST /v2/economic-operators/:id/micro-enterprise-statements': {
    ...registerRouteDescriptor(microEnterpriseStatements, { kind: 'record', permission: 'gap:manage', subject: 'economic operator', name: 'micro-enterprise-statements' }),
    paramFormats: OPERATOR_PARAM,
  },
});
