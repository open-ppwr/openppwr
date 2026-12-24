// Helpers shared by the dossier tests: a snapshot of schema 2.0.0 that uses every kind of subject, and a function that rewrites
// an archive the way an attacker or a faulty tool would (change a file, drop one, add one) without touching the others.
import { createHash } from 'node:crypto';
import { buildEvidenceZip } from '@openppwr/evidence';
import { stableStringify } from '../../src/v1/index.mjs';
import { readZip } from '../../src/verify/zip.mjs';

export const sha256 = (content) => createHash('sha256').update(content).digest('hex');
const OPERATOR = '0f8fad5b-d9cb-469f-a165-70867728950e';

export function snapshot2(locale = 'en') {
  const result = (id, subject, ruleId, outcome, extra = {}) => ({ id, packagingId: subject.packagingId ?? null, subject, ruleId, ruleVersion: '1.0.0', outcome, effect: 'binding', evaluatedAt: '2026-12-01T10:00:00.000Z', ...extra });
  const assessments = [
    result('A-01', { kind: 'packaging', packagingId: 'ACME-PKG-001' }, 'R-PKG', 'PASS'),
    result('A-02', { kind: 'packaging_market', packagingId: 'ACME-PKG-001', country: 'DE' }, 'R-MKT', 'FAIL'),
    result('A-03', { kind: 'packaging_market', packagingId: 'ACME-PKG-001', country: 'FR' }, 'R-MKT', 'PASS'),
    result('A-04', { kind: 'operator_market_year', operatorId: OPERATOR, country: 'PL', year: 2026 }, 'R-OPY', 'UNKNOWN', { effect: 'informational' }),
    result('A-05', { kind: 'plant_year', operatorId: OPERATOR, plantCode: 'PLANT-7', year: 2025 }, 'R-PLANT', 'PASS'),
    result('A-06', { kind: 'packaging', packagingId: 'ACME-PKG-002' }, 'R-OLD', 'PASS', { ruleStanding: 'historical' }),
  ];
  const gaps = [
    { id: 'G-01', packagingId: 'ACME-PKG-001', subject: { kind: 'packaging_market', packagingId: 'ACME-PKG-001', country: 'DE' }, ruleId: 'R-MKT', ruleVersion: '1.0.0', status: 'open' },
    { id: 'G-02', subject: { kind: 'operator_market_year', operatorId: OPERATOR, country: 'PL', year: 2026 }, ruleId: 'R-OPY', ruleVersion: '1.0.0', status: 'in_remediation' },
  ];
  return {
    schemaVersion: '2.0.0', generatorVersion: '2.0.0', locale, frozenAt: '2026-12-23T08:00:00.000Z', generatedAt: '2026-12-23T08:00:00.000Z',
    subjectKinds: ['operator_market_year', 'packaging', 'packaging_market', 'plant_year'],
    organization: { id: 'T-1', slug: 'acme', name: locale === 'de' ? 'ACME Köln — Größe' : locale === 'pl' ? 'ACME Łódź — Żółć' : 'ACME Packaging Europe GmbH', disclaimer: 'Fictional data.' },
    packaging: [{ id: 'ACME-PKG-001', legacy: { country: 'DE' } }, { id: 'ACME-PKG-002' }],
    annexDocuments: [{ packagingId: 'ACME-PKG-001', technicalDocumentationVersion: 1, declarationVersion: null }],
    assessments, rules: [{ rule_id: 'R-MKT', version: '1.0.0', packageFormat: 'rule-package-2' }], evidence: [{ id: 'E-1', filename: 'x y.txt', sha256: sha256('e'), sizeBytes: 1 }], gaps,
    auditVerification: { valid: true },
  };
}

/** Rewrites an archive: `change(files)` receives `[{ name, content }]` (manifest included) and returns the files to write. */
export function rewrite(zip, change) {
  return buildEvidenceZip(change(readZip(zip).map((entry) => ({ name: entry.name, content: Buffer.from(entry.content) }))));
}

export const fileOf = (files, name) => files.find((file) => file.name === name);
export const jsonOf = (files, name) => JSON.parse(fileOf(files, name).content.toString('utf8'));
export const setJson = (files, name, value) => { fileOf(files, name).content = Buffer.from(stableStringify(value)); };
