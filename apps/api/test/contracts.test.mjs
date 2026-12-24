import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { AUTHORIZATION_MATRIX } from '../src/permissions.mjs';

test('mutation routes declare the required authorization capability', async () => {
  const source=(await Promise.all(['app','assessments-v2-routes','assessment-run-service','jobs-v2-routes','imports-v2-routes'].map((name)=>readFile(new URL(`../src/${name}.mjs`,import.meta.url),'utf8')))).join('\n');
  for(const permission of ['packaging:write','evidence:upload','evidence:review','scan:requeue','assessment:run','gap:manage','review:freeze','dossier:generate','dossier:download','audit:verify']) assert.match(source,new RegExp(`(requirePermission\\(request\\.identity,\\s*|guarded\\()['"]${permission.replace(':','\\:')}['"]`));
});

test('authorization contract contains every documented identity', () => {
  assert.deepEqual(Object.keys(AUTHORIZATION_MATRIX),['tenant_admin','compliance_manager','packaging_editor','evidence_contributor','evidence_reviewer','read_only_auditor','supplier_user','service_account','worker']);
});
