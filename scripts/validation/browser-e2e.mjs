// NOT RUN against /v2 (wave 3, stream U1; the owner set the test scope to minimal, so no browser, database or accessibility gate was started).
// Adapted by reading the /v2 contract and the screens: the run panels (`run-outcomes`, `freeze-done`), the one import screen (`ex-tab-import`,
// `ex-import-register`, `ex-import-check`, `ex-import-run`, `ex-import-done`), cursor lists (`nextCursor`), camelCase response fields (gaps), the markets column of the packaging table (`CATALOG_EXTRA_HEADERS`).
// Every test id and element id the script uses was checked against the sources of the screens (all found, templated ids by their prefix).
import { browserPath } from '../testing/browser-path.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { preview as createVitePreview } from 'vite';
import { createPool, migrate } from '@openppwr/database';
import { ACME_GUIDE_MATERIAL_FIXES, createAcmeInvalidImportV2, createAcmeSupplementalCsv, createAcmeValidJsonImportV2 } from '@openppwr/testing';
import { VerdictStubScanner, processNextScanJob } from '@openppwr/worker';
import { createApp, createVerifiedContext } from '../../apps/api/src/app.mjs';
import { ROUTE_MODULES } from '../../apps/api/src/route-modules.mjs';
import { createSupplierAccessRoutes } from '../../apps/api/src/supplier-access-service.mjs';
import { startTestDatabase } from '../testing/embedded-postgres.mjs';
// The assessor of the test process executes the jobs the workbench posts (an assessment run, a freeze); it is driven by a timer here because the browser waits for the result.
import { startTestAssessor } from '../../apps/api/test/v2-client.mjs';
import { endPool } from '../testing/bounded-teardown.mjs';
// What a populated screen has to show, asserted from the DOM. See the reasoning in that file: the
// catalog table had never been rendered by any automated run in any locale, which is why a Polish and a
// German catalog shipped English headers and raw database values past a gate that passed 26 of 26.
import {
  assertCountLine, assertDisabledControlExplained, assertEmptyState, assertLocaleOwnsText,
  assertNarrowedView, assertRefusalExplained, assertTable,
  CATALOG_COLUMNS, CATALOG_EXTRA_HEADERS, CATALOG_RESOURCES, EMPTY_STATES, EVIDENCE_COLUMNS, GAP_COLUMNS, GAP_EXTRA_HEADERS, REFUSALS,
  SCAN_JOB_COLUMNS, waitForTableShape,
} from './workbench-screens.mjs';

const chooseRegisterReadOnly=async(page,registerId,packagingId)=>{
  await page.getByTestId('reg-register').selectOption(registerId);
  await page.getByTestId('reg-packaging').selectOption(packagingId);
};
const locale=process.argv[2]||'en';
assert.ok(['en','pl','de'].includes(locale),'Unsupported browser E2E locale.');
const outputRoot=resolve('artifacts','e2e','browser',locale);
const storageRoot=resolve(outputRoot,'private-storage');
const edgePath = browserPath();
await mkdir(outputRoot,{recursive:true});
// ------------------------------------------------------------------------------------------------------------------------------
// The visitor's walk of the demonstration: `node scripts/validation/browser-e2e.mjs <en|pl|de> demo-visitor`.
//
// Everything is done by clicking and choosing in the browser, as a visitor of the demonstration does: sign in through the cards of
// the demonstration accounts, reset, load the demonstration rule package from its download, import the sample files from their
// downloads, upload and accept the evidence, assess, be refused the freeze with a list, close every gap by the way the screen offers,
// freeze, generate and download the dossier. The figures are the ones `apps/web/src/demo-figures.js` states and the API test
// `apps/api/test/acme-full-rule-sets.integration.test.mjs` asserts.
//
// Locally it starts its own database, API (demonstration sign-in on) and web preview, and runs the scan with the stub scanner.
// Against a running instance (after the deployment to openppwr.eu): OPENPPWR_DEMO_WALK_URL=https://... in place of the local
// stack. The walk then starts no database and no API, uses no scanner stub and waits for the instance's own worker to scan.
// It signs in through the demonstration account cards, so no password is passed. The reset runs only with OPENPPWR_DEMO_WALK_RESET=yes.
async function runDemoVisitorWalk(){
  const { FOUR_RULES }=await import('../../apps/web/src/demo-figures.js');
  const remote=(process.env.OPENPPWR_DEMO_WALK_URL||'').replace(/\/$/u,'');
  const walkRoot=resolve(outputRoot,'demo-visitor');
  await mkdir(walkRoot,{recursive:true});
  const downloadRoot=await mkdtemp(resolve(tmpdir(),'openppwr-walk-'));
  const steps=[];
  const step=(name,detail='')=>{steps.push({name,detail});console.log(`DEMO_WALK_STEP ${steps.length} ${name}${detail?` — ${detail}`:''}`);};
  let db,pool,workerPool,authPool,maintenancePool,apiServer,vite,browser,webUrl,walkAssessor,walkAssessorTimer;
  try{
    let scanNext=null;
    if(remote){webUrl=remote;}
    else{
      process.env.OPENPPWR_DEMO_LOGIN='true';
      db=await startTestDatabase('browser-demo-walk');
      await migrate(db.adminUrl);
      pool=createPool(db.runtimeUrl);authPool=createPool(db.authUrl);maintenancePool=createPool(db.maintenanceUrl);workerPool=createPool(db.workerUrl);
      await db.declareDemonstrationDeployment();
      // Version 2 runs an assessment as a job: the assessor of this process executes it (it did not exist when the walk was written, and the walk waited for ever on a queued run).
      walkAssessor=startTestAssessor(db);
      let walkBusy=false;
      walkAssessorTimer=setInterval(async()=>{if(walkBusy)return;walkBusy=true;try{await walkAssessor.tick();}catch(error){console.error('ASSESSOR_TICK_FAILED',error.message);}finally{walkBusy=false;}},250);
      const secret=`walk-bootstrap-${'x'.repeat(28)}`;
      const storageRoot=resolve(walkRoot,'storage');
      const app=createApp({pool,authPool,maintenancePool,bootstrapToken:secret,storageRoot,routeModules:[...ROUTE_MODULES,createSupplierAccessRoutes({credentialPool:authPool})]});
      await new Promise((listening)=>{apiServer=app.listen(0,'127.0.0.1',listening);});
      const apiUrl=`http://127.0.0.1:${apiServer.address().port}`;
      const created=await fetch(`${apiUrl}/v2/bootstrap`,{method:'POST',headers:{'content-type':'application/json','x-openppwr-bootstrap-token':secret},body:'{}'});
      assert.equal(created.status,201);
      const {identities}=await created.json();
      const worker=await createVerifiedContext(pool,identities.worker.token);
      scanNext=async()=>{
        // The upload answers before the scan job is visible to the worker; wait for it instead of assuming it is there.
        for(let attempt=0;attempt<60;attempt+=1){
          const processed=await processNextScanJob({pool:workerPool,identity:worker,storageRoot,scanner:new VerdictStubScanner({runtime:'test'})});
          if(processed)return processed;
          await new Promise((wait)=>setTimeout(wait,500));
        }
        throw new Error('no scan job appeared after an upload');
      };
      vite=await createVitePreview({root:resolve('apps','web'),configFile:resolve('apps','web','vite.config.js'),preview:{host:'127.0.0.1',port:0,strictPort:false,proxy:{'/v2':{target:apiUrl,changeOrigin:true,xfwd:true},'/health':{target:apiUrl,changeOrigin:true,xfwd:true}}}});
      webUrl=vite.resolvedUrls.local[0];
    }
    browser=await chromium.launch({headless:true,executablePath:edgePath});
    const errors=[];
    const networkLog=[];
    let shot=0;
    const open=async(role)=>{
      const context=await browser.newContext({acceptDownloads:true,viewport:{width:1280,height:1000}});
      const page=await context.newPage();
      page.on('pageerror',(error)=>errors.push(`${role}: ${error.message}`));
      page.on('response',(response)=>{if(/\/v2\//u.test(response.url()))networkLog.push(`${new Date().toISOString().slice(11,23)} ${role} ${response.request().method()} ${response.url().replace(/^https?:\/\/[^/]+/u,'')} ${response.status()}`);});
      await page.goto(`${webUrl}${webUrl.includes('?')?'&':'?'}lang=${locale}`,{waitUntil:'networkidle'});
      await page.getByTestId(`use-role-${role}`).click();
      await page.getByTestId('sign-in-password').click();
      await page.waitForFunction(()=>document.querySelector('[data-testid="sign-in-status"]')?.classList.contains('ok'),null,{timeout:20000});
      return {context,page};
    };
    const activity=async(page,text,timeout=60000)=>{try{await page.waitForFunction((expected)=>document.querySelector('[data-testid="activity"]')?.textContent.includes(expected),text,{timeout});}catch(error){const shown=await page.getByTestId('activity').textContent().catch(()=>'(no activity panel)');throw new Error(`the activity panel never showed ${text}; it shows: ${String(shown).slice(0,600)}`,{cause:error});}};
    const snap=async(page,name)=>{shot+=1;await page.screenshot({path:resolve(walkRoot,`${String(shot).padStart(2,'0')}-${name}.png`),fullPage:false});};
    const downloadVia=async(page,click,name)=>{
      const [download]=await Promise.all([page.waitForEvent('download',{timeout:30000}),click()]);
      const path=resolve(downloadRoot,`${name}-${download.suggestedFilename()}`);
      await download.saveAs(path);
      return {path,filename:download.suggestedFilename()};
    };

    // 1. reset, then the demonstration rule package from its download
    {
      const {context,page}=await open('tenant_admin');
      // Against a deployed instance the reset deletes its data and needs the owner's separate consent, so it runs there only when
      // OPENPPWR_DEMO_WALK_RESET=yes. Without it the walk expects an instance in the state a reset leaves (the figures of step 5 fail otherwise).
      if(!remote||process.env.OPENPPWR_DEMO_WALK_RESET==='yes'){
        page.on('dialog',(dialog)=>dialog.accept());
        await page.getByTestId('reset-environment').click();
        await activity(page,'"reset"',60000).catch(()=>activity(page,'reset',60000));
        step('reset','the reset control of the demonstration');
      }else{
        assert.equal(await page.getByTestId('reset-environment').count()>=0,true);
        step('reset skipped','remote walk without OPENPPWR_DEMO_WALK_RESET=yes; the instance must be in the state a reset leaves');
      }
      const rules=await downloadVia(page,()=>page.getByTestId('rule-pack-demo-download').click(),'rules');
      await page.getByTestId('rule-package-file').setInputFiles(rules.path);
      await page.getByTestId('rule-package-payload').waitFor();
      assert.ok((await page.getByTestId('rule-package-payload').inputValue()).includes('DEMO-MASS-BALANCE'),'the payload box shows the package before it is sent');
      await page.getByTestId('load-rule-package').click();
      await activity(page,'openppwr-demonstration');
      await page.getByTestId('load-rules').click();
      await page.waitForFunction(()=>document.querySelectorAll('[data-testid="rules"] tbody tr, #rules tbody tr').length>=4,null,{timeout:20000});
      step('rule package','four rules loaded from the demonstration download');
      await snap(page,'rules');
      await context.close();
    }

    // 2. import the sample files from their downloads (version 2 counts every row of the file: 90 rows of the JSON file hold the 28 packaging records and their materials, components and bills; 4 rows of the CSV file)
    {
      const {context,page}=await open('packaging_editor');
      for(const [file,accepted] of [['acme-import-valid.json',90],['acme-import-supplemental.csv',4]]){
        const saved=await downloadVia(page,()=>page.locator(`#import a[href$="/downloads/${file}"]`).click(),'sample');
        await page.getByTestId('import-file').setInputFiles(saved.path);
        await page.getByTestId('import-file-state').waitFor();
        await page.getByTestId('run-import').click();
        await activity(page,`"accepted": ${accepted}`);
      }
      step('import',`28 + 4 = ${FOUR_RULES.records} packaging records from the downloaded files`);
      await snap(page,'import');
      await context.close();
    }

    // 3. evidence: one declaration per supplier, scanned, then accepted
    let suppliers;
    {
      const {context,page}=await open('evidence_contributor');
      await page.getByTestId('load-requirements').click();
      await page.getByTestId('requirement').locator('option').nth(1).waitFor({state:'attached',timeout:20000});
      const options=await page.getByTestId('requirement').locator('option').evaluateAll((nodes)=>nodes.filter((node)=>node.value).map((node)=>({value:node.value,text:node.textContent.trim()})));
      const bySupplier=new Map();
      for(const option of options){const supplier=option.text.split('·')[1]?.trim();if(supplier&&!bySupplier.has(supplier))bySupplier.set(supplier,option);}
      suppliers=bySupplier.size;
      assert.equal(suppliers,4,'four suppliers owe a declaration');
      for(const [supplier,option] of bySupplier){
        await page.getByTestId('requirement').selectOption(option.value);
        await page.getByTestId('evidence-file').setInputFiles({name:`declaration-${supplier}.pdf`,mimeType:'application/pdf',buffer:Buffer.from(`%PDF-1.4\nSynthetic declaration ${supplier}\n`)});
        await page.getByTestId('upload-evidence').click();
        await activity(page,'"scanStatus"');
        if(scanNext){const processed=await scanNext();assert.equal(processed.scanStatus,'clean');}
      }
      await context.close();
    }
    {
      const {context,page}=await open('evidence_reviewer');
      await page.getByTestId('refresh-evidence').click();
      await page.waitForFunction((count)=>document.querySelectorAll('[data-testid^="accept-"]').length>=count,suppliers,{timeout:remote?180000:30000});
      for(const id of await page.locator('[data-testid^="accept-"]').evaluateAll((nodes)=>nodes.map((node)=>node.getAttribute('data-testid')))){
        await page.getByTestId(id).click();
        await activity(page,'"reviewStatus": "accepted"');
      }
      step('evidence',`${suppliers} declarations uploaded, scanned and accepted`);
      await snap(page,'evidence');
      await context.close();
    }

    // 4. assess, be refused the freeze, read the way to every gap
    const manager=await open('compliance_manager');
    const mp=manager.page;
    await mp.getByTestId('run-assessment').click();
    // The run is followed for at most 120 s; when it does not end in outcomes, the panel says why (failed, refused, still queued: is the assessor running?).
    await mp.getByTestId('run-outcomes').waitFor({timeout:120000}).catch(async(error)=>{throw new Error(`no run-outcomes after 120 s; the run panel shows: ${String(await mp.getByTestId('assessment-run').textContent().catch(()=>'(no panel)')).slice(0,700)}`,{cause:error});});
    for(const key of ['PASS','FAIL','UNKNOWN','NOT_APPLICABLE']) assert.equal((await mp.locator(`[data-testid="run-outcomes"] [data-outcome="${key}"] strong`).textContent()).trim(),String(FOUR_RULES.first[key]),`first assessment ${key}`);
    step('assessment',`${FOUR_RULES.first.PASS} / ${FOUR_RULES.first.FAIL} / ${FOUR_RULES.first.UNKNOWN} / ${FOUR_RULES.first.NOT_APPLICABLE}`);
    await mp.getByTestId('freeze').click();
    await mp.getByTestId('readiness').waitFor({timeout:30000});
    assert.equal(await mp.getByTestId('readiness-gaps').locator('tbody tr').count(),FOUR_RULES.gaps.length,'the refusal lists every open gap');
    await snap(mp,'freeze-refused');
    const jumps=mp.getByTestId('readiness-gaps').locator('a');
    assert.equal(await jumps.count(),FOUR_RULES.gaps.length,'every gap of the refusal has a jump');
    await mp.getByTestId('load-gaps').click();
    await mp.waitForFunction((n)=>document.querySelectorAll('#gaps tbody tr').length>=n,FOUR_RULES.gaps.length,{timeout:20000});
    const gapRows=await mp.locator('#gaps tbody tr').evaluateAll((rows)=>rows.map((row)=>({id:row.id,text:row.textContent})));
    // Every gap has a link that leads to the place that closes it, and the link of the refusal reaches the gap row.
    for(const gap of FOUR_RULES.gaps){
      const row=gapRows.find((item)=>item.text.includes(gap.id)&&item.text.includes(gap.rule));
      assert.ok(row,`${gap.id} ${gap.rule} is a row of the gaps table`);
      const fix=await mp.locator(`#${row.id} [data-testid^="gap-fix-"]`).evaluateAll((nodes)=>nodes.map((node)=>node.textContent.trim()));
      assert.ok(fix.length>0&&fix.join('').length>0,`${gap.id} ${gap.rule} has a way forward on its row`);
      const expected=(gap.way==='masterData'||gap.way==='materials')?'-masterdata':'-remediate';
      assert.ok(await mp.locator(`#${row.id} [data-testid$="${expected}"]`).count()>0,`${gap.id} ${gap.rule}: link ${expected}`);
    }
    step('freeze refused',`readiness lists ${FOUR_RULES.gaps.length} gaps, each row links to where it is closed`);

    // 5. the recycled-content gaps: remediate on the gaps step
    const autoClosed=[];
    const closeGap=async(page,gap)=>{
      const row=(await page.locator('#gaps tbody tr').evaluateAll((rows)=>rows.map((r)=>({id:r.id,text:r.textContent})))).find((item)=>item.text.includes(gap.id)&&item.text.includes(gap.rule));
      assert.ok(row,`${gap.id} ${gap.rule} is a row of the gaps table`);
      const key=row.id.replace(/^gap-/u,'');
      // A master data update answered with "reassess" re-evaluates the packaging itself, so a gap the new figures settle is already closed
      // and its row has no assign button. That is the intended outcome of the decision, not a skipped step; anything else must be closable.
      if(await page.getByTestId(`assign-${key}`).count()===0){
        assert.ok(/closed|zamkni|geschlossen/iu.test(row.text),`${gap.id} ${gap.rule} has no assign button and is not closed: ${row.text.slice(0,200)}`);
        autoClosed.push(`${gap.id} ${gap.rule}`);
        return;
      }
      await page.getByTestId(`assign-${key}`).click();await activity(page,'"status": "assigned"');
      // The activity panel keeps the answer of the previous gap, so the next control is waited for on the row itself: it is enabled once the owner is recorded.
      try{
        await page.waitForFunction((testId)=>{const button=document.querySelector(`[data-testid="${testId}"]`);return Boolean(button)&&!button.disabled;},`remediate-${key}`,{timeout:60000});
      }catch(error){
        // Diagnosis of a button that stays locked: what the row says, why the screen says it is locked, and the last answers of the API.
        const facts=await page.evaluate((testId)=>{const button=document.querySelector(`[data-testid="${testId}"]`);const described=button?.getAttribute('aria-describedby');return {exists:Boolean(button),disabled:button?.disabled,title:button?.title,reason:described?document.getElementById(described)?.textContent:null,row:button?.closest('tr')?.textContent?.slice(0,300),notes:document.querySelector('[data-testid="remediation-notes"]')?.value};},`remediate-${key}`);
        console.error('REMEDIATE_LOCKED',JSON.stringify(facts));
        console.error('REMEDIATE_NETWORK',JSON.stringify(networkLog.slice(-20)));
        await snap(page,'remediate-locked');
        throw error;
      }
      await page.getByTestId(`remediate-${key}`).click();await activity(page,'"status": "remediated"');
      // The reassessment the master data update asked for is a job of the assessor and may settle the gap while this row is being worked on: the row is then read again
      // and must show the gap closed (the intended outcome of the decision), not a missing button.
      // The activity panel still shows the answer of the previous gap, so it does not tell that this remediation has been recorded: the row does (the reassess button appears, or the gap is closed).
      // While a run of the tenant is going the buttons are locked; the list is read again until the row offers the reassessment or shows the gap closed.
      for(let waited=0;waited<90;waited+=1){
        const ready=await page.evaluate((id)=>{const rowNode=document.getElementById(id);return Boolean(rowNode?.querySelector('[data-testid^="reassess-"]'))||/closed|zamkni|geschlossen/iu.test(rowNode?.textContent||'');},row.id);
        if(ready)break;
        await new Promise((done)=>setTimeout(done,1000));
        if(waited%5===4)await page.getByTestId('load-gaps').click();
      }
      if(await page.getByTestId(`reassess-${key}`).count()===0){
        await page.getByTestId('load-gaps').click();
        await page.waitForFunction((id)=>/closed|zamkni|geschlossen/iu.test(document.getElementById(id)?.textContent||''),row.id,{timeout:30000}).catch(async(error)=>{throw new Error(`${gap.id} ${gap.rule} has no reassess button and is not closed; its row shows: ${String(await page.locator(`#${row.id}`).textContent().catch(()=>'(row gone)')).slice(0,500)}`,{cause:error});});
        autoClosed.push(`${gap.id} ${gap.rule}`);
        return;
      }
      // One run of a tenant at a time: while the run the update asked for is still going, the route answers ASSESSMENT_RUN_ACTIVE (the screen says so); the person presses again.
      for(let attempt=0;;attempt+=1){
        await page.getByTestId(`reassess-${key}`).click();
        try{await activity(page,'"totalPairs"',attempt<20?3000:60000);break;}
        catch(error){const shown=await page.getByTestId('activity').textContent().catch(()=>'');if(attempt>=20||!shown.includes('ASSESSMENT_RUN_ACTIVE'))throw error;await new Promise((done)=>setTimeout(done,1000));}
      }
    };
    // The recycled share is worked out from the materials of the bill of materials: no field to type it into is offered, and the gaps are closed by
    // the master data update with the correction file of the sample (below, together with the figures of mass and volume).
    assert.equal(await mp.getByTestId('remediation-recycled').count(),0,'a rule of version 2 offers no stored recycled-content field');

    // 6. mass and volumes: the master data update, with the correction form (no file, no identifier typed).
    // The decision of Article 15(4) is saved by a role holding gap:manage. The packaging editor is told so before it fills anything in
    // (negative control); the compliance manager, whom a visitor of the demonstration can pick, does the update.
    {
      const {context,page}=await open('packaging_editor');
      await page.getByTestId('ex-tab-import').click();await page.getByTestId('ex-import-register').selectOption('master-data');
      await page.getByTestId('ex-master-role').waitFor();
      assert.equal(await page.getByTestId('ex-master-role').getAttribute('data-may-save'),'no','the packaging editor is told it cannot save the decision');
      await context.close();
    }
    {
      // The two recycled-content findings: the correction file of the sample (the two materials, stated correctly) is a master data update of its own.
      const {context,page}=await open('compliance_manager');
      const correction=await downloadVia(page,()=>page.locator('#import a[href$="/downloads/acme-correction-materials.json"]').first().click(),'correction');
      await page.getByTestId('ex-tab-import').click();await page.getByTestId('ex-import-register').selectOption('master-data');
      await page.getByTestId('ex-master-role').waitFor();
      await page.getByTestId('ex-import-file').setInputFiles(correction.path);
      await page.getByTestId('ex-import-check').click();
      await page.getByTestId('ex-master-preview-result').waitFor({timeout:30000});
      const blocks=await page.locator('[data-testid^="ex-decision-"]').evaluateAll((nodes)=>nodes.map((node)=>node.getAttribute('data-testid').replace('ex-decision-','')).filter((id)=>id&&id!=='all'&&!id.endsWith('-lock')));
      assert.deepEqual([...blocks].sort(),['ACME-PKG-002','ACME-PKG-006'],'the material correction changes exactly the two packaging records that use the two materials');
      for(const id of blocks){
        await page.getByTestId(`ex-affected-${id}`).selectOption('yes');
        await page.getByTestId(`ex-reassess-${id}`).selectOption('yes');
      }
      await page.getByTestId('ex-master-confirm').check();
      await page.getByTestId('ex-import-run').click();
      await page.getByTestId('ex-import-done').waitFor({timeout:30000});
      step('materials','the two materials corrected from the correction file, '+blocks.length+' decisions');
      await context.close();
    }
    {
      const {context,page}=await open('compliance_manager');
      await page.getByTestId('ex-tab-import').click();await page.getByTestId('ex-import-register').selectOption('master-data');
      await page.getByTestId('ex-master-role').waitFor();
      assert.equal(await page.getByTestId('ex-master-role').getAttribute('data-may-save'),'yes','the compliance manager may save the decision');
      const figures={'ACME-PKG-007':{mass:'50'},'ACME-PKG-009':{mass:'14.5'},'ACME-PKG-015':{content:'1190'},'ACME-PKG-021':{volume:'2000',content:'1400'}};
      await page.getByTestId('ex-corr-packaging').locator('option').nth(1).waitFor({state:'attached',timeout:20000});
      for(const [id,value] of Object.entries(figures)){
        await page.getByTestId('ex-corr-packaging').selectOption({value:id});
        if(value.mass)await page.getByTestId('ex-corr-mass').fill(value.mass);
        if(value.volume)await page.getByTestId('ex-corr-volume').fill(value.volume);
        if(value.content)await page.getByTestId('ex-corr-content').fill(value.content);
        await page.getByTestId('ex-corr-add').click();
        await page.getByTestId(`ex-corr-remove-${id}`).waitFor();
      }
      await page.getByTestId('ex-import-check').click();
      await page.getByTestId('ex-master-preview-result').waitFor({timeout:30000});
      assert.ok(await page.getByTestId('ex-master-differences').locator('tbody tr').count()>=4,'the preview lists the changes before and after');
      await snap(page,'master-data-preview');
      // The decision under Article 15(4) is the person's: both answers for every packaging, then the explicit confirmation.
      const decisionBlocks=await page.locator('[data-testid^="ex-decision-"]').evaluateAll((nodes)=>nodes.map((node)=>node.getAttribute('data-testid').replace('ex-decision-','')).filter((id)=>id&&id!=='all'&&!id.endsWith('-lock')));
      for(const id of decisionBlocks){
        await page.getByTestId(`ex-affected-${id}`).selectOption('yes');
        await page.getByTestId(`ex-reassess-${id}`).selectOption('yes');
      }
      await page.getByTestId('ex-master-confirm').check();
      await page.getByTestId('ex-import-run').click();
      await page.getByTestId('ex-import-done').waitFor({timeout:30000});
      step('master data',`mass and volumes corrected for ${Object.keys(figures).length} packaging records, ${decisionBlocks.length} decisions`);
      await snap(page,'master-data-done');
      await context.close();
    }
    // 7. the other gaps: assign, remediate, reassess; then freeze, generate, download
    await mp.getByTestId('load-gaps').click();
    await mp.waitForFunction(()=>document.querySelectorAll('#gaps tbody tr').length>0,null,{timeout:20000});
    await mp.getByTestId('remediation-notes').fill('Corrected in the master data update.');
    for(const gap of FOUR_RULES.gaps.filter((item)=>item.way==='masterData'||item.way==='materials')) await closeGap(mp,gap);
    step('reassess',`every remaining gap closed; ${autoClosed.length} already closed by the reassessment the update asked for (${autoClosed.join(', ')})`);
    // The updates changed records after the last full assessment: a freeze is refused as stale until the assessment is run again, and the whole sample then shows the final figure.
    await mp.waitForFunction(()=>{const button=document.querySelector('[data-testid="run-assessment"]');return Boolean(button)&&!button.disabled;},null,{timeout:60000});
    // One run of a tenant at a time: a run the updates asked for may still be going, and the route then refuses the new one as in conflict; the person presses again.
    const finalShown=(final)=>[...Object.keys(final)].every((key)=>(document.querySelector(`[data-testid="run-outcomes"] [data-outcome="${key}"] strong`)?.textContent.trim()??'0')===String(final[key]));
    for(let attempt=0;attempt<30&&!(await mp.evaluate(finalShown,FOUR_RULES.final));attempt+=1){
      await mp.waitForFunction(()=>{const button=document.querySelector('[data-testid="run-assessment"]');return Boolean(button)&&!button.disabled;},null,{timeout:60000});
      await mp.getByTestId('run-assessment').click();
      await mp.waitForFunction(finalShown,FOUR_RULES.final,{timeout:8000}).catch(()=>{});
    }
    await mp.waitForFunction((final)=>[...Object.keys(final)].every((key)=>(document.querySelector(`[data-testid="run-outcomes"] [data-outcome="${key}"] strong`)?.textContent.trim()??'0')===String(final[key])),FOUR_RULES.final,{timeout:120000}).catch(async(error)=>{throw new Error(`the assessment before the freeze did not show ${JSON.stringify(FOUR_RULES.final)}; the run panel shows: ${String(await mp.getByTestId('assessment-run').textContent().catch(()=>'(no panel)')).slice(0,600)}`,{cause:error});});
    await mp.getByTestId('freeze').click();
    await mp.getByTestId('freeze-done').waitFor({timeout:60000});
    step('freeze','accepted once no gap is open and the assessment is current');
    await mp.getByTestId('generate').click();
    await activity(mp,'"artifactType": "zip"',120000);
    await mp.getByTestId('load-dossiers').click();
    const downloaded={};
    for(const type of ['json','pdf','zip','manifest']){
      const locator=mp.locator(`[data-testid^="download-${type}"]`).first();
      if(await locator.count()===0)continue;
      downloaded[type]=await downloadVia(mp,()=>locator.click(),type);
    }
    assert.ok(Object.keys(downloaded).length>=3,'the dossier artifacts are downloadable');
    const digests=new Map();
    for(const [type,item] of Object.entries(downloaded)){
      const bytes=await readFile(item.path);
      assert.ok(bytes.length>0,`${type} is not empty`);
      digests.set(type,createHash('sha256').update(bytes).digest('hex'));
    }
    const manifestFile=downloaded.manifest;
    if(manifestFile){
      const manifest=await readFile(manifestFile.path,'utf8');
      // The zip contains the manifest, so the manifest cannot hold the zip's own digest; json and pdf are the artifacts it vouches for.
      for(const type of ['json','pdf']) if(digests.has(type)) assert.ok(manifest.includes(digests.get(type)),`the manifest holds the SHA-256 of the downloaded ${type}`);
    }
    step('dossier',`generated and downloaded: ${Object.keys(downloaded).join(', ')}`);
    await snap(mp,'dossier');
    // No horizontal scroll at the width of a phone and at the width of a desktop, on the screens this walk used.
    const widths=[];
    for(const width of [390,1280]){
      await mp.setViewportSize({width,height:900});
      for(const id of ['import','exchange','gaps','registers','dossier']){
        await mp.evaluate((target)=>document.getElementById(target)?.scrollIntoView(),id);
        const measured=await mp.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
        if(measured.scroll>measured.client){
          const wide=await mp.evaluate((limit)=>[...document.querySelectorAll('body *')].filter((node)=>{if(node.getBoundingClientRect().right<=limit+1)return false;for(let up=node.parentElement;up&&up!==document.body;up=up.parentElement){if(/auto|scroll|hidden|clip/u.test(getComputedStyle(up).overflowX))return false;}return true;}).slice(0,12).map((node)=>`${node.tagName.toLowerCase()}${node.id?'#'+node.id:''}${node.dataset?.testid?'[testid='+node.dataset.testid+']':''} right=${Math.round(node.getBoundingClientRect().right)} in ${node.closest('section')?.id||'?'}`),measured.client);
          console.error('WIDE_ELEMENTS',JSON.stringify(wide));
        }
        assert.ok(measured.scroll<=measured.client,`no horizontal scroll in #${id} at ${width} px (scrollWidth ${measured.scroll}, clientWidth ${measured.client})`);
        widths.push(`${width}:${id}:${measured.scroll}/${measured.client}`);
      }
    }
    step('width',`no horizontal scroll: ${widths.join(' ')}`);
    // A screen that asks for the same data over and over uses up the read limit of the tenant (the walk met 429 before the workbench kept its `api` function stable between renders).
    const throttled=networkLog.filter((line)=>/ 429$/u.test(line));
    assert.equal(throttled.length,0,`the walk met the rate limit ${throttled.length} time(s): ${throttled.slice(0,5).join(' | ')}`);
    step('rate limit',`${networkLog.length} calls of /v2, none answered 429`);
    await manager.context.close();
    assert.deepEqual(errors,[],'no page error during the walk');
    const reportPath=resolve(walkRoot,'demo-visitor-report.json');
    await writeFile(reportPath,`${JSON.stringify({locale,remote:remote||null,steps,figures:FOUR_RULES},null,2)}\n`,'utf8');
    console.log(`BROWSER_E2E_DEMO_VISITOR_PASS locale=${locale} steps=${steps.length} report=${reportPath}`);
  }finally{
    clearInterval(walkAssessorTimer);
    await browser?.close().catch(()=>{});
    await vite?.close().catch(()=>{});
    if(apiServer)await new Promise((done)=>{apiServer.closeAllConnections?.();apiServer.close(done);});
    for(const [label,target] of [['pool',pool],['authPool',authPool],['maintenancePool',maintenancePool],['workerPool',workerPool]]) if(target)await endPool(target,label,30000);
    await walkAssessor?.stop().catch(()=>{});
    await db?.stop().catch(()=>{});
    await rm(downloadRoot,{recursive:true,force:true}).catch(()=>{});
  }
}
if(process.argv[3]==='demo-visitor'){
  try{await runDemoVisitorWalk();process.exit(0);}
  catch(error){console.error(`BROWSER_E2E_DEMO_VISITOR_FAIL ${error?.stack||error}`);process.exit(1);}
}
const database=await startTestDatabase('browser-e2e');
let pool;
let workerPool;
let assessor;
let assessorTimer;
let apiServer;
let vite;
let browser;
const started=new Date();
try{
  await migrate(database.adminUrl);
  pool=createPool(database.runtimeUrl);
  // Same fix as scripts/validation/e2e-gate.mjs: scan_jobs is granted to openppwr_worker directly
  // (migration 022), not through a SECURITY DEFINER function, and migration 028 revoked the app
  // role's table-wide UPDATE on it — processNextScanJob must run through the worker's own role.
  workerPool=createPool(database.workerUrl);
  const bootstrapSecret=randomUUID();
  // A fresh installation holds no rule: the guide rule package (format 2) is loaded through the API before the journey, as the guide tells a visitor to.
  delete process.env.OPENPPWR_BOOTSTRAP_TEST_FIXTURE_RULE;
  const app=createApp({pool,bootstrapToken:bootstrapSecret,storageRoot});
  assessor=startTestAssessor(database);
  let assessorBusy=false;
  assessorTimer=setInterval(async()=>{if(assessorBusy)return;assessorBusy=true;try{await assessor.tick();}catch(error){console.error('ASSESSOR_TICK_FAILED',error.message);}finally{assessorBusy=false;}},250);
  await new Promise((resolveListen)=>{apiServer=app.listen(0,'127.0.0.1',resolveListen);});
  const apiUrl=`http://127.0.0.1:${apiServer.address().port}`;
  const apiJson=async(path,options={})=>{const response=await fetch(`${apiUrl}${path}`,options);const body=await response.json();return {response,body};};
  const created=await apiJson('/v2/bootstrap',{method:'POST',headers:{'content-type':'application/json','x-openppwr-bootstrap-token':bootstrapSecret},body:'{}'});
  assert.equal(created.response.status,201);
  const {identities}=created.body;
  const guideRule=JSON.parse(await readFile(resolve('docs','examples','demonstration-guide-rule-package.json'),'utf8'));
  const loadedRule=await apiJson('/v2/rule-packages',{method:'POST',headers:{authorization:`Bearer ${identities.tenant_admin.token}`,'content-type':'application/json'},body:JSON.stringify(guideRule)});
  assert.equal(loadedRule.response.status,201,JSON.stringify(loadedRule.body));

  // xfwd mirrors the production web proxy, which forwards X-Forwarded-Host so the API can
  // recognise same-origin browser traffic after the Host header is rewritten to the API.
  vite=await createVitePreview({root:resolve('apps','web'),configFile:resolve('apps','web','vite.config.js'),preview:{host:'127.0.0.1',port:0,strictPort:false,proxy:{'/v2':{target:apiUrl,changeOrigin:true,xfwd:true},'/health':{target:apiUrl,changeOrigin:true,xfwd:true}}}});
  const webUrl=vite.resolvedUrls.local[0];
  browser=await chromium.launch({headless:true,executablePath:edgePath});
  const context=await browser.newContext({acceptDownloads:true,viewport:{width:1440,height:1000}});
  const page=await context.newPage();
  const pageErrors=[];
  page.on('pageerror',(error)=>pageErrors.push(error.message));
  // On a timeout the failure names what the activity panel did show: a bare timeout says nothing about which answer arrived instead.
  const waitActivity=async(text)=>{try{await page.waitForFunction((expected)=>document.querySelector('[data-testid="activity"]')?.textContent.includes(expected),text,{timeout:15000});}catch(error){const shown=await page.evaluate(()=>document.querySelector('[data-testid="activity"]')?.textContent??null);throw new Error(`activity panel did not show ${text}; it shows: ${String(shown).slice(0,1500)}`,{cause:error});}};
  const waitForApi=async(operation,predicate)=>{const deadline=Date.now()+15000;while(Date.now()<deadline){const result=await operation();if(predicate(result))return result;await new Promise((resolveWait)=>setTimeout(resolveWait,100));}throw new Error('Timed out waiting for API state.');};
  // The workbench now requires an explicitly verified session before it enables actions, so the
  // journey signs in the way a real operator does instead of assuming a pasted token works.
  const setCredential=async(value)=>{
    // Email-and-password sign-in is the primary path for users; the token field now lives behind an
    // "advanced" disclosure. This journey drives role switching, which needs the token path, so it
    // opens the disclosure first rather than assuming it is visible.
    await page.evaluate(()=>{const details=document.querySelector('details.advanced-token');if(details)details.open=true;});
    await page.getByTestId('credential').fill(value);
    await page.getByTestId('sign-in-action').click();
    await page.waitForFunction(()=>document.querySelector('[data-testid="sign-in-status"]')?.classList.contains('ok'),null,{timeout:15000});
  };
  await page.goto(`${webUrl}?lang=${locale}`,{waitUntil:'networkidle'});
  assert.equal(await page.title(),'OpenPPWR Community');
  assert.equal(await page.getByTestId('locale').inputValue(),locale);
  const journeyLabels={en:'Import packaging',pl:'Import opakowań',de:'Verpackungen importieren'};
  await page.getByRole('heading',{name:journeyLabels[locale]}).waitFor();
  // This previously waited for `REQUIRES HUMAN DE REGULATORY REVIEW` to become visible, so the German
  // workbench was required by the test suite to display an internal review status to its users. The
  // review gate itself is unchanged and still tracked in the regulatory review record;
  // what changed is that it is no longer published to the interface. The assertion is inverted rather
  // than deleted, because "the marker is absent" is the property that now has to hold.
  assert.equal(await page.getByText('REQUIRES HUMAN').count(),0,'an internal review marker is visible in the workbench');

  // ------------------------------------------------------------------------------------------------
  // The screen before the data.
  //
  // Six empty states are written and translated into three languages, and not one of them had ever been
  // rendered by any automated run. The reason is structural rather than an oversight: every journey in
  // this repository imports the ACME fixture in its first step, so by the time any assertion reaches a
  // panel the panel holds records. The state is therefore reached here — the only moment in the sequence
  // where it is the *natural* state — rather than by deleting rows from a populated tenant, which would
  // assert something no operator ever sees.
  //
  // This is what a self-hosted installation looks like on its first day, and these sentences are the only
  // thing on those screens that names the step which produces the missing records. The tenant
  // administrator is the role that reaches all six: `read`, `dossier:download` and `scan:requeue`
  // together, which no other single role holds.
  const emptyStatesStarted=Date.now();
  await setCredential(identities.tenant_admin.token);
  await page.getByTestId('load-catalog').click();
  await page.locator('#catalog .catalog-counts').waitFor({timeout:20000});
  // The tiles and the table have to agree. A tile reading 0 above a table saying "nothing is stored" is
  // one coherent answer; the truncation defect was the same disagreement in the other direction.
  for(const [index,resource] of CATALOG_RESOURCES.entries()){
    const tile=page.locator('#catalog .catalog-counts button').nth(index);
    assert.equal((await tile.locator('strong').textContent()).trim(),'0',`empty tenant (${locale}): the ${resource} tile does not report an empty catalog`);
  }
  await page.locator('#catalog .catalog-counts button').nth(0).click();
  const emptyStateTexts={};
  const renderEmptyState=async(name,act)=>{
    const state=EMPTY_STATES.find((candidate)=>candidate.name===name);
    if(act)await act();
    emptyStateTexts[name]=await assertEmptyState({page,locale,...state,where:`empty tenant (${locale}) ${name}`});
  };
  await renderEmptyState('catalog');
  await renderEmptyState('requirements',()=>page.getByTestId('load-requirements').click());
  await renderEmptyState('evidence',()=>page.getByTestId('refresh-evidence').click());
  await renderEmptyState('gaps',()=>page.getByTestId('load-gaps').click());
  await renderEmptyState('artifacts',()=>page.getByTestId('load-dossiers').click());
  await renderEmptyState('scanJobs',()=>page.getByTestId('load-scan-jobs').click());
  assert.equal(Object.keys(emptyStateTexts).length,EMPTY_STATES.length,'every empty state the interface can show must have been rendered');
  // Signing out discards every record this phase loaded. Switching credential does not: `clearWorkspace`
  // runs on sign-out alone, so continuing without it would leave the administrator's empty catalog on
  // screen underneath the next role and make the populated assertions below read stale zeros.
  const emptyStatesSeconds=Number(((Date.now()-emptyStatesStarted)/1000).toFixed(3));
  await page.getByTestId('sign-out').click();
  await page.getByTestId('locked-hint').waitFor();

  await setCredential(identities.packaging_editor.token);
  await page.getByTestId('import-key').fill('browser-invalid');
  await page.getByTestId('import-payload').fill(JSON.stringify(createAcmeInvalidImportV2()));
  await page.getByTestId('run-import').click();
  // Version 2 counts the rows with an error: seven (the second of two rows with one id is named, the first is the original), where version 1 counted eight.
  await waitActivity('"rejected": 7');
  await page.getByTestId('import-key').fill('browser-valid');
  await page.getByTestId('import-payload').fill(JSON.stringify(createAcmeValidJsonImportV2()));
  await page.getByTestId('run-import').click();
  // The run counts every row of the file (suppliers, materials, components, packaging, bills of material); the 28 packaging rows are in the preview.
  await waitActivity('"accepted": 90');
  await waitActivity('"packaging": 28');
  await page.getByTestId('import-format').selectOption('text/csv');
  await page.getByTestId('import-key').fill('browser-supplemental');
  await page.getByTestId('import-payload').fill(createAcmeSupplementalCsv());
  await page.getByTestId('run-import').click();
  await waitActivity('"accepted": 4');
  await waitActivity('"packaging": 4');
  await setCredential(identities.evidence_contributor.token);
  await page.getByTestId('load-requirements').click();
  await waitActivity('"items"');
  const requirementsResponse=await apiJson('/v2/evidence-requirements',{headers:{authorization:`Bearer ${identities.evidence_contributor.token}`}});
  const requirements=[...new Map(requirementsResponse.body.items.map((item)=>[item.supplier_id,item])).values()];
  const worker=await createVerifiedContext(pool,identities.worker.token);
  for(const [index,requirement] of requirements.entries()){
    await page.getByTestId('requirement').selectOption(requirement.id);
    await page.getByTestId('evidence-file').setInputFiles({name:`browser-${requirement.supplier_id}.pdf`,mimeType:'application/pdf',buffer:Buffer.from(`%PDF-1.4\nSynthetic browser ${requirement.supplier_id}\n`)});
    await page.getByTestId('upload-evidence').click();
    await waitForApi(()=>apiJson('/v2/evidence',{headers:{authorization:`Bearer ${identities.evidence_contributor.token}`}}),(result)=>result.body.items.length===index+1&&result.body.items.at(-1).scan_status==='pending');
    const processed=await processNextScanJob({pool:workerPool,identity:worker,storageRoot,scanner:new VerdictStubScanner({runtime:'test'})});
    assert.equal(processed.scanStatus,'clean');
  }

  await setCredential(identities.evidence_reviewer.token);
  await page.getByTestId('refresh-evidence').click();
  await waitActivity('"scan_status": "clean"');
  const evidenceResponse=await apiJson('/v2/evidence',{headers:{authorization:`Bearer ${identities.evidence_reviewer.token}`}});
  for(const item of evidenceResponse.body.items){
    await page.getByTestId(`accept-${item.id}`).click();
    await waitActivity('"reviewStatus": "accepted"');
  }

  await setCredential(identities.compliance_manager.token);
  await page.getByTestId('run-assessment').click();
  try{await page.getByTestId('run-outcomes').waitFor({timeout:120000});}catch(error){throw new Error(`the assessment run showed no outcomes; the run panel says: ${(await page.getByTestId('run-status').textContent().catch(()=>null))}`,{cause:error});}
  for(const outcome of ['PASS','FAIL','UNKNOWN','NOT_APPLICABLE']) assert.ok(await page.locator(`[data-outcome="${outcome}"]`).count());
  // The owner field is prefilled with the signed-in identity, which is the fix for a step the browser
  // could not complete: it demanded an identity UUID the interface never displayed. The journey asserts
  // the prefill rather than relying on it, then overwrites it with the same value it always used.
  assert.equal(await page.getByTestId('gap-owner').inputValue(),identities.compliance_manager.id,'the owner field must be prefilled with the signed-in identity');
  await page.getByTestId('gap-owner').fill(identities.compliance_manager.id);
  // What the remediation records is now the operator's, not a constant in App.jsx. The note and the
  // corrected recycled content are stated here for the same reason a user has to state them: they are
  // written to the packaging record, to the audit chain and to the dossier.
  await page.getByTestId('remediation-notes').fill('Supplier confirmed the corrected recycled content.');
  await page.getByTestId('load-gaps').click();
  await waitActivity('"items"');
  // The recycled-content field is offered only when a loaded gap belongs to a rule that reads the stored percentage
  // (OPENPPWR-DEMO-RC here), so it exists after the gaps are loaded and not before. Asserting it, then filling it, keeps the
  // scenario honest: if the field were not offered for this gap the journey would stop here instead of timing out later.
  // On a fresh installation no rule reads a stored percentage, so the field is NOT offered: the correction is made in the materials of the master data.
  assert.equal(await page.getByTestId('remediation-recycled').count(),0,'the recycled-content field is offered only for rules that read a stored percentage');
  const gapResponse=await apiJson('/v2/gaps',{headers:{authorization:`Bearer ${identities.compliance_manager.token}`}});
  const blocking=gapResponse.body.items.filter((gap)=>gap.status!=='closed');
  assert.equal(blocking.length,2);
  // The two findings are closed in the master data: the materials the bills of materials name. A change of data needs a decision per packaging, which needs the compliance manager (a call of the API, not of the screen).
  const materialFix=await apiJson('/v2/imports?kind=master-data&mode=apply',{method:'POST',headers:{authorization:`Bearer ${identities.compliance_manager.token}`,'content-type':'application/json','idempotency-key':`browser-material-fix-${locale}`},body:JSON.stringify({payload:{materials:ACME_GUIDE_MATERIAL_FIXES},decisions:Object.fromEntries(['ACME-PKG-002','ACME-PKG-006'].map((id)=>[id,{conformityMayBeAffected:false,reassessmentRequired:false}]))})});
  assert.equal(materialFix.response.status,200,JSON.stringify(materialFix.body));

  // ------------------------------------------------------------------------------------------------
  // A refused operation, in the reader's language.
  //
  // Failures were asserted only through the JSON in the activity panel — which the server writes, which
  // is identical in every locale, and which is behind a collapsed disclosure. Nothing had ever read the
  // sentence the interface actually puts in front of the user, so no run in Polish or German had
  // established that a refusal is explained in Polish or German rather than in English.
  //
  // Both refusals below are provoked for real, by pressing an enabled control in the ordinary order of
  // the workflow. Neither response is faked: the first is the server rejecting an owner identifier that
  // belongs to no identity, the second is the freeze the product owner met — 409 with two gaps still
  // open, at exactly the point in step 06 where an operator presses it too early.
  const refusals=[];
  const refusalOf=(code)=>REFUSALS.find((candidate)=>candidate.code===code);
  await page.getByTestId('gap-owner').fill('00000000-0000-4000-8000-000000000000');
  await page.getByTestId(`assign-${blocking[0].id}`).click();
  refusals.push(await assertRefusalExplained({page,locale,...refusalOf('GAP_OWNER_INVALID'),where:`step 05 (${locale})`}));
  await page.getByTestId('gap-owner').fill(identities.compliance_manager.id);
  await page.getByTestId('freeze').click();
  refusals.push(await assertRefusalExplained({page,locale,...refusalOf('READY_FOR_REVIEW_BLOCKED'),expectedGapIds:blocking.map((gap)=>gap.id),where:`step 06 (${locale})`}));
  assert.equal(refusals.length,REFUSALS.length,'every refusal this suite declares must have been provoked and read');

  for(const gap of blocking){
    await page.getByTestId(`assign-${gap.id}`).click();
    await waitActivity('"status": "assigned"');
    await page.getByTestId(`remediate-${gap.id}`).click();
    await waitActivity('"status": "remediated"');
    await page.getByTestId(`reassess-${gap.id}`).click();
    await waitActivity('"totalPairs"');
    // One run per tenant: the next reassessment is accepted only after this one has ended.
    const runHeaders={authorization:`Bearer ${identities.compliance_manager.token}`};
    let open=true;
    for(let waited=0;open&&waited<120000;waited+=500){
      const listed=await apiJson('/v2/assessment-runs',{headers:runHeaders});
      assert.equal(listed.response.status,200,JSON.stringify(listed.body));
      open=listed.body.items.some((run)=>['queued','running','verifying'].includes(run.status));
      if(open)await new Promise((done)=>setTimeout(done,500));
    }
    assert.equal(open,false,'the reassessment run did not end');
  }
  // The correction of the materials changed records after their last full assessment: a freeze is refused as stale until the assessment is run again
  // (the assessor of this process executes the job; the run is followed to its end through the API).
  {
    const managerHeaders={authorization:`Bearer ${identities.compliance_manager.token}`,'content-type':'application/json'};
    // A run of the reassessment may still be ending: the route refuses a second run (409 ASSESSMENT_RUN_ACTIVE) until it has ended, so the request is repeated.
    let accepted=null;
    for(let waited=0;waited<=60000;waited+=500){
      accepted=await apiJson('/v2/assessment-runs',{method:'POST',headers:managerHeaders,body:JSON.stringify({kind:'full'})});
      if(accepted.body?.error?.code!=='ASSESSMENT_RUN_ACTIVE')break;
      await new Promise((done)=>setTimeout(done,500));
    }
    assert.equal(accepted.response.status,202,JSON.stringify(accepted.body));
    let state=accepted.body.status;
    for(let waited=0;['queued','running','verifying'].includes(state)&&waited<120000;waited+=500){await new Promise((done)=>setTimeout(done,500));state=(await apiJson(`/v2/assessment-runs/${accepted.body.id}`,{headers:managerHeaders})).body.status;}
    assert.equal(state,'succeeded',`the assessment before the freeze ended as ${state}`);
  }
  await page.getByTestId('freeze').click();
  await page.getByTestId('freeze-done').waitFor({timeout:60000});
  await page.getByTestId('generate').click();
  await waitActivity('"artifactType": "zip"');
  // The role that generated the dossier downloads it first. Downloading only as the auditor is what
  // let a real authorisation gap survive: the generating role was refused its own artifact and no
  // test noticed. Every published format is fetched, not just JSON.
  const fetchArtifact=async(format,filename)=>{
    const downloadPromise=page.waitForEvent('download');
    await page.getByTestId(`download-${format}`).click();
    const download=await downloadPromise;
    const path=resolve(outputRoot,filename);
    await download.saveAs(path);
    return path;
  };
  const downloadPath=await fetchArtifact('json','browser-dossier.json');
  const pdfPath=await fetchArtifact('pdf','browser-dossier.pdf');
  const zipPath=await fetchArtifact('zip','browser-dossier-package.zip');
  const manifestPath=await fetchArtifact('manifest','browser-checksum-manifest.json');
  // The role that ran the review verifies the record behind it. This is the journey a user actually
  // performs, and it returned RESOURCE_NOT_FOUND until the compliance manager was granted
  // audit:verify — on a button the interface had been offering all along.
  await page.getByTestId('verify-audit').click();
  await waitActivity('"valid": true');
  await page.getByTestId('audit-result').waitFor();
  const managerAuditText=await page.getByTestId('audit-result').textContent();
  assert.ok(managerAuditText.trim().length>0,'audit verification must state its result in the interface');
  // The result must be readable prose in the active locale, not a raw payload.
  assert.ok(!managerAuditText.includes('"valid"'),'the audit result must not present raw JSON as the primary state');

  // Signing out ends the session rather than merely forgetting it, and the workbench must return to
  // a usable sign-in state without a page reload.
  await page.getByTestId('sign-out').click();
  await page.getByTestId('locked-hint').waitFor();
  assert.equal(await page.getByTestId('credential').inputValue(),'','signing out must clear the credential from the interface');

  await setCredential(identities.read_only_auditor.token);
  // The auditor did not generate this dossier and signed in after it was produced, so it must be
  // reachable from stored state rather than from the generating session's memory.
  await page.getByTestId('load-dossiers').click();
  await waitActivity('"artifactType": "zip"');
  const auditorDownloadPath=await fetchArtifact('json','browser-dossier-auditor.json');
  await page.getByTestId('verify-audit').click();
  await waitActivity('"valid": true');
  // A read-only auditor may verify but must not be invited to freeze or generate.
  assert.equal(await page.getByTestId('freeze').isDisabled(),true,'an auditor must not be offered the freeze action');
  assert.equal(await page.getByTestId('generate').isDisabled(),true,'an auditor must not be offered dossier generation');
  // Captured here rather than at the end of the run. The Polish and German review packs cite this image
  // as the reference view of the finished workflow, and the section below deliberately loads a
  // hundred-row table on top of it; the reviewer's screenshot must keep showing what it always showed.
  const screenshotPath=resolve(outputRoot,'base-locale-reference.png');
  await page.screenshot({path:screenshotPath,fullPage:true});

  // ------------------------------------------------------------------------------------------------
  // Every step's populated state, rendered and read in this locale.
  //
  // Everything above this line drives the workflow and then reads the JSON in the activity panel. That
  // is why eleven user-facing defects survived a gate that passed 26 of 26: the payload was right in
  // every case. What was wrong was the screen — English headers and raw database enum values in Polish
  // and German, a table silently holding 100 of 480 rows, a destructive button offered to a role that
  // could not press it. This section renders the screens instead, and asserts what a reader would see.
  //
  // The catalog table is the centre of it. Nothing in this repository had ever rendered it: `browser-e2e`
  // never clicked `load-catalog`, and `ui-states-check` deliberately asserted only the state *before* the
  // load. Step 02 of the reference workflow had no browser coverage at all, in any locale.
  const screensStarted=Date.now();
  const auditorHeaders={authorization:`Bearer ${identities.read_only_auditor.token}`,'accept-language':locale};
  // The demonstration reset is destructive, and this deployment has no demonstration sign-in, so the
  // endpoint behind the control would refuse every caller. A control that cannot succeed is not offered.
  assert.equal(await page.getByTestId('reset-environment').count(),0,'a deployment without demonstration reset must not show the destructive reset control');
  const summary=(await apiJson('/v2/catalog/summary',{headers:auditorHeaders})).body;
  await page.getByTestId('load-catalog').click();
  await page.locator('#catalog .catalog-counts').waitFor({timeout:20000});
  const catalogPages={};
  for(const [index,resource] of CATALOG_RESOURCES.entries()){
    const tile=page.locator('#catalog .catalog-counts button').nth(index);
    assertLocaleOwnsText({locale,key:resource,text:(await tile.locator('small').textContent()).trim(),where:`step 02 (${locale}) ${resource} tile`});
    assert.equal((await tile.locator('strong').textContent()).trim(),String(summary[resource]),`step 02 (${locale}): the ${resource} tile does not show the stored count`);
    await tile.click();
    const columns=CATALOG_COLUMNS[resource];
    const page1=(await apiJson(`/v2/catalog/${resource}?limit=100`,{headers:auditorHeaders})).body;
    catalogPages[resource]=page1.items.length;
    await waitForTableShape(page,'catalog',columns,page1.items.length,CATALOG_EXTRA_HEADERS[resource]);
    await assertTable({page,locale,section:'catalog',columns,extraHeaders:CATALOG_EXTRA_HEADERS[resource],where:`step 02 catalog·${resource} (${locale})`,expectedRows:page1.items});
    await assertCountLine({page,locale,name:'catalog',shown:page1.items.length,total:summary[resource],hasMore:Boolean(page1.nextCursor),where:`step 02 catalog·${resource} (${locale})`});
  }

  // Steps 03 and 05 were driven by the journey above and never read. The evidence table carries three
  // closed-enum columns — scan status, review status and version currency — and the gap table two more.
  await page.getByTestId('refresh-evidence').click();
  const auditorEvidence=(await apiJson('/v2/evidence',{headers:auditorHeaders})).body.items;
  await waitForTableShape(page,'evidence',EVIDENCE_COLUMNS,auditorEvidence.length);
  await assertTable({page,locale,section:'evidence',columns:EVIDENCE_COLUMNS,where:`step 03 evidence (${locale})`,expectedRows:auditorEvidence});
  await page.getByTestId('load-gaps').click();
  const auditorGaps=(await apiJson('/v2/gaps?limit=100',{headers:auditorHeaders})).body;
  await waitForTableShape(page,'gaps',GAP_COLUMNS,auditorGaps.items.length,GAP_EXTRA_HEADERS);
  await assertTable({page,locale,section:'gaps',columns:GAP_COLUMNS,extraHeaders:GAP_EXTRA_HEADERS,where:`step 05 gaps (${locale})`,expectedRows:auditorGaps.items});
  // No total is known for gaps — the route reports `hasMore` and no count — so the line states what is
  // shown rather than inventing a denominator.
  await assertCountLine({page,locale,name:'gaps',shown:auditorGaps.items.length,total:undefined,hasMore:Boolean(auditorGaps.nextCursor),where:`step 05 gaps (${locale})`});

  // The scan queue is the documented day-30 operator remedy and is reachable by one role only. No
  // browser run had ever rendered it either, in any locale.
  await setCredential(identities.tenant_admin.token);
  const adminHeaders={authorization:`Bearer ${identities.tenant_admin.token}`,'accept-language':locale};
  const scanJobs=(await apiJson('/v2/scan-jobs',{headers:adminHeaders})).body.items
    .map((job)=>({evidence_id:job.evidenceId,status:job.status,attempts:job.attempts,last_error_code:job.lastErrorCode}));
  assert.ok(scanJobs.length>0,'the scan queue must hold the jobs this journey produced');
  await page.getByTestId('load-scan-jobs').click();
  await waitForTableShape(page,'scan-queue',SCAN_JOB_COLUMNS,scanJobs.length);
  await assertTable({page,locale,section:'scan-queue',columns:SCAN_JOB_COLUMNS,where:`scan queue (${locale})`,expectedRows:scanJobs});

  // ------------------------------------------------------------------------------------------------
  // The one role whose view is narrowed, on screen.
  //
  // `supplier_user` had never rendered a single screen in any browser test, in any locale. It is the only
  // role in this product that sees a *subset* rather than a different set of buttons — its `read-own`
  // grant is a narrowing of `read` — which makes it the role where a scoping defect costs the most: a
  // supplier reading another supplier's evidence. The API side of that boundary was closed in July after
  // `/v2/gaps` and `/v2/assessments` were found returning the whole tenant to a supplier; what was still
  // missing is the screen, and a screen that shows too much renders exactly as well as one that does not.
  //
  // So the assertions below are about what the screen withholds, not about whether it appeared. Signing
  // out first is not ceremony: `clearWorkspace` runs on sign-out alone, so entering this role by swapping
  // the credential would leave the administrator's scan queue and the auditor's tables on screen and
  // every "the supplier sees only its own" assertion would be reading the previous role's data.
  const supplierStarted=Date.now();
  await page.getByTestId('sign-out').click();
  await page.getByTestId('locked-hint').waitFor();
  await setCredential(identities.supplier_user.token);
  const supplierId=identities.supplier_user.supplierId;
  assert.ok(supplierId,'the supplier identity must carry the supplier it is scoped to');
  const supplierHeaders={authorization:`Bearer ${identities.supplier_user.token}`,'accept-language':locale};
  // The scan queue is infrastructure state behind `scan:requeue`. A supplier holds none of it, so the
  // section is absent rather than disabled — there is nothing in it this role could ever act on.
  assert.equal(await page.locator('#scan-queue').count(),0,`supplier user (${locale}): the scan queue section is offered to a role that cannot read it`);
  // The catalog is `read` outright, which a supplier does not hold. The control is disabled and says so,
  // and the endpoint behind it refuses the same caller — so the greyed-out button is a statement about
  // the boundary rather than the boundary itself.
  const supplierCatalogLock=await assertDisabledControlExplained({page,locale,testid:'load-catalog',where:`supplier user (${locale})`});
  assert.equal((await apiJson('/v2/catalog/packaging',{headers:supplierHeaders})).response.status,404,'the catalog must refuse a supplier at the endpoint, not only in the interface');

  const ownRequirements=(await apiJson('/v2/evidence-requirements',{headers:supplierHeaders})).body.items;
  const allRequirements=(await apiJson('/v2/evidence-requirements',{headers:auditorHeaders})).body.items;
  // What this supplier is entitled to is decided from the tenant-wide list, by the supplier each record
  // names — not from the supplier-scoped endpoint, which is the thing under test. Taking the expectation
  // from the route being checked lets a route that stopped scoping define its own correctness: the run
  // that proved this necessary reported "the narrowing is not under test" instead of naming the sixteen
  // other suppliers' requirements it had just put on the screen.
  const permittedRequirements=allRequirements.filter((item)=>item.supplier_id===supplierId);
  assert.ok(permittedRequirements.length>0,`supplier user (${locale}): this supplier has no requirements of its own, so nothing about its scope can be read from this screen`);
  await page.getByTestId('load-requirements').click();
  await page.waitForFunction((count)=>document.querySelectorAll('[data-testid="requirement"] option').length===count,ownRequirements.length,{timeout:20000});
  const requirementOptions=await page.getByTestId('requirement').locator('option').evaluateAll((nodes)=>nodes.map((node)=>({value:node.value,text:node.textContent.trim()})));
  const requirementScope=assertNarrowedView({shown:requirementOptions.map((option)=>option.value),permitted:permittedRequirements.map((item)=>item.id),
    all:allRequirements.map((item)=>item.id),label:'evidence requirement',where:`supplier user (${locale})`});
  // Each option is read by a human before they attach a document to it, so it must also *say* whose
  // requirement it is rather than merely happening to be the right row.
  for(const option of requirementOptions){
    assert.ok(option.text.endsWith(`· ${supplierId}`),`supplier user (${locale}): the requirement "${option.text}" does not name this supplier`);
  }

  const ownEvidence=(await apiJson('/v2/evidence',{headers:supplierHeaders})).body.items;
  const allEvidence=(await apiJson('/v2/evidence',{headers:auditorHeaders})).body.items;
  await page.getByTestId('refresh-evidence').click();
  await waitForTableShape(page,'evidence',EVIDENCE_COLUMNS,ownEvidence.length);
  // The narrowed table is still a table a Polish or German supplier reads: same localized headers, same
  // localized scan and review badges. A scoped screen is not an excuse for an unlocalized one.
  const supplierEvidenceTable=await assertTable({page,locale,section:'evidence',columns:EVIDENCE_COLUMNS,where:`supplier user evidence (${locale})`,expectedRows:ownEvidence});
  const evidenceScope=assertNarrowedView({shown:supplierEvidenceTable.rows.map((cells)=>cells[0].text),permitted:[supplierId],
    all:allEvidence.map((item)=>item.supplier_id),label:'evidence',where:`supplier user (${locale})`});
  // What the supplier may *do* with its own document, on its own row. `evidence:download-own` is held and
  // `evidence:review` is not, so the row offers the document itself and no verdict on it. The download
  // control is asserted present as well as the review controls absent: a row that offered nothing at all
  // would satisfy "no review control" while telling the supplier its own upload is unreadable.
  for(const item of ownEvidence){
    assert.equal(await page.getByTestId(`view-${item.id}`).count(),1,`supplier user (${locale}): the supplier's own evidence row does not offer the document it uploaded`);
    for(const action of ['accept','reject']){
      assert.equal(await page.getByTestId(`${action}-${item.id}`).count(),0,`supplier user (${locale}): an evidence row offers "${action}" to a role that does not hold evidence:review`);
    }
  }

  // "Own" for a gap is the packaging this supplier has an evidence requirement for — the same definition
  // the requirement and evidence routes use, which is what makes it one boundary rather than three.
  //
  // In this fixture the two gaps the assessment produces both belong to ACME-SUP-002: the only packaging
  // records that fail the recycled-content rule are that supplier's. So the correct screen for
  // ACME-SUP-001 holds no rows — and that is the interesting case, not a weaker one. Until 2026-07-30
  // `/v2/gaps` answered a supplier with the whole tenant, so the defect this asserts against is precisely
  // a table appearing here with somebody else's gaps in it. It is asserted as a *withholding*: the gaps
  // exist, they are on the auditor's screen, and this role is told there are none of its own.
  const ownPackaging=new Set(permittedRequirements.map((item)=>item.packaging_id));
  const foreignGaps=auditorGaps.items.filter((gap)=>!ownPackaging.has(gap.packagingId));
  assert.ok(foreignGaps.length>0,`supplier user (${locale}): every gap in this tenant belongs to this supplier, so a screen that withheld nothing would pass. The gap narrowing is not under test.`);
  const ownGaps=(await apiJson('/v2/gaps?limit=100',{headers:supplierHeaders})).body.items;
  await page.getByTestId('load-gaps').click();
  let gapScope;
  if(ownGaps.length===0){
    await assertEmptyState({page,locale,...EMPTY_STATES.find((state)=>state.name==='gaps'),where:`supplier user gaps (${locale})`});
    gapScope={shown:0,withheld:foreignGaps.length,statedAs:'empty'};
  }else{
    await waitForTableShape(page,'gaps',GAP_COLUMNS,ownGaps.length,GAP_EXTRA_HEADERS);
    const supplierGapTable=await assertTable({page,locale,section:'gaps',columns:GAP_COLUMNS,extraHeaders:GAP_EXTRA_HEADERS,where:`supplier user gaps (${locale})`,expectedRows:ownGaps});
    gapScope={...assertNarrowedView({shown:supplierGapTable.rows.map((cells)=>cells[0].text),permitted:[...ownPackaging],
      all:auditorGaps.items.map((gap)=>gap.packagingId),label:'gap',where:`supplier user (${locale})`}),statedAs:'table'};
  }
  // A gap a supplier can see is not a gap a supplier may resolve, and a gap it cannot see must offer it
  // nothing at all. Every gap in the tenant is checked, not only the ones in scope.
  for(const gap of auditorGaps.items){
    for(const action of ['assign','remediate','reassess']){
      assert.equal(await page.getByTestId(`${action}-${gap.id}`).count(),0,`supplier user (${locale}): a gap row offers "${action}" to a role that does not hold gap:manage`);
    }
  }
  const supplierSeconds=Number(((Date.now()-supplierStarted)/1000).toFixed(3));
  const supplierScreenshotPath=resolve(outputRoot,'supplier-user-evidence.png');
  await page.locator('#evidence').screenshot({path:supplierScreenshotPath});
  await page.getByTestId('sign-out').click();
  await page.getByTestId('locked-hint').waitFor();

  // ------------------------------------------------------------------------------------------------
  // A list longer than one page.
  //
  // The ACME catalog is 32 packaging records, which fits in a page and therefore proves nothing about the
  // defect: a tenant with 480 records read "Packaging 480" over a table of 100, with no statement of the
  // difference and no way to reach row 101. The rows are imported through the interface, by the role that
  // imports packaging, so the state under test is reached the way a user reaches it.
  await setCredential(identities.packaging_editor.token);
  const editorHeaders={authorization:`Bearer ${identities.packaging_editor.token}`,'accept-language':locale};
  const componentIds=(await apiJson('/v2/catalog/components?limit=100',{headers:editorHeaders})).body.items.map((row)=>row.id);
  const supplierIds=(await apiJson('/v2/catalog/suppliers?limit=100',{headers:editorHeaders})).body.items.map((row)=>row.id);
  const bulkRows=80;
  const packagingTypes=['sales','grouped','transport','ecommerce','reusable'];
  const countries=['DE','PL','FR','CZ'];
  const bulkCsv=[
    'id,name,packagingType,country,supplierId,recycledContentPct,bomId,bomVersion,componentIds',
    ...Array.from({length:bulkRows},(_ignored,index)=>{
      const serial=String(index+1).padStart(3,'0');
      return [`E2E-BULK-PKG-${serial}`,`Synthetic bulk packaging ${serial}`,packagingTypes[index%packagingTypes.length],
        countries[index%countries.length],supplierIds[index%supplierIds.length],'40',`E2E-BULK-BOM-${serial}`,'1',
        componentIds[index%componentIds.length]].join(',');
    }),
  ].join('\n');
  await page.getByTestId('import-format').selectOption('text/csv');
  await page.getByTestId('import-key').fill('browser-bulk');
  await page.getByTestId('import-payload').fill(bulkCsv);
  await page.getByTestId('run-import').click();
  await waitActivity(`"accepted": ${bulkRows}`);
  const totalPackaging=summary.packaging+bulkRows;
  await page.getByTestId('load-catalog').click();
  await waitActivity(`"packaging": ${totalPackaging}`);
  await page.locator('#catalog .catalog-counts button').nth(0).click();
  await waitForTableShape(page,'catalog',CATALOG_COLUMNS.packaging,100,CATALOG_EXTRA_HEADERS.packaging);
  const truncated=(await apiJson('/v2/catalog/packaging?limit=100',{headers:editorHeaders})).body;
  assert.equal(Boolean(truncated.nextCursor),true,'the fixture must actually exceed one page, or the truncation state is not under test');
  await assertTable({page,locale,section:'catalog',columns:CATALOG_COLUMNS.packaging,extraHeaders:CATALOG_EXTRA_HEADERS.packaging,where:`step 02 catalog·packaging truncated (${locale})`,expectedRows:truncated.items});
  await assertCountLine({page,locale,name:'catalog',shown:100,total:totalPackaging,hasMore:true,where:`step 02 catalog·packaging truncated (${locale})`});
  // And the way to the rest actually reaches the rest, rather than re-reading the first page.
  await page.getByTestId('catalog-load-more').click();
  await waitForTableShape(page,'catalog',CATALOG_COLUMNS.packaging,totalPackaging,CATALOG_EXTRA_HEADERS.packaging);
  await assertCountLine({page,locale,name:'catalog',shown:totalPackaging,total:totalPackaging,hasMore:false,where:`step 02 catalog·packaging complete (${locale})`});

  // ------------------------------------------------------------------------------------------------
  // A disabled control states why it is disabled.
  //
  // The packaging editor holds `packaging:write` and `read` and nothing else, so four of the workflow's
  // controls are locked for this role. A greyed-out button with no reason is indistinguishable from a
  // broken one — which is how "Generate dossier" was reported as broken by someone whose role held the
  // permission and was simply waiting on the freeze in step 06.
  const disabledReasons=[];
  for(const testid of ['run-assessment','upload-evidence','freeze','generate']){
    disabledReasons.push(await assertDisabledControlExplained({page,locale,testid,where:`packaging editor (${locale})`}));
  }
  const screensSeconds=Number(((Date.now()-screensStarted)/1000).toFixed(3));
  // The evidence a Polish or German reviewer actually needs for step 02: the catalog table itself, in
  // their language, complete. No image of it existed before, because nothing had ever rendered it.
  const catalogScreenshotPath=resolve(outputRoot,'catalog-packaging.png');
  await page.locator('#catalog').screenshot({path:catalogScreenshotPath});

  // ------------------------------------------------------------------------------------------------
  // The operator registers, driven the way a person drives them.
  //
  // Twenty-two registers had API routes and no screen, so a user without an API client could not enter the data
  // the duty rules ask for. This journey records an entry in five of them (operator with a role, market, importer
  // verification, corrective measure with its authority notification, change log), corrects one entry, shows the
  // screen of a role that may only read, and provokes a refusal to read it in the language of the screen.
  const registersStarted=Date.now();
  await page.getByTestId('sign-out').click();
  await page.getByTestId('locked-hint').waitFor();
  await setCredential(identities.tenant_admin.token);
  const registerCatalog=(await import('../../apps/web/src/i18n.js')).catalogs[locale];
  const fillIn=async(registerId,name,value)=>{
    const field=page.locator(`#${registerId}-${name}`);
    const tag=await field.evaluate((element)=>element.tagName);
    if(tag==='SELECT')await field.selectOption(value);else await field.fill(value);
  };
  const chooseRegister=async(registerId)=>{await page.getByTestId('reg-register').selectOption(registerId);await page.getByTestId(`reg-form-${registerId}`).waitFor({timeout:15000});};
  const recordEntry=async(registerId,values)=>{
    for(const [name,value] of Object.entries(values))await fillIn(registerId,name,value);
    await page.getByTestId(`reg-save-${registerId}`).click();
    const outcome=await Promise.race([
      page.getByTestId('reg-recorded').waitFor({timeout:15000}).then(()=>'recorded'),
      page.getByTestId('reg-problem').waitFor({timeout:15000}).then(()=>'refused'),
    ]);
    assert.equal(outcome,'recorded',`registers (${locale}) ${registerId}: ${outcome==='refused'?await page.getByTestId('reg-problem').textContent():'nothing happened'}`);
  };
  const waitRows=async(registerId,count)=>page.waitForFunction(({id,expected})=>document.querySelectorAll(`[data-testid="reg-rows-${id}"] tbody tr`).length===expected,{id:registerId,expected:count},{timeout:15000});
  const adminHeaders2={authorization:`Bearer ${identities.tenant_admin.token}`,'accept-language':locale};
  const registerPackagingId=(await apiJson('/v2/catalog/packaging?limit=1',{headers:adminHeaders2})).body.items[0].id;
  await page.locator('#registers').scrollIntoViewIfNeeded();
  // The packaging chooser is filled from the catalog once the session is verified.
  await page.waitForFunction((id)=>[...document.querySelectorAll('#reg-packaging option')].some((option)=>option.value===id)||!document.querySelector('#reg-packaging'),registerPackagingId,{timeout:15000}).catch(()=>{});

  // 1. An operator, then its role.
  await chooseRegister('operators');
  await recordEntry('operators',{legalName:'ACME Packaging GmbH','address-line':'Musterstrasse 1','address-postalCode':'10115','address-city':'Berlin','address-countryCode':'DE'});
  await waitRows('operators',1);
  await chooseRegister('operator-roles');
  await page.getByTestId('reg-operator').selectOption({index:1});
  await recordEntry('operator-roles',{role:'importer'});
  await waitRows('operator-roles',1);
  const operatorsApi=(await apiJson('/v2/economic-operators',{headers:adminHeaders2})).body.items;
  assert.equal(operatorsApi.length,1);
  assert.deepEqual(operatorsApi[0].roles,['importer'],'the role recorded on the screen is the role the API holds');
  const operatorId=operatorsApi[0].id;

  // 2. A market, then a correction of that entry: a new entry that names the one it replaces.
  await chooseRegister('markets');
  await page.getByTestId('reg-packaging').selectOption(registerPackagingId);
  await page.getByTestId('reg-empty').waitFor();
  await recordEntry('markets',{countryCode:'DE',marketRole:'first_market',firstMadeAvailableOn:'2026-11-01'});
  await waitRows('markets',1);
  await page.locator('[data-testid^="reg-correct-"]').first().click();
  await page.getByTestId('reg-correcting').waitFor();
  assert.equal(await page.locator('#markets-countryCode').inputValue(),'DE','a correction starts from the entry it replaces');
  await recordEntry('markets',{withdrawnOn:'2026-12-10'});
  await waitRows('markets',2);
  assert.equal(await page.locator('[data-testid="reg-rows-markets"] tr[data-currency="superseded"]').count(),1,'the replaced entry stays and reads as replaced');
  const marketsApi=(await apiJson(`/v2/packaging/${registerPackagingId}/markets`,{headers:adminHeaders2})).body.items;
  assert.equal(marketsApi.length,2);
  assert.equal(marketsApi.filter((row)=>row.supersedesId).length,1,'exactly one entry names the one it replaces');
  assert.equal(await page.locator('[data-testid="reg-rows-markets"]').getByText(/^(Edit|Delete|Edytuj|Usuń|Bearbeiten|Löschen)$/u).count(),0,'no edit or delete control');

  // 3. An importer verification.
  await chooseRegister('operator-verifications');
  await page.getByTestId('reg-empty').waitFor();
  await recordEntry('operator-verifications',{operatorId,operatorRole:'importer',verificationKind:'art_18_2_a_assessment_and_documentation',verifiedOn:'2026-12-01',outcome:'confirmed'});
  await waitRows('operator-verifications',1);

  // 4. A corrective measure and the notification of an authority about it.
  await chooseRegister('corrective-measures');
  await recordEntry('corrective-measures',{nonconformityDescription:'ACME sample label lacks the batch number.',nonconformityIdentifiedOn:'2026-11-20',measureKind:'bring_into_conformity'});
  await waitRows('corrective-measures',1);
  await page.locator('[data-testid^="reg-open-measure-notifications-"]').first().click();
  await page.getByTestId('reg-form-measure-notifications').waitFor();
  await recordEntry('measure-notifications',{authorityMemberState:'DE',notifiedOn:'2026-11-25',informedOfNonCompliance:'true',informedOfMeasures:'true'});
  await waitRows('measure-notifications',1);

  // 5. A change-log entry, both findings stated.
  await chooseRegister('change-log');
  // The correction of the materials above may have written its own entries into this log: the entry recorded here must be one more than what is on the screen.
  await page.waitForTimeout(500);
  const changeLogBefore=await page.locator('[data-testid="reg-rows-change-log"] tbody tr').count();
  await recordEntry('change-log',{changedAt:'2026-12-02',changeKind:'design',changeDescription:'ACME lid geometry changed.',conformityMayBeAffected:'false',reassessmentRequired:'false'});
  await waitRows('change-log',changeLogBefore+1);

  // 6. Migrations 057 to 061. A format class and the derogation of a Member State: only the features of the chosen row are
  //    on the screen, the computed effect is read back and never typed. Then an assessment of substances of concern with
  //    the substance it names, and the single-use beverage bottle fact, which is a PATCH.
  await chooseRegister('format-classifications');
  await fillIn('format-classifications','formatClass','annex_v_6_very_lightweight_carrier_bag');
  assert.equal(await page.locator('#format-classifications-wallThicknessMicrons').count(),1,`registers (${locale}): the features of the chosen row are asked for`);
  assert.equal(await page.locator('#format-classifications-groupedForConveniencePurchase').count(),0,`registers (${locale}): a feature of another row is not asked for`);
  await recordEntry('format-classifications',{statedOn:'2026-12-03',wallThicknessMicrons:'15',requiredForHygiene:'true'});
  await waitRows('format-classifications',1);
  const classesApi=(await apiJson(`/v2/packaging/${registerPackagingId}/format-classifications`,{headers:adminHeaders2})).body.items;
  assert.equal(classesApi.length,1);
  assert.equal(classesApi[0].wallThicknessMicrons,15);
  assert.equal(classesApi[0].requiredForHygiene,true);
  assert.equal(classesApi[0].groupedForConveniencePurchase,null,'a feature of another row stays unestablished');
  await chooseRegister('format-derogations');
  await recordEntry('format-derogations',{countryCode:'DE',derogationKind:'art_25_4_micro_enterprise_allowance',annexVRow:'3',microEnterpriseOperatorId:operatorId,technicallyInfeasibleToAvoid:'true',inForceFrom:'2026-12-01'});
  await waitRows('format-derogations',1);
  const derogationsApi=(await apiJson(`/v2/packaging/${registerPackagingId}/format-derogations`,{headers:adminHeaders2})).body.items;
  assert.equal(derogationsApi.length,1);
  assert.equal(derogationsApi[0].derogationEffect,'placing_on_market_permitted');
  assert.equal(derogationsApi[0].annexVRow,3);
  assert.ok((await page.locator('[data-testid="reg-rows-format-derogations"]').textContent()).includes(registerCatalog.rv_placing_on_market_permitted),`registers (${locale}): the computed effect is shown in the language of the screen`);
  await chooseRegister('substances-assessments');
  await recordEntry('substances-assessments',{assessedOn:'2026-12-03',outcome:'substances_identified'});
  await waitRows('substances-assessments',1);
  await page.locator('[data-testid^="reg-open-substance-entries-"]').first().click();
  await page.getByTestId('reg-form-substance-entries').waitFor();
  await recordEntry('substance-entries',{substanceName:'ACME test substance',casNumber:'50-00-0',concentrationValue:'12',concentrationUnit:'mg/kg'});
  await waitRows('substance-entries',1);
  const assessmentsApi=(await apiJson(`/v2/packaging/${registerPackagingId}/substances-assessments`,{headers:adminHeaders2})).body.items;
  assert.equal(assessmentsApi.length,1);
  assert.equal(assessmentsApi[0].substances.length,1,'the substance named on the screen is on the assessment');
  assert.equal(assessmentsApi[0].substances[0].concentrationValue,12);
  await chooseRegister('beverage-bottle-fact');
  await recordEntry('beverage-bottle-fact',{singleUseBeverageBottle:'true'});
  assert.equal((await apiJson(`/v2/packaging/${registerPackagingId}/beverage-bottle-fact`,{headers:adminHeaders2})).body.singleUseBeverageBottle,true);

  // A refusal is explained at the form in the language of the screen, with the server's English left out.
  await chooseRegister('markets');
  await page.getByTestId('reg-packaging').selectOption(registerPackagingId);
  await fillIn('markets','countryCode','FR');
  await fillIn('markets','firstMadeAvailableOn','2999-01-01');
  await page.getByTestId('reg-save-markets').click();
  await page.getByTestId('reg-problem').waitFor({timeout:15000});
  const refusedText=(await page.getByTestId('reg-problem').textContent()).replace(/\s+/gu,' ');
  const expectedRefusal=registerCatalog.regErrDate.replace('{field}',registerCatalog.rf_firstMadeAvailableOn);
  assert.ok(refusedText.includes(registerCatalog.regErrTitle),`registers (${locale}): the refusal has a title in the language of the screen: ${refusedText}`);
  assert.ok(refusedText.includes(expectedRefusal),`registers (${locale}): the refusal is explained in the language of the screen: ${refusedText}`);
  assert.equal(await page.getByTestId('reg-problem').getAttribute('role'),'alert');
  assert.equal((await apiJson(`/v2/packaging/${registerPackagingId}/markets`,{headers:adminHeaders2})).body.items.length,2,'the refused entry was not recorded');

  // The role that may only read sees the entries and no way to record one.
  await page.getByTestId('sign-out').click();
  await page.getByTestId('locked-hint').waitFor();
  await setCredential(identities.read_only_auditor.token);
  await chooseRegisterReadOnly(page,'markets',registerPackagingId);
  assert.equal(await page.getByTestId('reg-save-markets').count(),0,`registers (${locale}): a read-only role is offered a save button`);
  assert.equal(await page.locator('[data-testid^="reg-correct-"]').count(),0,`registers (${locale}): a read-only role is offered a correction`);
  await page.getByTestId('reg-read-only').waitFor();
  await waitRows('markets',2);
  const registersSeconds=Number(((Date.now()-registersStarted)/1000).toFixed(3));
  const registersScreenshotPath=resolve(outputRoot,'registers.png');
  await page.locator('#registers').screenshot({path:registersScreenshotPath});

  assert.deepEqual(pageErrors,[]);
  const dossier=JSON.parse(await (await import('node:fs/promises')).readFile(downloadPath,'utf8'));
  assert.equal(dossier.locale,locale);
  const report={status:'PASS',locale,durationSeconds:Number(((new Date()-started)/1000).toFixed(3)),packaging:32,requirements:requirements.length,evidence:evidenceResponse.body.items.length,outcomes:{PASS:20,FAIL:1,UNKNOWN:1,NOT_APPLICABLE:10},gapsRemediated:blocking.length,downloadPath,pdfPath,zipPath,manifestPath,auditorDownloadPath,downloadRoles:['compliance_manager','read_only_auditor'],auditVerifiedBy:['compliance_manager','read_only_auditor'],signedOut:true,screenshotPath,dossierLocale:dossier.locale,
    // What was rendered and read, rather than only driven. `screensSeconds` is the cost of it.
    screens:{secondsSpent:screensSeconds,catalogRowsRendered:catalogPages,catalogResources:CATALOG_RESOURCES.length,
      evidenceRowsRendered:auditorEvidence.length,gapRowsRendered:auditorGaps.items.length,scanJobRowsRendered:scanJobs.length,
      truncation:{resource:'packaging',total:totalPackaging,firstPage:100,reachedTotal:totalPackaging},
      disabledControlsExplained:disabledReasons,catalogScreenshotPath},
    registers:{secondsSpent:registersSeconds,recorded:['operators','operator-roles','markets','operator-verifications','corrective-measures','measure-notifications','change-log','format-classifications','format-derogations','substances-assessments','substance-entries','beverage-bottle-fact'],corrected:'markets',refusalShown:expectedRefusal,readOnlyOffersNoSave:true,screenshotPath:registersScreenshotPath},
    // The three states that had no browser coverage in any locale until now: the screen before the data,
    // the screen of a refused operation, and the screen of the only role with a narrowed view.
    emptyStates:{secondsSpent:emptyStatesSeconds,rendered:emptyStateTexts},
    refusals:{provoked:refusals.map((refusal)=>refusal.code),messages:Object.fromEntries(refusals.map((refusal)=>[refusal.code,refusal.text]))},
    supplierUser:{secondsSpent:supplierSeconds,supplierId,catalogLock:supplierCatalogLock,scanQueueOffered:false,
      requirements:requirementScope,evidence:evidenceScope,gaps:gapScope,screenshotPath:supplierScreenshotPath},};
  const reportPath=resolve(outputRoot,'browser-e2e-report.json');
  await writeFile(reportPath,`${JSON.stringify(report,null,2)}\n`,'utf8');
  console.log(`BROWSER_E2E_PASS locale=${locale} report=${reportPath}`);
}finally{
  // Teardown must be bounded and complete. This journey used to print PASS and then hang forever:
  // closing vite.httpServer stops the HTTP listener but leaves Vite's own services running, and the
  // esbuild child process it owns kept the Node event loop alive with no socket and no output. The
  // gate therefore stalled after the last locale passed, with nothing to show why.
  //
  // vite.close() is Vite's own teardown and stops those services. Every step is also bounded, so a
  // single stuck resource degrades to a reported warning instead of an invisible stall.
  const teardown=async(label,operation,ms=30000)=>{
    let timer;
    try{
      await Promise.race([
        Promise.resolve().then(operation),
        new Promise((_ignored,reject)=>{timer=setTimeout(()=>reject(new Error(`teardown timed out after ${ms}ms`)),ms);}),
      ]);
    }catch(error){
      console.error(`TEARDOWN_WARNING step=${label} reason=${error.message}`);
    }finally{clearTimeout(timer);}
  };
  clearInterval(assessorTimer);
  await teardown('assessor',()=>assessor?.stop());
  await teardown('browser',()=>browser?.close());
  await teardown('vite',()=>vite?.close());
  await teardown('api',()=>apiServer&&new Promise((resolveClose)=>{apiServer.closeAllConnections?.();apiServer.close(resolveClose);}));
  // Not `teardown(...)` for these two. Bounding `pool.end()` with Promise.race makes the await return;
  // it does not close the sockets, so the process is left with live handles and still cannot exit —
  // a warning followed by the same silent stall. endPool() destroys what the deadline gave up on.
  await endPool(pool,'pool',30000);
  await endPool(workerPool,'workerPool',30000);
  await teardown('database',()=>database.stop());
}
