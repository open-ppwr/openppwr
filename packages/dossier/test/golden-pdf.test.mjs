// A dossier is verified by drawing its PDF again, so the bytes of every released schema version are fixed. These digests were taken from the
// renderer of 2.5.2; a change that alters one of them makes dossiers that were already handed out fail their verification.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { dossierPdfLines2, renderDossierPdf2 } from '../src/v2/build.mjs';
import { catalogs } from '../src/v2/catalog.mjs';
import { validateDossier2 } from '../src/v2/validate.mjs';

const OPERATOR = '11111111-2222-4333-8444-555555555555';
const record = (references) => ({ register: 'data_carriers', title: 'Data carriers', ...(references ? { references } : {}), withheldFields: ['contactPersonEmail'],
  record: { id: 'r-1', operatorId: OPERATOR, packagingId: 'P-1', carrierType: 'qr_code', firmlyAttached: true, recordedAt: '2026-12-01T00:00:00.000Z' } });
export const sample = (schemaVersion, locale) => {
  const operator = schemaVersion === '2.3.0' || schemaVersion === '2.4.0';
  const named = schemaVersion === '2.2.0' || operator;
  return {
    schemaVersion, locale, organization: { name: 'Fictional' }, generatedAt: '2026-12-30T10:00:00.000Z', auditVerification: { valid: true },
    subjectKinds: operator ? ['operator', 'operator_market_year', 'packaging_market', 'plant_year'] : ['packaging_market'],
    packaging: [{ id: 'P-1', name: 'Fictional bottle' }], evidence: [],
    assessments: [
      { id: 'a-1', ruleId: 'R', ruleVersion: '1', outcome: 'PASS', packagingId: 'P-1', subject: { kind: 'packaging_market', packagingId: 'P-1', country: 'DE' } },
      ...(operator ? [
        { id: 'a-2', ruleId: 'R', ruleVersion: '1', outcome: 'FAIL', subject: { kind: 'operator', operatorId: OPERATOR } },
        { id: 'a-3', ruleId: 'R', ruleVersion: '1', outcome: 'UNKNOWN', subject: { kind: 'operator_market_year', operatorId: OPERATOR, country: 'PL', year: 2025 } },
        { id: 'a-4', ruleId: 'R', ruleVersion: '1', outcome: 'NOT_APPLICABLE', subject: { kind: 'plant_year', operatorId: OPERATOR, plantCode: 'PL-1', year: 2025 } },
      ] : []),
    ],
    gaps: [{ id: 'g-1', rule_id: 'R', rule_version: '1', status: 'open', packaging_id: 'P-1', subject: { kind: 'packaging_market', packagingId: 'P-1', country: 'DE' } }],
    ...(operator ? { subjectNames: [{ id: OPERATOR, name: 'Fictional Producer GmbH' }] } : {}),
    ...(schemaVersion === '2.0.0' ? {} : { operatorRecords: [record(named ? { [OPERATOR]: 'Fictional Producer GmbH', 'P-1': 'Fictional bottle' } : null)] }),
  };
};
const digest = async (value) => createHash('sha256').update(await renderDossierPdf2(value)).digest('hex');

const GOLDEN = {
  '2.0.0 en': 'd1e95ab06e10b1af774d87de4a3be7a7d30297e10e05f507b9c59a6ae1c3501a',
  '2.0.0 pl': '255a6f592de234d60ebdfd246f9fbf6af5f2dfc29bf6aeeeb39feed7fa4c2059',
  '2.0.0 de': 'ee9c71fe7a0f646abfcd8ffd76c91cca7a976384289884c8652b45db8a4d79ed',
  '2.1.0 en': '37162b1e844383f69d6119c20dd923c60a01fc646003b3eb276b32075c72e59e',
  '2.1.0 pl': 'fc2c93856cf45554bd9c77f438905b1730a2abfe11467afa2ed9a3ca4ac4fd1c',
  '2.1.0 de': '7d65d093237663a88d2150026e43ad53c3ea58ebb7f7cfb5b973abe46801a511',
  '2.2.0 en': '835ebce4a7f0e96b46497fe7a35afc4dc6cac684711f24f96e5a0ab4bdfad83d',
  '2.2.0 pl': '2cb91c62d4178e6746c32b6449cae383960ac1965e024a7342c32c23180ee626',
  '2.2.0 de': '396524d1e22f4808e0be6f86d80dce2cbd1953a1945f202b073f2f43212e2629',
  '2.3.0 en': 'b878f6c2676e9b86c65a9f63d288bd0ac928ddf89f308c14faaeda6d61cfb10a',
  '2.3.0 pl': 'eaf2196f43c42516c56ceb1a7053c78ba77dff2ba4d492517125834e1bc0a136',
  '2.3.0 de': '7d5fb24c8c2847926117173706ab61b6545aef9750ffeaa9393e77f36a497656',
};

test('every released schema version draws the bytes it always drew', async () => {
  const taken = {};
  for (const version of ['2.0.0', '2.1.0', '2.2.0', '2.3.0']) for (const locale of ['en', 'pl', 'de']) taken[`${version} ${locale}`] = await digest(sample(version, locale));
  assert.equal(new Set(Object.values(taken)).size, 12, 'control: the twelve drawings differ from each other');
  assert.deepEqual(taken, GOLDEN);
});

test('schema 2.4.0 words the kinds, outcomes and states, names with identifiers, and needs neither records nor names', () => {
  for (const [locale, pass, open] of [['en', 'pass', 'open'], ['pl', 'pozytywny', 'otwarta'], ['de', 'bestanden', 'offen']]) {
    const value = sample('2.4.0', locale);
    assert.deepEqual(validateDossier2(value).problems, []);
    const lines = dossierPdfLines2(value).join('\n');
    const { field, kind } = catalogs[locale];
    assert.ok(lines.includes(`${kind.operator} - ${field.operatorId}: Fictional Producer GmbH (${OPERATOR}) | R 1`), locale);
    assert.ok(lines.includes(`${field.packagingId}: Fictional bottle (P-1), ${field.country}: DE`), locale);
    assert.ok(lines.includes(`${pass}: 1`) && lines.includes(`${open}: 1`), locale);
    assert.doesNotMatch(lines, /operator operator=|PASS=|FAIL=|open=|operator_market_year|plant_year|packaging_market/u, locale);
  }
  const { subjectNames, operatorRecords, ...bare } = sample('2.4.0', 'en');
  assert.deepEqual(validateDossier2(bare).problems, []);
  assert.match(dossierPdfLines2(sample('2.3.0', 'en')).join('\n'), /operator operator=Fictional/u, 'control: the earlier version is drawn as it was');
});
