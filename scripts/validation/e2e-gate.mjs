import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createPool, migrate, withTenantTransaction } from '@openppwr/database';
import { ACME_GUIDE_MATERIAL_FIXES, createAcmeInvalidImportV2, createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { createApp, createVerifiedContext } from '../../apps/api/src/app.mjs';
import { startTestDatabase } from '../testing/embedded-postgres.mjs';
import { boundedStep, closeServer, endPool } from '../testing/bounded-teardown.mjs';
// The client of the /v2 routes that the integration tests use: a job is posted, the assessor of this process executes it, the result is read.
import { finishRun, freezeReview, generateDossier, importCatalog, makeClient, reassessGap, runAssessment, startTestAssessor } from '../../apps/api/test/v2-client.mjs';

const outputRoot = resolve('artifacts','e2e');

function checksum(content) { return createHash('sha256').update(content).digest('hex'); }

async function executeReferenceRun(runNumber) {
  const started = new Date();
  const runRoot = resolve(outputRoot,`run-${runNumber}`);
  const storageRoot = resolve(runRoot,'private-storage');
  const downloadRoot = resolve(runRoot,'downloads');
  await mkdir(downloadRoot,{recursive:true});
  const database = await startTestDatabase(`reference-e2e-${runNumber}`);
  let pool;
  let workerPool;
  let server;
  let assessor;
  try {
    await migrate(database.adminUrl);
    pool = createPool(database.runtimeUrl);
    // scan_jobs is granted to openppwr_worker directly (migration 022), not routed through a
    // SECURITY DEFINER function the way identity verification is — reusing the app's own pool for
    // processNextScanJob below authenticates as openppwr_app, which migration 028 explicitly revoked
    // table-wide UPDATE on scan_jobs from, so the poll query failed with "permission denied for table
    // scan_jobs" rather than exercising the real worker's own database identity.
    workerPool = createPool(database.workerUrl);
    const bootstrapSecret = randomUUID();
    // A fresh installation holds no rule: the journey loads the guide rule package (format 2) through the API, as the guide tells a visitor to.
    delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
    const app = createApp({pool,bootstrapToken:bootstrapSecret,storageRoot});
    await new Promise((resolveListen) => { server=app.listen(0,'127.0.0.1',resolveListen); });
    const baseUrl=`http://127.0.0.1:${server.address().port}`;
    const jsonRequest=async(path,options={})=>{const response=await fetch(`${baseUrl}${path}`,options);return {response,body:await response.json()};};
    const created=await jsonRequest('/v2/bootstrap',{method:'POST',headers:{'content-type':'application/json','x-openppwr-bootstrap-token':bootstrapSecret},body:'{}'});
    assert.equal(created.response.status,201);
    const {tenantId,identities}=created.body;
    const auth=(role,type='application/json')=>({authorization:`Bearer ${identities[role].token}`,'content-type':type});
    const client=makeClient({baseUrl,tokenOf:(role)=>identities[role].token});
    assessor=startTestAssessor(database);
    const guideRule=JSON.parse(await readFile(resolve('docs','examples','demonstration-guide-rule-package.json'),'utf8'));
    const loadedRule=await jsonRequest('/v2/rule-packages',{method:'POST',headers:auth('tenant_admin'),body:JSON.stringify(guideRule)});
    assert.equal(loadedRule.response.status,201,JSON.stringify(loadedRule.body));

    const invalid=await importCatalog(client,createAcmeInvalidImportV2(),{key:`invalid-${runNumber}`,convert:false});
    assert.equal(invalid.response.status,422);
    // Version 2 names the second of two rows with one id (the first is the original), so seven rows carry an error where version 1 counted eight.
    assert.equal(invalid.body.rejectedRows,7);
    assert.deepEqual([...new Set(invalid.body.errors.map((error)=>error.row))].sort((a,b)=>a-b),[1,3,4,5,6,7,8]);
    const zero=await database.admin.query('SELECT count(*)::int count FROM packaging');
    assert.equal(zero.rows[0].count,0);

    const valid=await importCatalog(client,createAcmeValidJsonImportV2(),{key:`valid-${runNumber}`,convert:false});
    // The 28 packaging rows of the file; version 2 counts every row of the file (suppliers, materials, components, packaging, bills of material) in `rowCounts`.
    assert.equal(valid.body.preview.counts.created.packaging,28);
    assert.equal(valid.body.rowCounts.rejected,0);
    assert.equal(valid.status,200,JSON.stringify(valid.body));
    const replay=await importCatalog(client,createAcmeValidJsonImportV2(),{key:`valid-${runNumber}`,convert:false});
    assert.equal(replay.body.replayed,true);
    const supplemental=await importCatalog(client,null,{key:`supplemental-${runNumber}`,csv:createAcmeSupplementalCsv()});
    assert.equal(supplemental.body.rowCounts.accepted,4);
    assert.equal(supplemental.body.preview.counts.created.packaging,4);
    const listed=await jsonRequest('/v2/evidence-requirements',{headers:{authorization:`Bearer ${identities.evidence_contributor.token}`}});
    const bySupplier=new Map();
    for(const item of listed.body.items) if(!bySupplier.has(item.supplier_id)) bySupplier.set(item.supplier_id,item);
    const worker=await createVerifiedContext(pool,identities.worker.token);
    const upload=async(requirement,bytes,{filename=`declaration-${requirement.supplier_id}.pdf`,mime='application/pdf',expiresAt=null}={})=>{
      const form=new FormData();
      form.set('requirementId',requirement.id);
      form.set('supplierId',requirement.supplier_id);
      form.set('evidenceType',requirement.evidence_type);
      if(expiresAt) form.set('expiresAt',expiresAt);
      form.set('file',new Blob([bytes],{type:mime}),filename);
      return jsonRequest('/v2/evidence',{method:'POST',headers:{authorization:`Bearer ${identities.evidence_contributor.token}`},body:form});
    };
    const scanAndReview=async(uploaded,decision='accepted')=>{
      const scan=await processNextScanJob({pool:workerPool,identity:worker,storageRoot,scanner:new VerdictStubScanner({runtime:'test'})});
      const reviewed=await jsonRequest(`/v2/evidence/${uploaded.body.id}/review`,{method:'POST',headers:auth('evidence_reviewer'),body:JSON.stringify({decision})});
      return {scan,reviewed};
    };

    const supplier1=await upload(bySupplier.get('ACME-SUP-001'),Buffer.from('%PDF-1.4\nSynthetic complete evidence\n'));
    assert.equal((await scanAndReview(supplier1)).reviewed.response.status,200);
    const preliminary=await runAssessment(client,assessor);
    assert.ok(preliminary.body.outcomes.UNKNOWN>0);

    const supplier2=await upload(bySupplier.get('ACME-SUP-002'),Buffer.from('%PDF-1.4\nSynthetic remediation evidence\n'));
    assert.equal((await scanAndReview(supplier2)).reviewed.response.status,200);

    const expired=await upload(bySupplier.get('ACME-SUP-003'),Buffer.from('%PDF-1.4\nSynthetic expired declaration\n'),{expiresAt:'2026-01-01T00:00:00.000Z'});
    const expiredReview=await scanAndReview(expired);
    assert.equal(expiredReview.reviewed.response.status,409);
    assert.equal(expiredReview.reviewed.body.error.code,'EVIDENCE_EXPIRED');
    const replacement=await upload(bySupplier.get('ACME-SUP-003'),Buffer.from('%PDF-1.4\nSynthetic replacement declaration\n'));
    assert.equal((await scanAndReview(replacement)).reviewed.response.status,200);

    const spoof=await upload(bySupplier.get('ACME-SUP-004'),Buffer.from('synthetic MIME mismatch'),{filename:'mismatch.pdf'});
    assert.equal(spoof.response.status,422);
    assert.equal(spoof.body.error.code,'EVIDENCE_MIME_MISMATCH');
    const resubmission=await upload(bySupplier.get('ACME-SUP-004'),Buffer.from('%PDF-1.4\nSynthetic clean resubmission\n'));
    assert.equal((await scanAndReview(resubmission)).reviewed.response.status,200);

    const assessed=await runAssessment(client,assessor);
    for(const outcome of ['PASS','FAIL','UNKNOWN','NOT_APPLICABLE']) assert.ok(assessed.body.outcomes[outcome]>0,`${outcome} missing`);
    const blocked=await freezeReview(client,assessor);
    assert.equal(blocked.response.status,409);
    const currentGaps=await jsonRequest('/v2/gaps',{headers:{authorization:`Bearer ${identities.compliance_manager.token}`}});
    const blocking=currentGaps.body.items.filter((gap)=>gap.status!=='closed');
    assert.equal(blocking.length,2);
    // A visitor corrects the two findings in the master data: the materials the bills of materials name. A change of data needs a decision per packaging.
    const fixed=await importCatalog(client,{payload:{materials:ACME_GUIDE_MATERIAL_FIXES},decisions:Object.fromEntries(['ACME-PKG-002','ACME-PKG-006'].map((id)=>[id,{conformityMayBeAffected:false,reassessmentRequired:false}]))},{key:`material-fix-${runNumber}`,as:'compliance_manager',convert:false});
    assert.equal(fixed.status,200,JSON.stringify(fixed.body));
    for(const gap of blocking){
      const assigned=await jsonRequest(`/v2/gaps/${gap.id}/assign`,{method:'POST',headers:auth('compliance_manager'),body:JSON.stringify({ownerId:identities.compliance_manager.id})});
      assert.equal(assigned.body.status,'assigned');
      // Remediation evidence must be accepted, clean and belong to the packaging of the gap, so the file is looked up per gap.
      const ownEvidence=await database.admin.query("SELECT f.id FROM evidence_files f JOIN evidence_requirements r ON r.tenant_id=f.tenant_id AND r.id=f.requirement_id WHERE f.tenant_id=$1 AND r.packaging_id=$2 AND f.scan_status='clean' AND f.review_status='accepted' ORDER BY f.id LIMIT 1",[tenantId,gap.packaging_id]);
      const remediated=await jsonRequest(`/v2/gaps/${gap.id}/remediate`,{method:'POST',headers:auth('compliance_manager'),body:JSON.stringify({notes:'Synthetic remediation',evidenceIds:ownEvidence.rows.map((row)=>row.id)})});
      assert.equal(remediated.body.status,'remediated');
      const reassessed=await reassessGap(client,assessor,gap.id);
      assert.equal(reassessed.body.results[0].outcome,'PASS');
    }

    // The master data update changed records after their last full assessment; a freeze is refused as stale until the assessment is run again.
    await runAssessment(client,assessor);
    const frozen=await freezeReview(client,assessor,{locale:'en'});
    assert.equal(frozen.status,201);
    // Version 2 has no `status` on a snapshot: a snapshot exists only once the review is ready, and the job that froze it reports success.
    assert.equal(frozen.run.status,'succeeded');
    assert.match(frozen.body.snapshotSha256,/^[0-9a-f]{64}$/u);
    const generated=await generateDossier(client,frozen.body.id);
    assert.equal(generated.body.artifacts.length,4);
    const artifacts=[];
    for(const artifact of generated.body.artifacts){
      const response=await fetch(`${baseUrl}/v2/dossiers/${artifact.id}/download`,{headers:{authorization:`Bearer ${identities.read_only_auditor.token}`}});
      assert.equal(response.status,200);
      const content=Buffer.from(await response.arrayBuffer());
      assert.equal(checksum(content),artifact.sha256);
      const filename=artifact.artifactType==='manifest'?'checksum-manifest.json':`dossier.${artifact.artifactType}`;
      const path=resolve(downloadRoot,filename);
      await writeFile(path,content,{flag:'w'});
      artifacts.push({type:artifact.artifactType,path,sha256:artifact.sha256,sizeBytes:content.length});
    }
    const audit=await jsonRequest('/v2/audit/verify',{headers:{authorization:`Bearer ${identities.read_only_auditor.token}`}});
    assert.equal(audit.body.valid,true);

    const adversaryTenant=randomUUID();
    await database.admin.query(`INSERT INTO tenants (id,slug,name,disclaimer) VALUES ($1,$2,'Synthetic isolation tenant','synthetic')`,[adversaryTenant,`isolation-${runNumber}`]);
    await database.admin.query(`INSERT INTO suppliers (tenant_id,id,name) VALUES ($1,'ISOLATION-SUPPLIER','Synthetic isolation supplier')`,[adversaryTenant]);
    const manager=await createVerifiedContext(pool,identities.compliance_manager.token);
    const crossTenant=await withTenantTransaction(pool,manager,(client)=>client.query(`SELECT id FROM suppliers WHERE id='ISOLATION-SUPPLIER'`));
    assert.equal(crossTenant.rowCount,0);

    const counts=await database.admin.query('SELECT (SELECT count(*)::int FROM packaging WHERE tenant_id=$1) packaging,(SELECT count(*)::int FROM materials WHERE tenant_id=$1) materials,(SELECT count(*)::int FROM components WHERE tenant_id=$1) components,(SELECT count(*)::int FROM boms WHERE tenant_id=$1) boms',( [tenantId] ));
    assert.deepEqual(counts.rows[0],{packaging:32,materials:18,components:40,boms:32});
    return {runNumber,durationSeconds:Number(((new Date()-started)/1000).toFixed(3)),counts:counts.rows[0],invalidRows:invalid.body.rejectedRows,outcomes:assessed.body.outcomes,blockingGapsRemediated:blocking.length,audit:{valid:audit.body.valid,count:audit.body.count,head:audit.body.head},snapshotSha256:frozen.body.snapshotSha256,artifacts};
  } finally {
    // Every step here was unbounded until now, which is why this stage could stall after doing all of
    // its work and printing its result. `pool.end()` in particular waits for every checked-out client to
    // be returned and has no deadline of its own: measured on this host, a single leaked client makes it
    // never settle at all, and a teardown that never settles is indistinguishable from a slow stage.
    await boundedStep('e2e-assessor',()=>assessor?.stop(),15000);
    await closeServer(server,'e2e-server',15000);
    await endPool(pool,'e2e-pool',15000);
    await endPool(workerPool,'e2e-worker-pool',15000);
    await boundedStep('e2e-database',()=>database.stop(),60000);
  }
}

await mkdir(outputRoot,{recursive:true});
const report={schemaVersion:'1.0',generatedAt:new Date().toISOString(),runs:[]};
for(let runNumber=1;runNumber<=2;runNumber+=1) report.runs.push(await executeReferenceRun(runNumber));
report.status='PASS';
const reportPath=resolve(outputRoot,'reference-e2e-report.json');
await writeFile(reportPath,`${JSON.stringify(report,null,2)}\n`,'utf8');
console.log(`REFERENCE_E2E_PASS runs=${report.runs.length} report=${reportPath}`);
for(const run of report.runs) console.log(`RUN=${run.runNumber} duration=${run.durationSeconds}s outcomes=${JSON.stringify(run.outcomes)} auditEvents=${run.audit.count}`);

