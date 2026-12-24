// Inputs of the EPR (Articles 44, 45, 55), re-use system (Articles 26, 27) and minimisation (Article 10) rules, read for a whole
// assessment run at once.
//
// The per-packaging readers (`loadRuleInputs` in `epr-service.mjs`, `loadReuseSystemResult` in `reuse-systems-service.mjs`,
// `loadMinimisationResult` in `minimisation-service.mjs`) issue several statements for every packaging. A run over a catalogue
// of a few thousand records already carries the extended deadline class for the statements it makes per packaging, so these
// readers fetch each table once for the run (optionally restricted to the packaging in scope) and hand the rows to the SAME pure
// calculations. The equivalence with the per-packaging readers is a test (`assessment-bulk-inputs.integration.test.mjs`): a result
// that differed between the route and the assessment would show one number to a person and decide another.
//
// Everything is read through the `*_current` views by `standingRows`, so a corrected row and its correction are never both seen.

import { RECORDED_MARKETS_CURRENT } from './market-origin.mjs';
import { loadCitableEvidence, MINIMISATION_EVIDENCE_TYPE } from './evidence-scope.mjs';
import { newestPerIdentity, standingRows } from './reuse-route-kit.mjs';
import { computeCompostable } from '../../../packages/packaging-master/src/derogations.mjs';
import { computeEprRuleInputs } from '../../../packages/packaging-master/src/epr.mjs';
import {
  computeEprAuthorisationChanges, computeImporterRetention, computeRecipientCompleteness, computeSupplierDeemedManufacturer,
} from '../../../packages/packaging-master/src/obligation-records.mjs';
import { computeEprRegistrationChanges } from '../../../packages/packaging-master/src/statements.mjs';
import { computeReuseSystemObligations, reuseSystemInputs } from '../../../packages/packaging-master/src/reuse-systems.mjs';
import { computeClaimsDocumentation, computeMinimisationDocumentation, computeReuseConditionsDocumentation, computeReuseSystemDescription, documentationInputs } from '../../../packages/packaging-master/src/documentation-sections.mjs';
import { reuseTargetRuleInputs } from '../../../packages/packaging-master/src/reuse-targets.mjs';
import { computeMinimisation, minimisationInputs } from '../../../packages/packaging-master/src/minimisation.mjs';

function groupBy(rows, key) {
  const grouped = new Map();
  for (const row of rows) {
    const id = row[key];
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(row);
  }
  return grouped;
}

const scopeOf = (packagingIds, column = 'packaging_id') => (Array.isArray(packagingIds) && packagingIds.length
  ? { where: `${column} = ANY($2::text[])`, parameters: [packagingIds] }
  : { where: 'TRUE', parameters: [] });

// ---------------------------------------------------------------------------------------------------
// EPR: Articles 44, 45(3) and 55 (rules PPWR-EPR-*)

// Map packaging id -> `{ 'derived.epr...': value }`. A packaging with no market gets the inputs of an empty record.
// Article 44(12): one read of the changes people stated (epr_registration_change_notifications: the day of the change and, once made,
// the day the authority was notified) for every producer the packagings of the run refer to.
async function loadEprChangeInputs(client, tenantId, producerIds) {
  if (producerIds.length === 0) return [];
  return (await client.query(
    `SELECT id, supersedes_id, operator_id, country_code, changed_on::text AS changed_on, notified_on::text AS notified_on
         FROM epr_registration_change_notifications_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
    [tenantId, producerIds],
  )).rows.map((row) => ({ id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, countryCode: row.country_code, changedOn: row.changed_on, notifiedOn: row.notified_on }));
}

export async function loadEprInputsForRun(client, tenantId, packagingIds, { at = new Date() } = {}) {
  const scope = scopeOf(packagingIds);
  const markets = groupBy((await client.query(
    `SELECT packaging_id, country_code, market_role, withdrawn_on::text AS withdrawn_on FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets
      WHERE tenant_id = $1 AND ${scope.where} ORDER BY packaging_id, country_code`,
    [tenantId, ...scope.parameters],
  )).rows.map((row) => ({ packagingId: row.packaging_id, countryCode: row.country_code, marketRole: row.market_role, withdrawnOn: row.withdrawn_on })), 'packagingId');
  const references = groupBy((await client.query(
    `SELECT packaging_id, country_code, producer_operator_id, registration_reference FROM packaging_epr_references_current
      WHERE tenant_id = $1 AND ${scope.where} ORDER BY packaging_id, country_code, seq`,
    [tenantId, ...scope.parameters],
  )).rows.map((row) => ({ packagingId: row.packaging_id, countryCode: row.country_code, producerOperatorId: row.producer_operator_id, registrationReference: row.registration_reference })), 'packagingId');
  const producerIds = [...new Set([...references.values()].flat().map((row) => row.producerOperatorId).filter((id) => id !== null))];
  let statuses = []; let mandates = []; let endUserInfo = []; let authorisations = [];
  if (producerIds.length > 0) {
    statuses = (await client.query(
      `SELECT operator_id, country_code, basis, registration_number, fulfilment_mode, pro_agreement_valid_from::text AS pro_from, pro_agreement_valid_to::text AS pro_to
         FROM producer_epr_status_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
      [tenantId, producerIds],
    )).rows.map((row) => ({
      operatorId: row.operator_id, countryCode: row.country_code, basis: row.basis, registrationNumber: row.registration_number,
      fulfilmentMode: row.fulfilment_mode, proAgreementValidFrom: row.pro_from, proAgreementValidTo: row.pro_to,
    }));
    mandates = (await client.query(
      `SELECT operator_id, representative_operator_id, country_code, valid_from::text AS valid_from, valid_to::text AS valid_to
         FROM epr_representative_mandates_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
      [tenantId, producerIds],
    )).rows.map((row) => ({
      representedOperatorId: row.operator_id, representativeOperatorId: row.representative_operator_id, countryCode: row.country_code,
      validFrom: row.valid_from, validTo: row.valid_to,
    }));
    authorisations = (await client.query(
      'SELECT id, supersedes_id, operator_id, country_code, authorisation_status FROM epr_authorisations_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
      [tenantId, producerIds],
    )).rows.map((row) => ({ id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, countryCode: row.country_code, authorisationStatus: row.authorisation_status }));
    endUserInfo = (await client.query(
      'SELECT operator_id, country_code, item, state FROM epr_end_user_information_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])',
      [tenantId, producerIds],
    )).rows.map((row) => ({ operatorId: row.operator_id, countryCode: row.country_code, item: row.item, state: row.state }));
  }
  // Every packaging that has a market or a reference; the others answer as an empty record, which `computeEprRuleInputs` defines.
  const compostableRows = (await client.query(
    "SELECT packaging_id, id, supersedes_id, ground_kind, applies, stated_on::text AS stated_on FROM exemption_facts_current WHERE tenant_id = $1 AND ground_kind = 'art_7_4_e_compostable_plastic' AND ($2::text[] IS NULL OR packaging_id = ANY($2::text[]))",
    [tenantId, Array.isArray(packagingIds) ? packagingIds : null],
  )).rows;
  const compostableOf = (id) => computeCompostable({ facts: compostableRows.filter((row) => row.packaging_id === id).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, groundKind: row.ground_kind, applies: row.applies, statedOn: row.stated_on })), at });
  const ids = new Set([...markets.keys(), ...references.keys(), ...(Array.isArray(packagingIds) ? packagingIds : [])]);
  const result = new Map();
  const history = await loadEprChangeInputs(client, tenantId, producerIds);
  const authorisationHistory = producerIds.length === 0 ? [] : (await client.query(
    `SELECT id, supersedes_id, operator_id, country_code, changed_on::text AS changed_on, notification_state, notified_on::text AS notified_on
       FROM epr_authorisation_change_notifications_current WHERE tenant_id = $1 AND operator_id = ANY($2::uuid[])`,
    [tenantId, producerIds],
  )).rows.map((row) => ({ id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, countryCode: row.country_code, changedOn: row.changed_on, notificationState: row.notification_state, notifiedOn: row.notified_on }));
  for (const id of ids) {
    const own = references.get(id) || [];
    const producers = new Set(own.map((row) => row.producerOperatorId).filter((item) => item !== null));
    const marketCountries = (markets.get(id) || []).map((row) => row.countryCode);
    const changes = computeEprRegistrationChanges({
      changes: history.filter((row) => producers.has(row.operatorId)),
      marketCountries: marketCountries.length ? marketCountries : null,
      at,
    });
    const authorisationChanges = computeEprAuthorisationChanges({
      changes: authorisationHistory.filter((row) => producers.has(row.operatorId)),
      marketCountries: marketCountries.length ? marketCountries : null,
      at,
    });
    result.set(id, {
      'derived.eprAuthorisationChangeCount': authorisationChanges.count,
      'derived.eprAuthorisationChangesNotified': authorisationChanges.notified,
      'derived.eprRegistrationChangeCount': changes.count,
      'derived.eprRegistrationChangesNotified': changes.notified,
      ...computeEprRuleInputs({
      markets: markets.get(id) || [], references: own,
      statuses: statuses.filter((row) => producers.has(row.operatorId)),
      mandates: mandates.filter((row) => producers.has(row.representedOperatorId)),
      endUserInfo: endUserInfo.filter((row) => producers.has(row.operatorId)),
      authorisations: authorisations.filter((row) => producers.has(row.operatorId)),
      compostable: compostableOf(id),
      at,
      }).inputs,
    });
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------
// Re-use systems: Articles 26 and 27 (rules PPWR-ART26-*, PPWR-ART27-*)

// Connected components of the correction graph of `reuse_systems` (a correction is a new row naming the one it replaces); the
// per-packaging reader walks the same graph in both directions with a recursive query.
function systemComponents(rows) {
  const parent = new Map();
  const find = (id) => { let root = id; while (parent.get(root) !== root) root = parent.get(root); parent.set(id, root); return root; };
  for (const row of rows) if (!parent.has(row.id)) parent.set(row.id, row.id);
  for (const row of rows) {
    if (row.supersedes_id && parent.has(row.supersedes_id)) parent.set(find(row.id), find(row.supersedes_id));
  }
  const members = new Map();
  for (const row of rows) {
    const root = find(row.id);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(row.id);
  }
  const componentOf = new Map();
  for (const [root, ids] of members) for (const id of ids) componentOf.set(id, { root, ids });
  return componentOf;
}

// Map packaging id -> `{ 'derived.reuseSystem...': value }`, for the rows of `packages` ({ id, reusable }).
// What the registers hold about the reuse system of each packaging: the system chain with its rows, and the Member States where the packaging is
// made available on the day. Read once, for the two readers below (the obligations of Articles 26 and 27, and the description of Article 26(2)).
export async function loadReuseSystemRowsForRun(client, tenantId, packages, { at = new Date() } = {}) {
  const packagingIds = packages.map((item) => item.id);
  const scope = scopeOf(packagingIds);
  const day = at.toISOString().slice(0, 10);
  const declarations = new Map((await client.query(
    `SELECT DISTINCT ON (packaging_id) packaging_id, reuse_system_id FROM packaging_reuse_declarations_current
      WHERE tenant_id = $1 AND reuse_system_id IS NOT NULL AND ${scope.where} ORDER BY packaging_id, seq DESC`,
    [tenantId, ...scope.parameters],
  )).rows.map((row) => [row.packaging_id, row.reuse_system_id]));
  const marketsOf = groupBy((await client.query(
    `SELECT DISTINCT packaging_id, country_code FROM ${RECORDED_MARKETS_CURRENT} AS recorded_markets
      WHERE tenant_id = $1 AND ${scope.where} AND (first_made_available_on IS NULL OR first_made_available_on <= $${scope.parameters.length + 2}::date)
        AND (withdrawn_on IS NULL OR withdrawn_on > $${scope.parameters.length + 2}::date)`,
    [tenantId, ...scope.parameters, day],
  )).rows, 'packaging_id');
  const declared = [...new Set(declarations.values())];
  const loadedBySystem = new Map();
  if (declared.length) {
    const components = systemComponents((await client.query('SELECT id, supersedes_id FROM reuse_systems WHERE tenant_id = $1', [tenantId])).rows);
    const chainIds = [...new Set(declared.flatMap((id) => components.get(id)?.ids ?? [id]))];
    const [systems, facts, marketRows, requirements, confirmations] = await Promise.all([
      standingRows(client, tenantId, 'reuse_systems', 't.id = ANY($2::uuid[])', [chainIds]),
      standingRows(client, tenantId, 'reuse_system_facts', 't.reuse_system_id = ANY($2::uuid[])', [chainIds]),
      standingRows(client, tenantId, 'reuse_system_markets', 't.reuse_system_id = ANY($2::uuid[])', [chainIds]),
      standingRows(client, tenantId, 'reuse_system_requirements', 't.reuse_system_id = ANY($2::uuid[])', [chainIds]),
      standingRows(client, tenantId, 'reuse_system_confirmations', 't.reuse_system_id = ANY($2::uuid[])', [chainIds]),
    ]);
    for (const systemId of declared) {
      const chain = new Set(components.get(systemId)?.ids ?? [systemId]);
      const own = (rows, key) => rows.filter((row) => chain.has(row[key]));
      loadedBySystem.set(systemId, {
        system: own(systems, 'id').at(-1) ?? null,
        facts: newestPerIdentity(own(facts, 'reuseSystemId'), () => 'one').filter(Boolean),
        marketRows: newestPerIdentity(own(marketRows, 'reuseSystemId'), (row) => row.countryCode),
        requirements: newestPerIdentity(own(requirements, 'reuseSystemId'), (row) => row.requirementPoint),
        confirmations: newestPerIdentity(own(confirmations, 'reuseSystemId'), (row) => `${row.participantOperatorId}:${row.participantAction}`),
      });
    }
  }
  return { declarations, loadedBySystem, marketsOf };
}

export async function loadReuseSystemInputsForRun(client, tenantId, packages, { at = new Date() } = {}) {
  const { declarations, loadedBySystem, marketsOf } = await loadReuseSystemRowsForRun(client, tenantId, packages, { at });
  const result = new Map();
  for (const item of packages) {
    const loaded = declarations.has(item.id) ? loadedBySystem.get(declarations.get(item.id)) : null;
    result.set(item.id, reuseSystemInputs(computeReuseSystemObligations({
      reusable: item.reusable ?? null, system: loaded?.system ?? null, facts: loaded?.facts ?? null, marketRows: loaded?.marketRows ?? [],
      requirements: loaded?.requirements ?? [], confirmations: loaded?.confirmations ?? [],
      packagingMarkets: [...new Set((marketsOf.get(item.id) || []).map((row) => row.country_code))], at,
    })));
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------
// Minimisation: Article 10 (rules PPWR-ART10-*)

// Map packaging id -> `{ 'derived.minimisation...': value }`, for the rows of `packages` ({ id, reusable, volume_cm3 }).
// The inputs of the rules of Article 29(2) and 29(3) (re-use targets of transport packaging): the standing classifications of each packaging,
// read with the packaging's own "reusable" flag and whether a re-use system is declared for it. No share and no quantity is read.
export async function loadReuseTargetInputsForRun(client, tenantId, packages, { at = new Date() } = {}) {
  const packagingIds = packages.map((item) => item.id);
  const classifications = groupBy(await standingRows(client, tenantId, 'transport_packaging_classifications', 't.packaging_id = ANY($2::text[])', [packagingIds]), 'packagingId');
  const { declarations, loadedBySystem } = await loadReuseSystemRowsForRun(client, tenantId, packages, { at });
  const result = new Map();
  for (const item of packages) {
    const loaded = declarations.has(item.id) ? loadedBySystem.get(declarations.get(item.id)) : null;
    result.set(item.id, reuseTargetRuleInputs({
      classifications: classifications.get(item.id) || [], reusable: item.reusable ?? null, reuseSystemStated: (loaded?.system ?? null) !== null,
      packagingType: item.packaging_type ?? null, at,
    }).inputs);
  }
  return result;
}

// The files that document each packaging: bound through an evidence requirement of that packaging, clean, accepted and not expired on the day.
// A register row may name any file of the tenant; only these count as evidence for a rule (review R1 W14).
//   anyStatus  true: every file bound to the packaging whatever its review, scan or expiry state (the question is only whom it belongs to)
export async function loadPackagingEvidenceIds(client, tenantId, packagingIds, options = {}) {
  return loadCitableEvidence(client, tenantId, packagingIds, options);
}

export async function loadMinimisationInputsForRun(client, tenantId, packages, { at = new Date() } = {}) {
  const packagingIds = packages.map((item) => item.id);
  const evidenceIds = await loadCitableEvidence(client, tenantId, packagingIds, { at, evidenceTypes: [MINIMISATION_EVIDENCE_TYPE] });
  const assessments = groupBy(await standingRows(client, tenantId, 'minimisation_assessments', 't.packaging_id = ANY($2::text[])', [packagingIds]), 'packagingId');
  const criteria = groupBy(await standingRows(client, tenantId, 'minimisation_assessment_criteria', 't.packaging_id = ANY($2::text[])', [packagingIds]), 'packagingId');
  const result = new Map();
  for (const item of packages) {
    result.set(item.id, minimisationInputs(computeMinimisation({
      assessment: (assessments.get(item.id) || []).at(-1) ?? null, criteria: criteria.get(item.id) || [],
      reusable: item.reusable ?? null, acceptedEvidenceIds: evidenceIds.get(item.id), packagingVolumeCm3: item.volume_cm3 === null || item.volume_cm3 === undefined ? null : Number(item.volume_cm3), at,
    })));
  }
  return result;
}

// The four inputs of the rules on the technical documentation (Articles 10(4), 11(3), 14 second paragraph and 26(2)): the same rows the technical
// document is built from (`packages/dossier/src/technical-documentation-sections.mjs`), judged by `packages/packaging-master/src/documentation-sections.mjs`.
// A file named by a record counts only if it belongs to the packaging and is clean, accepted, unexpired and not replaced on the day.
export async function loadDocumentationInputsForRun(client, tenantId, packages, { at = new Date() } = {}) {
  const packagingIds = packages.map((item) => item.id);
  const evidenceIds = await loadCitableEvidence(client, tenantId, packagingIds, { at });
  const [assessments, criteria, conditions, claims, reuse] = await Promise.all([
    standingRows(client, tenantId, 'minimisation_assessments', 't.packaging_id = ANY($2::text[])', [packagingIds]),
    standingRows(client, tenantId, 'minimisation_assessment_criteria', 't.packaging_id = ANY($2::text[])', [packagingIds]),
    standingRows(client, tenantId, 'packaging_reuse_conditions', 't.packaging_id = ANY($2::text[])', [packagingIds]),
    client.query('SELECT to_jsonb(t) AS row FROM packaging_environmental_claims_current t WHERE t.tenant_id = $1 AND t.packaging_id = ANY($2::text[]) ORDER BY t.created_at, t.id', [tenantId, packagingIds])
      .then((result) => result.rows.map(({ row }) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key.replace(/_([a-z])/gu, (_, letter) => letter.toUpperCase()), value])))),
    loadReuseSystemRowsForRun(client, tenantId, packages, { at }),
  ]);
  const [assessmentsOf, criteriaOf, conditionsOf, claimsOf] = [assessments, criteria, conditions, claims].map((rows) => groupBy(rows, 'packagingId'));
  const result = new Map();
  for (const item of packages) {
    const accepted = evidenceIds.get(item.id);
    const loaded = reuse.declarations.has(item.id) ? reuse.loadedBySystem.get(reuse.declarations.get(item.id)) : null;
    result.set(item.id, documentationInputs({
      minimisation: computeMinimisationDocumentation({ assessment: (assessmentsOf.get(item.id) || []).at(-1) ?? null, criteria: criteriaOf.get(item.id) || [], acceptedEvidenceIds: accepted, at }),
      reuseConditions: computeReuseConditionsDocumentation({ conditions: conditionsOf.get(item.id) || [], reusable: item.reusable ?? null, acceptedEvidenceIds: accepted, at }),
      claims: computeClaimsDocumentation({ claims: claimsOf.get(item.id) || [], acceptedEvidenceIds: accepted }),
      reuseSystem: computeReuseSystemDescription({
        reusable: item.reusable ?? null, system: loaded?.system ?? null, facts: loaded?.facts ?? null, marketRows: loaded?.marketRows ?? [], requirements: loaded?.requirements ?? [],
        packagingMarkets: [...new Set((reuse.marketsOf.get(item.id) || []).map((row) => row.country_code))], at,
      }),
    }));
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------
// Articles 15(12), 18(7) and 22(1)(b) (rules PPWR-ART15-12-*, PPWR-ART18-7-*, PPWR-ART22-1B-*): the registers of migrations 082 and 084.

// Map packaging id -> { 'derived.*': value }. One read per table for the run; the calculations are the pure ones of
// `packages/packaging-master/src/obligation-records.mjs`, so a number shown by a route and the one assessed cannot differ.
export async function loadObligationRecordInputsForRun(client, tenantId, packages, { at = new Date() } = {}) {
  const ids = packages.map((item) => item.id);
  const result = new Map();
  if (ids.length === 0) return result;
  const day = at.toISOString().slice(0, 10);
  const rows = (text, parameters) => client.query(text, parameters).then((answer) => answer.rows);
  const [arrangements, retention, completeness, links, countries, micro, transfers] = await Promise.all([
    rows('SELECT id, supersedes_id, packaging_id, brand_owner_operator_id, supplier_operator_id FROM packaging_own_name_arrangements_current WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])', [tenantId, ids]),
    rows('SELECT id, supersedes_id, packaging_id, importer_operator_id, declaration_copy_held, documentation_access_ensured, kept_until::text AS kept_until, retain_until::text AS retain_until FROM importer_retention_records_current WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])', [tenantId, ids]),
    rows('SELECT id, supersedes_id, packaging_id, operator_id, recipients_complete FROM chain_recipient_completeness_statements_current WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])', [tenantId, ids]),
    rows("SELECT packaging_id, operator_id, role FROM packaging_operators WHERE tenant_id = $1 AND packaging_id = ANY($2::text[]) AND role IN ('importer', 'manufacturer') AND valid_from <= $3::date AND (valid_to IS NULL OR valid_to >= $3::date)", [tenantId, ids, day]),
    rows('SELECT id, country_code FROM economic_operators WHERE tenant_id = $1', [tenantId]),
    rows('SELECT id, supersedes_id, operator_id, is_micro_enterprise, valid_from::text AS valid_from, valid_to::text AS valid_to FROM operator_micro_enterprise_statements_current WHERE tenant_id = $1', [tenantId]),
    rows('SELECT packaging_id, from_operator_id FROM packaging_chain_of_custody WHERE tenant_id = $1 AND packaging_id = ANY($2::text[])', [tenantId, ids]),
  ]);
  const byPackaging = (list) => groupBy(list, 'packaging_id');
  const arrangementsOf = byPackaging(arrangements); const retentionOf = byPackaging(retention); const completenessOf = byPackaging(completeness);
  const linksOf = byPackaging(links); const transfersOf = byPackaging(transfers);
  const operatorCountries = new Map(countries.map((row) => [row.id, row.country_code ?? null]));
  const microStatements = micro.map((row) => ({ id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, isMicroEnterprise: row.is_micro_enterprise, validFrom: row.valid_from, validTo: row.valid_to }));
  for (const id of ids) {
    const own = linksOf.get(id) || [];
    const supplier = computeSupplierDeemedManufacturer({
      arrangements: (arrangementsOf.get(id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, brandOwnerOperatorId: row.brand_owner_operator_id, supplierOperatorId: row.supplier_operator_id })),
      microStatements, operatorCountries,
      manufacturerIds: own.filter((row) => row.role === 'manufacturer').map((row) => row.operator_id), at,
    });
    const importer = computeImporterRetention({
      importerIds: own.filter((row) => row.role === 'importer').map((row) => row.operator_id),
      records: (retentionOf.get(id) || []).map((row) => ({
        id: row.id, supersedesId: row.supersedes_id, importerOperatorId: row.importer_operator_id, declarationCopyHeld: row.declaration_copy_held,
        documentationAccessEnsured: row.documentation_access_ensured, keptUntil: row.kept_until, retainUntil: row.retain_until,
      })),
      at,
    });
    const recipients = computeRecipientCompleteness({
      transfers: (transfersOf.get(id) || []).map((row) => ({ fromOperatorId: row.from_operator_id })),
      statements: (completenessOf.get(id) || []).map((row) => ({ id: row.id, supersedesId: row.supersedes_id, operatorId: row.operator_id, recipientsComplete: row.recipients_complete })),
    });
    result.set(id, {
      'derived.art1512ArrangementCount': supplier.count,
      'derived.art1512SupplierDeemedManufacturer': supplier.trigger,
      'derived.art1512SupplierHoldsManufacturerRole': supplier.assigned,
      'derived.importerRetentionImporterCount': importer.count,
      'derived.importerRetentionObserved': importer.observed,
      'derived.importerRetentionActiveCount': importer.activeCount,
      'derived.recipientSupplierCount': recipients.count,
      'derived.recipientsCompleteStated': recipients.complete,
    });
  }
  return result;
}
