import { ManifestAnchor } from './ManifestAnchor.jsx';
import { importRequest } from './exchange-logic.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ResultsNotice } from './ResultsNotice.jsx';
import { fill } from './v2-copy.js';
import { settleAction } from './stale-view-logic.js';
import { summarizeRules } from './results-notice.js';
import { columnLabel, describeError, enumLabel, normalizeLocale, SUPPORTED_LOCALES, translate } from './i18n.js';
import { appendPage, countLine, nextCursorOf, pagePath, SELECT_PAGE_SIZE } from './paging.js';
import { AssessmentRunPanel, FreezeRunPanel } from './RunsPanel.jsx';
import { IgnoredNote, SubjectFilters } from './SubjectFilters.jsx';
import { ImpactPanel, ViewsPanel } from './ComputedViews.jsx';
import { EMPTY_SUBJECT_FILTER, subjectQuery } from './subject-logic.js';
import { SubjectCell } from './ResultsPanel.jsx';
import { Site } from './Site.jsx';
import { AppNav } from './AppNav.jsx';
import { permissionLabel, RoleMatrix } from './RoleMatrix.jsx';
import { RUNTIME } from './runtime.js';
import { useBuildInfo } from './build-info.js';
import { CommunitySurface, DemoSurface, DocsSurface, StatusSurface } from './Surfaces.jsx';
import { SampleDownloads } from './Downloads.jsx';
// The disabled-control mechanism. It is a module of its own because `AppNav.jsx` needs it too and this
// file imports that one; see the note at the top of `Locked.jsx`.
import { Locked, lockOf } from './Locked.jsx';
import { RegistersPanel } from './Registers.jsx';
import { ExchangePanel } from './Exchange.jsx';
import { Accounts } from './Accounts.jsx';
import { Surveys } from './Surveys.jsx';
import { SupplierSurveys } from './SupplierSurveys.jsx';
import { workingReportFileName, workingReportPath, workingReportRequest } from './working-report-logic.js';
import { gapAnchor } from './readiness-logic.js';
import { FixLinks, MissingCell, ReasonCell, ResultsPanel, RuleCell } from './ResultsPanel.jsx';
import { acceptsRecycledPatch, ruleIndex, withQuery } from './results-logic.js';
import { DEMONSTRATION_PACKAGE_DOWNLOAD, GUIDE_RULE_DOWNLOAD, readRulePackageFile, RULE_PACKAGE_DOWNLOAD, RULE_PACKAGE_2_DOWNLOAD } from './rule-package-download.js';
const steps=['importTitle','catalogTitle','evidenceTitle','assessmentTitle','gapsTitle','dossierTitle'];
const catalogColumns={packaging:['id','name','packaging_type','packaging_level','country','supplier_id','mass_g','volume_cm3','recycled_content_pct','recycled_content_basis','status'],materials:['id','name','family','polymer_code','is_plastic','recycled_content_pct'],components:['id','name','material_id','supplier_id','mass_g','recycled_content_pct'],boms:['id','packaging_id','version','status'],suppliers:['id','name','status']};

// Business-readable artifact naming. The raw artifactType ('json', 'zip', 'manifest') is a storage
// detail, not something a compliance user should have to interpret.
function artifactLabel(t,type){return t(`artifact_${type}`);}
function artifactFilename(type){
  return {json:'openppwr-dossier.json',pdf:'openppwr-dossier.pdf',zip:'openppwr-dossier-package.zip',manifest:'openppwr-checksum-manifest.json'}[type]||`openppwr-dossier.${type}`;
}

// A service that cannot be reached is not a service that failed.
//
// `fetch` rejects on a transport failure — the deployment is down, the network is gone, the proxy
// closed the connection — and that rejection carries no response: no status, no error code, no
// correlation identifier. It reached `act()` as a bare Error, so `errorMessageKey(undefined,undefined)`
// fell through to `errServer`, which tells the user to quote a support reference that cannot exist,
// because there was no response to carry one. `CLIENT_NETWORK_ERROR` and its three translations were
// already written and were referenced by nothing; this is what raises them.
export async function fetchOrNetworkError(input,init){
  try{return await fetch(input,init);}
  catch(cause){
    throw Object.assign(new Error('The service could not be reached.'),{
      code:'CLIENT_NETWORK_ERROR',
      // Stated as absent rather than left undefined: there was no response, so there is no status and
      // no reference, and the interface must not imply otherwise.
      status:null,
      correlationId:null,
      cause,
    });
  }
}

async function parseResponse(response){
  const text=await response.text();
  let body;try{body=JSON.parse(text);}catch{body={text};}
  if(!response.ok)throw Object.assign(new Error(body.error?.message || `Request failed: ${response.status}`),{
    body,
    status:response.status,
    code:body.error?.code,
    // Correlation ID lets support tie a user-visible failure to a server log entry without
    // showing the user any technical internals.
    correlationId:response.headers.get('x-correlation-id')||body.error?.correlationId||null,
    retryAfter:response.headers.get('retry-after'),
  });
  return body;
}

// Each upload against a requirement creates a new version rather than replacing the previous one.
// Listed by supplier and type alone those versions are indistinguishable and read as duplicate rows, so
// the highest version per requirement is marked current and the rest superseded.
//
// Derived over the rows currently held rather than over one fetched page, because the collection is now
// paginated: appending a page can supersede a row that was current when it arrived, and a badge computed
// once per page would keep calling it current. What it cannot do is speak for rows nobody has fetched —
// a version living on an unloaded page leaves an older row reading as current, which is precisely why
// the count line under the table states that further rows exist rather than letting the table imply it
// is the whole collection.
export function withCurrency(rows){
  const latest=new Map();
  for(const item of rows||[]){const seen=latest.get(item.requirement_id);if(seen===undefined||item.version>seen)latest.set(item.requirement_id,item.version);}
  return (rows||[]).map((item)=>({...item,currency:item.version===latest.get(item.requirement_id)?'current':'superseded'}));
}

export function App(){
  const params=new URLSearchParams(window.location.search);
  const segments=window.location.pathname.split('/').filter(Boolean);
  const pathLocale=SUPPORTED_LOCALES.includes(segments[0])?segments[0]:null;
  const locale=pathLocale||normalizeLocale(navigator.language);
  const route=pathLocale?(segments[1]||'home'):(segments[0]||'home');
  const {surface}=RUNTIME;
  // Which of the seven places this is. The server resolved it from the configured host map and stated
  // it in the document; deriving it here from the hostname would be a guess, and guessing wrong is
  // how six hostnames came to serve one marketing homepage.
  if(surface==='app')return <WorkbenchSurface locale={locale} pathLocale={pathLocale} segments={segments}/>;
  if(surface==='demo')return <DemoSurface locale={locale}/>;
  if(surface==='status')return <StatusSurface locale={locale}/>;
  if(surface==='community')return <CommunitySurface locale={locale}/>;
  if(surface==='docs')return <DocsSurface locale={locale} path={segments.slice(1)}/>;
  if(surface==='marketing')return <Site locale={locale} route={route}/>;
  // `all` — one host serves every surface. This is the ordinary self-hosted shape and keeps the
  // original path-only behaviour, because a single-domain deployment has no host to read.
  if(params.has('lang')||route==='app'||route==='workbench')return <CommunityWorkbench initialLocale={params.get('lang')||pathLocale}/>;
  // The documentation portal is reachable here too. `/{locale}/docs` stays the marketing page about
  // the documentation, which links onward; `/{locale}/docs/{slug}` is the page itself. Without this
  // every link out of that page would point at a documentation host the operator does not have.
  if(route==='docs'&&segments.length>(pathLocale?2:1))return <DocsSurface locale={locale} path={segments.slice(pathLocale?2:1)}/>;
  // The status page has no marketing route of its own, so on a single-host deployment `/{locale}/status`
  // — which is exactly what `localeHref('status')` builds, and what the application navigation and every
  // surface header link to — fell through to `Site`, where an unknown route resolved to the marketing
  // homepage. The demonstration and Community surfaces are not routed here: `demo` and `community` are
  // published marketing routes with their own localized copy, metadata and sections, and that is what
  // those links are meant to reach on a deployment that has only one host.
  if(route==='status')return <StatusSurface locale={locale}/>;
  return <Site locale={locale} route={route}/>;
}

// The workbench host. Its canonical route is `/{locale}/app`; anything else on this host is a link
// that lost its way — most often the cross-host redirect, which used to drop the `app` segment and
// land the user on `/{locale}`, where the application rendered the marketing homepage.
//
// The address is corrected rather than merely tolerated, so the URL a user copies from here is the
// one that works when they paste it.
function WorkbenchSurface({locale,pathLocale,segments}){
  const canonical=`/${locale}/app`;
  const onCanonical=pathLocale&&segments[1]==='app';
  useEffect(()=>{
    if(!onCanonical)window.history.replaceState(null,'',canonical+window.location.hash);
  },[onCanonical,canonical]);
  return <CommunityWorkbench initialLocale={locale}/>;
}

// Exported so the whole workbench can be rendered under test rather than reasoned about from its
// source. Every disabled control it produces is asserted to carry an explanation, which is a claim no
// amount of source reading can make about rendered output.
export function CommunityWorkbench({initialLocale}){
  const [locale,setLocale]=useState(()=>normalizeLocale(initialLocale||navigator.language));
  const t=(key)=>translate(locale,key);
  const [token,setToken]=useState('');
  const [activity,setActivity]=useState(null);
  const [busy,setBusy]=useState(false);
  const [importType,setImportType]=useState('application/json');
  const [importKey,setImportKey]=useState('browser-import');
  const [payload,setPayload]=useState('');
  const [catalog,setCatalog]=useState(null);
  // `null` is "not loaded yet" and `[]` is "loaded, and there is nothing". The two used to be the same
  // value, so a first run could not be told apart from a failure: the button changed an activity label
  // and the table below it rendered nothing at all.
  const [catalogItems,setCatalogItems]=useState(null);
  const [catalogResource,setCatalogResource]=useState('packaging');
  // The cursor of the next page, or null when the server returned none. The catalog table showed the first
  // hundred rows of a resource and stated nothing, while the summary tile directly above it showed the
  // real total — so a tenant with 480 packaging records read "Packaging 480" over a table of 100 with
  // no explanation of the difference and no way to reach the rest.
  const [catalogCursor,setCatalogCursor]=useState(null);
  const [requirements,setRequirements]=useState(null);
  // The cursor of the next page of requirements for the selector. Both evidence collections
  // returned every row with no LIMIT until 2026-08-01, so a tenant with ten thousand evidence files
  // rendered ten thousand table rows and the requirement dropdown was filled the same way.
  const [requirementsCursor,setRequirementsCursor]=useState(null);
  const [requirementId,setRequirementId]=useState('');
  const [file,setFile]=useState(null);
  const [evidence,setEvidence]=useState(null);
  const [evidenceCursor,setEvidenceCursor]=useState(null);
  const [assessment,setAssessment]=useState(null);
  const [rules,setRules]=useState(null);
  // The count shown in the permanent notice on the assessment and dossier screens (1.1.1). `undefined` means
  // not asked yet, `null` means the answer could not be loaded; the notice says so rather than guessing.
  const [rulesSummary,setRulesSummary]=useState(undefined);
  const [ruleCollisions,setRuleCollisions]=useState([]);
  const [rulePackages,setRulePackages]=useState(null);
  const [impactFor,setImpactFor]=useState(null);
  const [rulePackagePayload,setRulePackagePayload]=useState('');
  const [rulePackageFile,setRulePackageFile]=useState(null);
  // Rules as the API reports them, for the article shown beside a result; and the register a result link asks for.
  const [ruleItems,setRuleItems]=useState([]);
  const [registerFocus,setRegisterFocus]=useState(null);
  const [gaps,setGaps]=useState(null);
  // `/v2/gaps` answers a cursor when more rows exist; the screen keeps it and offers more.
  const [gapsCursor,setGapsCursor]=useState(null);
  // The filter of the gaps table. `gapDraft` is what the person typed; `gapFilter` is what the table was last loaded with, so
  // "load more" continues the same query and not the one being typed.
  const [gapDraft,setGapDraft]=useState({...EMPTY_SUBJECT_FILTER,ruleId:'',status:'',sort:''});
  const [gapFilter,setGapFilter]=useState({...EMPTY_SUBJECT_FILTER,ruleId:'',status:'',sort:''});
  const [gapIgnored,setGapIgnored]=useState([]);
  const [ownerId,setOwnerId]=useState('');
  const [ownerEdited,setOwnerEdited]=useState(false);
  const [remediationNotes,setRemediationNotes]=useState('');
  const [recycledContent,setRecycledContent]=useState('');
  const [scanJobs,setScanJobs]=useState(null);
  const [snapshot,setSnapshot]=useState(null);
  // Fingerprints of the snapshot and of the checksum manifest of its dossier; shown at the archive download (ManifestAnchor).
  const [anchor,setAnchor]=useState(null);
  const [artifacts,setArtifacts]=useState(null);
  const [identity,setIdentity]=useState(null);
  const [signInState,setSignInState]=useState('idle');
  const [signInError,setSignInError]=useState(null);
  const [demoAccounts,setDemoAccounts]=useState(null);
  const [email,setEmail]=useState('');
  const [password,setPassword]=useState('');
  // WCAG 3.1.1. The locale selector changed every visible string but never the document language, so
  // a screen reader announced Polish and German content with English pronunciation rules.
  useEffect(()=>{document.documentElement.lang=locale;},[locale]);
  // A demonstration whose credentials are undiscoverable is not a demonstration. The endpoint exists
  // only when the operator enabled demo sign-in, so a real deployment simply returns nothing here.
  useEffect(()=>{
    let active=true;
    // The body is read on every path, including the 404 that a deployment without demonstration
    // sign-in returns. An unread body leaves the request open in the browser until the connection is
    // torn down, which holds a connection open for nothing and never settles the network.
    fetch('/v2/demo/accounts').then(async(response)=>{
      const text=await response.text();
      if(!response.ok)return null;
      try{return JSON.parse(text);}catch{return null;}
    }).then((body)=>{if(active&&body?.accounts?.length)setDemoAccounts(body);}).catch(()=>{});
    return()=>{active=false;};
  },[]);
  const headers=useMemo(()=>({authorization:`Bearer ${token}`,'accept-language':locale}),[token,locale]);
  useEffect(()=>{
    if(!identity){setRulesSummary(undefined);return undefined;}
    let active=true;
    fetchOrNetworkError('/v2/rules',{headers}).then(parseResponse).then((result)=>{if(active)setRulesSummary(summarizeRules(result.items));}).catch(()=>{if(active)setRulesSummary(null);});
    return()=>{active=false;};
  },[identity,headers,assessment]);
  // An action may read the view again inside itself (`await loadGaps()`), and that read is an `act` of its own. Such a nested read does not speak for itself:
  // when it fails the action was still saved, and the outer `act` reports "saved, but the view is out of date" (kind `stale`) with a button to read again and one
  // automatic second attempt after the Retry-After the server asked for. Without this the nested failure was overwritten by the success of the outer action.
  const actDepth=useRef(0);
  const failedReads=useRef([]);
  const [stale,setStale]=useState(null);
  const act=async(label,operation)=>{
    const nested=actDepth.current>0;
    actDepth.current+=1;
    setBusy(true);
    if(!nested)failedReads.current=[];
    try{
      const result=await operation();
      if(!nested){
        const settled=settleAction({actionFailed:false,failedReads:failedReads.current});
        if(settled.kind==='stale'){
          const reads=failedReads.current;failedReads.current=[];
          setActivity({kind:'stale',label,result});
          setStale({label,reads,delayMs:settled.retryInMs,auto:true});
        }else{setStale(null);setActivity({kind:'done',label,result});}
      }
      return result;
    }
    catch(error){
      // A credential that stops working mid-session must return the user to the sign-in state
      // rather than leaving an authenticated-looking workbench that silently fails.
      if(error.status===401){setIdentity(null);setSignInState('error');setSignInError({code:error.code,status:error.status,correlationId:error.correlationId});}
      if(nested&&error.status!==401){failedReads.current.push({label,operation,retryAfter:error.retryAfter});return null;}
      setActivity({kind:'error',label,message:describeError(locale,{code:error.code,status:error.status}),correlationId:error.correlationId,result:error.body||{error:{code:'CLIENT_ERROR',message:error.message}}});
      return null;
    }
    finally{actDepth.current-=1;if(actDepth.current===0)setBusy(false);}
  };
  // The reads that failed behind a saved action, run again: by the button, or once by itself.
  const refreshStale=async()=>{
    const held=stale;
    if(!held)return;
    setStale(null);
    for(const read of held.reads)await act(read.label,read.operation);
  };
  useEffect(()=>{
    if(!stale?.auto)return undefined;
    const timer=setTimeout(()=>{setStale((current)=>current&&{...current,auto:false});refreshRef.current();},stale.delayMs);
    return()=>clearTimeout(timer);
  },[stale]);
  const refreshRef=useRef(()=>{});
  refreshRef.current=refreshStale;
  // Stable between renders: the panels load their data in effects that depend on `api`, and a function made anew on every render made each of them
  // read again on every state change of the workbench (a button press toggles `busy`, which rendered the whole screen and fired every read once more). That
  // storm used up the read limit of the tenant, and the next answer was 429.
  const rawFetch=useCallback((path,options={})=>fetchOrNetworkError(path,{...options,headers:{...headers,...options.headers}}),[headers]);
  const api=useCallback((path,options={})=>rawFetch(path,options).then(parseResponse),[rawFetch]);
  const ensureRules=()=>{api('/v2/rules').then((result)=>setRuleItems(result.items||[])).catch(()=>{});};
  const openRegister=(registerId,packagingId)=>{setRegisterFocus({registerId,packagingId,nonce:Date.now()});};
  const goStep=(id)=>{document.getElementById(id)?.scrollIntoView?.({block:'start'});};
  const [exchangeFocus,setExchangeFocus]=useState(null);
  const openExchange=(tab)=>{setExchangeFocus({tab,nonce:Date.now()});goStep('exchange');};
  const ruleLookup=useMemo(()=>ruleIndex(ruleItems),[ruleItems]);
  const loadCatalog=()=>act(t('loadCatalog'),async()=>{const result=await api('/v2/catalog/summary');setCatalog(result);return result;});
  const loadCatalogResource=(resource)=>act(t(resource),async()=>{const result=await api(pagePath(`/v2/catalog/${resource}`));setCatalogResource(resource);setCatalogItems(result.items);setCatalogCursor(nextCursorOf(result));return result;});
  // The cursor is the one the previous page returned, so pressing this repeatedly walks to the end of the
  // resource rather than re-reading the same page.
  const loadMoreCatalog=()=>act(t('loadMore'),async()=>{const result=await api(pagePath(`/v2/catalog/${catalogResource}`,{cursor:catalogCursor}));setCatalogItems((rows)=>appendPage(rows,result.items));setCatalogCursor(nextCursorOf(result));return result;});
  // The selector asks for the largest page the API serves rather than the table page size — see
  // SELECT_PAGE_SIZE in paging.js for why a chooser must not truncate on the same terms a table may.
  const loadRequirements=()=>act(t('loadRequirements'),async()=>{const result=await api(pagePath('/v2/evidence-requirements',{limit:SELECT_PAGE_SIZE}));setRequirements(result.items);setRequirementsCursor(nextCursorOf(result));setRequirementId((value)=>value || result.items[0]?.id || '');return result;});
  const loadMoreRequirements=()=>act(t('loadMoreRequirements'),async()=>{const result=await api(pagePath('/v2/evidence-requirements',{limit:SELECT_PAGE_SIZE,cursor:requirementsCursor}));setRequirements((rows)=>appendPage(rows,result.items));setRequirementsCursor(nextCursorOf(result));return result;});
  const loadEvidence=()=>act(t('refreshEvidence'),async()=>{
    const result=await api(pagePath('/v2/evidence'));
    setEvidence(withCurrency(result.items));
    setEvidenceCursor(nextCursorOf(result));
    return result;
  });
  // The cursor is the one the previous page returned, so pressing this repeatedly walks to the end of the
  // collection rather than re-reading the same page. Currency is re-derived over the accumulated rows,
  // not over the page just fetched: a page can carry the newer version of a row that is already on
  // screen, and marking that row current for ever would be the same defect the badge exists to prevent.
  const loadMoreEvidence=()=>act(t('loadMore'),async()=>{
    const result=await api(pagePath('/v2/evidence',{cursor:evidenceCursor}));
    setEvidence((rows)=>withCurrency(appendPage(rows,result.items)));
    setEvidenceCursor(nextCursorOf(result));
    return result;
  });
  const gapsPath=(filter)=>{const {query,ignored}=subjectQuery(filter);setGapIgnored(ignored);return withQuery('/v2/gaps',{...query,ruleId:filter.ruleId,status:filter.status,sort:filter.sort==='newest'?'newest':''});};
  const loadGaps=()=>act(t('loadGaps'),async()=>{ensureRules();setGapFilter(gapDraft);const result=await api(pagePath(gapsPath(gapDraft)));setGaps(result.items);setGapsCursor(nextCursorOf(result));return result;});
  const loadMoreGaps=()=>act(t('loadMore'),async()=>{const result=await api(pagePath(gapsPath(gapFilter),{cursor:gapsCursor}));setGaps((rows)=>appendPage(rows,result.items));setGapsCursor(nextCursorOf(result));return result;});
  const loadScanJobs=()=>act(t('loadScanJobs'),async()=>{
    const result=await api('/v2/scan-jobs');
    setScanJobs(result.items.map((job)=>({id:job.jobId,evidence_id:job.evidenceId,status:job.status,attempts:job.attempts,last_error_code:job.lastErrorCode,requiresAttention:job.requiresAttention})));
    return result;
  });
  const requeue=(job)=>act(t('requeue'),async()=>{const result=await api(`/v2/scan-jobs/${job.id}/requeue`,{method:'POST'});await loadScanJobs();return result;});
  // A file chosen from the Downloads page fills the payload box, so a visitor never has to open it elsewhere and copy it. The format
  // follows the extension and the idempotency key follows the file, so two different files are never mistaken for one.
  const [importFileState,setImportFileState]=useState(null);
  const chooseImportFile=async(event)=>{const file=event.target.files?.[0];if(!file){setImportFileState(null);return;}
    if(file.size>2*1024*1024){setImportFileState({error:'exImportFileTooLarge'});return;}
    try{const text=await file.text();if(text.trim()===''){setImportFileState({error:'exImportFileEmpty'});return;}
      setPayload(text);setImportType(/\.csv$/iu.test(file.name)?'text/csv':'application/json');setImportKey(`${file.name.replace(/\.[^.]*$/u,'').replace(/[^A-Za-z0-9._-]/gu,'-')}-${file.size}`);
      setImportFileState({name:file.name,bytes:file.size});}catch{setImportFileState({error:'exImportFileUnreadable'});}};
  // A refused import (422) names its run in `Location`: the rows and the reasons are there, not in the refusal. The activity panel shows both.
  const submitImport=()=>act(t('runImport'),async()=>{
    const response=await rawFetch(importRequest('master-data','apply'),{method:'POST',headers:{'content-type':importType,'idempotency-key':importKey},body:payload});
    const location=response.headers.get('location');
    try{return await parseResponse(response);}
    catch(error){
      if(error.status===422&&location){
        const run=await rawFetch(location).then(parseResponse).catch(()=>null);
        if(run)error.body={...(error.body||{}),run};
      }
      throw error;
    }
  });
  const submitEvidence=()=>act(t('upload'),async()=>{const requirement=(requirements||[]).find((item)=>item.id===requirementId);const form=new FormData();form.set('requirementId',requirement.id);form.set('supplierId',requirement.supplier_id);form.set('evidenceType',requirement.evidence_type);form.set('file',file);const result=await api('/v2/evidence',{method:'POST',body:form});await loadEvidence();return result;});
  const review=(id,decision)=>act(t(decision==='accepted'?'accept':'reject'),async()=>{const result=await api(`/v2/evidence/${id}/review`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({decision})});await loadEvidence();return result;});
  // A reviewer who cannot read the document is not reviewing it. The endpoint existed and was
  // documented; nothing in the browser called it, so accept and reject were pressed sight-unseen.
  const downloadEvidence=(row)=>act(`${t('viewEvidence')} · ${row.normalized_filename||row.evidence_type}`,async()=>{
    const response=await fetchOrNetworkError(`/v2/evidence/${row.id}/download`,{headers});
    if(!response.ok)await parseResponse(response);
    const blob=await response.blob();
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download=row.normalized_filename||`evidence-${row.id}`;
    document.body.append(link);link.click();link.remove();
    URL.revokeObjectURL(link.href);
    return {downloaded:row.normalized_filename,bytes:row.size_bytes,sha256:row.sha256};
  });

  // The rule rows are reshaped to the column names this table already has labels for, and `in_force` is
  // rendered through the enum labels so a Polish screen does not read "true".
  const loadRules=()=>act(t('loadRules'),async()=>{
    const result=await api('/v2/rules');
    setRules(result.items.map((rule)=>({
      id:`${rule.ruleId}@${rule.version}`,
      rule_id:rule.ruleId,
      version:rule.version,
      status:rule.lifecycleStatus,
      subject_kind:t(`subjectKind_${rule.subjectKind}`),
      in_force:rule.inForce?'yes':'no',
      legal_basis:rule.legalBasis?.article??null,
      package_id:rule.packageId,
    })));
    setRuleCollisions(result.collisions||[]);
    return result;
  });
  const loadRulePackages=()=>act(t('loadRulePackages'),async()=>{
    const result=await api('/v2/rule-packages');
    setRulePackages(result.items.map((item)=>({
      id:`${item.packageId}@${item.packageVersion}`,
      package_id:item.packageId,
      version:item.packageVersion,
      schema_version:item.schemaVersion,
      issuer:item.issuer,
      signature_state:item.signatureState,
      supported_until:item.state,
    })));
    return result;
  });
  // The file picker fills the payload box, so the person sees what will be sent; it never submits by itself.
  const chooseRulePackageFile=async(event)=>{
    const chosen=event.target.files?.[0];
    if(!chosen)return;
    const read=await readRulePackageFile(chosen);
    if(read.ok){setRulePackagePayload(read.text);setRulePackageFile({name:chosen.name,bytes:read.bytes});}
    else setRulePackageFile({error:read.reason==='too-large'?'rulePackFileTooLarge':'rulePackFileFailed'});
  };
  const [rulePackageWarnings,setRulePackageWarnings]=useState([]);
  const submitRulePackage=()=>act(t('loadRulePackage'),async()=>{setRulePackageWarnings([]);const result=await api('/v2/rule-packages',{method:'POST',headers:{'content-type':'application/json'},body:rulePackagePayload});setRulePackageWarnings(Array.isArray(result.warnings)?result.warnings:[]);await loadRules();await loadRulePackages();return result;});
  const withdrawRule=(row)=>act(t('withdrawRule'),async()=>{const result=await api(`/v2/rules/${encodeURIComponent(row.rule_id)}/versions/${encodeURIComponent(row.version)}/withdraw`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});await loadRules();return result;});
  const assign=(gap)=>act(t('assign'),async()=>{const result=await api(`/v2/gaps/${gap.id}/assign`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({ownerId})});await loadGaps();return result;});
  // Both values are the operator's, and neither is invented here any more. This posted a fixed
  // `recycledContentPct: 40` and the literal note "Synthetic browser remediation": on a real
  // deployment that overwrote the operator's own recycled-content figure and wrote an English
  // placeholder into the immutable audit chain and into the generated dossier. An empty
  // recycled-content field sends no packaging patch at all, so recording a remediation no longer
  // implies changing the packaging record.
  const remediate=(gap)=>act(t('remediate'),async()=>{
    const packagingPatch=recycledContent===''||!acceptsRecycledPatch(gap.ruleId)?{}:{recycledContentPct:Number(recycledContent)};
    const result=await api(`/v2/gaps/${gap.id}/remediate`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({notes:remediationNotes,packagingPatch})});
    await loadGaps();
    return result;
  });
  // Reassessing a gap starts a run (202); the table is read again when the run is seen on the assessment panel, so the answer here is the run itself.
  const reassess=(gap)=>act(t('reassess'),async()=>{const result=await api(`/v2/gaps/${gap.id}/reassess`,{method:'POST'});await loadGaps();return result;});

  // An auditor who signs in after the dossier was produced needs a route to it. Without this the
  // artifacts existed only in the memory of the session that generated them.
  const loadDossiers=()=>act(t('loadDossiers'),async()=>{
    const result=await api('/v2/review-snapshots');
    const latest=result.items[0];
    setSnapshot(latest?{id:latest.id,frozenAt:latest.frozenAt}:null);
    setAnchor(latest?.manifestSha256?{snapshotSha256:latest.snapshotSha256||null,manifestSha256:latest.manifestSha256}:null);
    setArtifacts(latest?.artifacts||[]);
    return result;
  });
  const generate=()=>act(t('generate'),async()=>{const result=await api(`/v2/review-snapshots/${snapshot.id}/dossier`,{method:'POST'});setArtifacts(result.artifacts);setAnchor(result.manifestSha256?{snapshotSha256:result.snapshotSha256||null,manifestSha256:result.manifestSha256}:null);return result;});
  // Routed through act() like every other operation. Previously this threw into an unhandled
  // promise, so a refused download produced no visible result at all — the user saw the artifact
  // listed with its size and clicking simply did nothing.
  const download=(artifact)=>act(`${t('download')} · ${artifactLabel(t,artifact.artifactType)}`,async()=>{
    const response=await fetchOrNetworkError(`/v2/dossiers/${artifact.id}/download`,{headers});
    if(!response.ok)await parseResponse(response);
    const blob=await response.blob();
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download=artifactFilename(artifact.artifactType);
    document.body.append(link);link.click();link.remove();
    URL.revokeObjectURL(link.href);
    return {downloaded:artifactFilename(artifact.artifactType),bytes:artifact.sizeBytes,sha256:artifact.sha256};
  });
  // The working report: incomplete by name, never a dossier. Routed through act() like every other download, so a refusal is shown.
  const downloadWorkingReport=(format,filters={})=>act(t('wrTitle'),async()=>{
    const response=await fetchOrNetworkError(workingReportPath(format),{method:'POST',headers:{...headers,'content-type':'application/json'},body:JSON.stringify(workingReportRequest({locale,packagingId:filters?.packagingId,ruleId:filters?.ruleId,subjectKind:filters?.subjectKind,country:filters?.country}))});
    if(!response.ok)await parseResponse(response);
    const blob=await response.blob();
    const link=document.createElement('a');
    link.href=URL.createObjectURL(blob);
    link.download=workingReportFileName(response.headers.get('content-disposition'),format);
    document.body.append(link);link.click();link.remove();
    URL.revokeObjectURL(link.href);
    return {downloaded:link.download,bytes:blob.size};
  });
  const build=useBuildInfo();
  const [auditResult,setAuditResult]=useState(null);
  // The result is stated in the user's language, with the evidence that makes it checkable: how many
  // events were verified and which period they cover. The payload stays available behind the
  // technical-details disclosure, as with every other operation.
  const verifyAudit=()=>act(t('verifyAudit'),async()=>{
    const result=await api('/v2/audit/verify');
    setAuditResult(result);
    return result;
  });
  // `/v2/session` returns `actorId`, and it always did. Nothing in the interface ever showed it, so
  // step 05 asked the user for an identity UUID that could only be obtained by reading the bootstrap
  // identities file on the server. It is the sensible default owner in any case: the person resolving
  // a gap they just found is usually the person looking at it.
  // Prefilled on every sign-in, so switching role re-points it at whoever is now signed in — unless the
  // field was edited by hand, which is a deliberate choice the interface must not overwrite.
  const adoptIdentity=(result)=>{setIdentity(result);if(!ownerEdited)setOwnerId(result.actorId||'');setSignInState('signedIn');};
  const signIn=async()=>{
    if(!token)return;
    setSignInState('verifying');setSignInError(null);
    try{
      const result=await api('/v2/session');
      adoptIdentity(result);
    }catch(error){
      setIdentity(null);setSignInState('error');
      setSignInError({code:error.code,status:error.status,correlationId:error.correlationId});
    }
  };
  // Email and password sign-in. The server returns a bearer token which is held in this tab only —
  // never a cookie, never persisted — so the CSRF assessment is unaffected.
  const signInWithPassword=async()=>{
    if(!email||!password)return;
    setSignInState('verifying');setSignInError(null);
    try{
      const response=await fetchOrNetworkError('/v2/login',{method:'POST',headers:{'content-type':'application/json','accept-language':locale},body:JSON.stringify({email,password})});
      const session=await parseResponse(response);
      setToken(session.token);
      const result=await fetchOrNetworkError('/v2/session',{headers:{authorization:`Bearer ${session.token}`,'accept-language':locale}}).then(parseResponse);
      adoptIdentity(result);setPassword('');
    }catch(error){
      setIdentity(null);setSignInState('error');
      setSignInError({code:error.code,status:error.status,correlationId:error.correlationId});
    }
  };
  const resetEnvironment=()=>{
    if(!globalThis.confirm(t('resetConfirm')))return null;
    return act(t('resetAction'),async()=>{
      const result=await api('/v2/demo/reset',{method:'POST'});
      clearWorkspace();setAuditResult(null);
      return result;
    });
  };
  // Signing out revokes the session on the server before discarding it here. Clearing the token
  // alone would leave a live credential valid for the rest of its twelve hours, which is forgetting,
  // not signing out. Every loaded record is cleared with it, so nothing from the previous role stays
  // on screen — including after a back navigation, since none of it was ever persisted.
  const clearWorkspace=()=>{
    setCatalog(null);setCatalogItems(null);setRequirements(null);setRequirementId('');setEvidence(null);
    setAssessment(null);setGaps(null);setOwnerId('');setSnapshot(null);setArtifacts(null);setAnchor(null);setPayload('');setFile(null);
    setRemediationNotes('');setRecycledContent('');setRuleItems([]);setRegisterFocus(null);setRulePackageFile(null);setScanJobs(null);setOwnerEdited(false);
    setCatalogCursor(null);setGapsCursor(null);setRequirementsCursor(null);setEvidenceCursor(null);
  };
  const signOut=async()=>{
    if(token){
      // A failure here must not strand the user in a signed-in interface holding a credential they
      // asked to discard, so the local state is cleared either way and the outcome is reported.
      try{await fetch('/v2/logout',{method:'POST',headers});}catch{/* reported by state reset below */}
    }
    setToken('');setIdentity(null);setSignInState('idle');setSignInError(null);setActivity(null);
    setEmail('');setPassword('');setAuditResult(null);clearWorkspace();
  };
  // Server-side authorization is the control; this only avoids presenting actions that cannot
  // succeed, so the user is never sent into a guaranteed failure.
  const ready=Boolean(identity);
  // Server-side authorization remains the control. This only avoids inviting the user into an
  // operation that is guaranteed to fail — which is exactly how the audit-chain and dossier-download
  // defects reached users: the interface offered actions the role could never perform.
  const can=(permission)=>Boolean(identity?.permissions?.includes(permission));
  // The read routes accept either grant. `read-own` is the supplier's narrowed form of `read`, so a
  // supplier user may list their own requirements, evidence and gaps — but `/v2/catalog/*` requires
  // `read` outright and answers a supplier user with 404, which is why the catalog button is gated
  // separately below rather than on `ready` alone.
  const canRead=can('read')||can('read-own');
  // The permission a control needs, named the way the role matrix names it — or `null` when the
  // signed-in role holds it, which is what makes it a lock reason rather than a label.
  const needs=(permission)=>can(permission)?null:permissionLabel(locale,permission);
  // The read routes accept either grant, so there is no single permission to name. `read` is the one a
  // workbench role would be missing; a supplier user holds `read-own` and never reaches this.
  const needsRead=canRead?null:permissionLabel(locale,'read');
  // The recycled-content figure is a remediation input only for gaps of rules that read the stored figure.
  const recycledApplies=(gaps||[]).some((gap)=>acceptsRecycledPatch(gap.ruleId));
  // Every workflow control carries the same two conditions, so they are supplied once here rather than
  // repeated twenty-three times — which is how twenty-two of them came to have no explanation at all.
  const lock=(options={})=>lockOf({signedOut:!ready,busy,...options});
  return <div className="shell" id="workspace">
    <a className="skip-link" href="#import">{t('skipToContent')}</a>
    <AppNav locale={locale} onLocaleChange={setLocale} identity={identity} build={build}
      onSignOut={signOut} busy={busy}/>
    <header className="masthead">
      <div><p className="eyebrow">{t('eyebrow')}</p><h1>{t('title')}</h1></div>
      <div><p className="fiction">{t('fiction')}</p></div>
    </header>
    <div className="workspace">
      <aside className="rail" aria-label={t('workflow')}><h2>{t('workflow')}</h2><ol>{steps.map((step,index)=><li key={step}><span>{String(index+1).padStart(2,'0')}</span>{t(step)}</li>)}</ol></aside>
      <main>
        <section className="credential-panel" data-testid="sign-in">
          <h2>{t('signInTitle')}</h2>
          <p className="sign-in-help">{t('signInHelp')}</p>
          <p className="sign-in-intro">{t('signInIntro')}</p>
          {demoAccounts&&!identity&&<div className="demo-accounts" data-testid="demo-accounts">
            <h3>{t('demoTitle')}</h3>
            <p>{t('demoIntro')}</p>
            <p className="demo-password">{t('demoPassword')}: <code data-testid="demo-password">{demoAccounts.password}</code></p>
            <ul className="role-cards">{demoAccounts.accounts.map((account)=><li key={account.role} className="role-card">
              <strong>{t(`role_${account.role}`)}</strong>
              <p>{t(`roleUse_${account.role}`)}</p>
              <code>{account.email}</code>
              <button className="quiet" data-testid={`use-role-${account.role}`}
                onClick={()=>{setEmail(account.email);setPassword(demoAccounts.password);setSignInState('idle');setSignInError(null);}}>
                {t('demoUse')}
              </button>
            </li>)}</ul>
          </div>}
          <div className="form-grid">
            <label htmlFor="email">{t('email')}
              <input id="email" data-testid="email" type="email" autoComplete="username" value={email}
                onChange={(event)=>{setEmail(event.target.value);setSignInState('idle');setSignInError(null);}}
                onKeyDown={(event)=>{if(event.key==='Enter')signInWithPassword();}}/>
            </label>
            <label htmlFor="password">{t('password')}
              <input id="password" data-testid="password" type="password" autoComplete="current-password" value={password}
                onChange={(event)=>{setPassword(event.target.value);setSignInState('idle');setSignInError(null);}}
                onKeyDown={(event)=>{if(event.key==='Enter')signInWithPassword();}}/>
            </label>
          </div>
          <Locked t={t} id="sign-in-password" onClick={signInWithPassword}
            lock={lockOf({precondition:signInState==='verifying'?'lockVerifying':(!email||!password)&&'lockNeedsCredentials'})}>
            {signInState==='verifying'?t('signingIn'):t('signIn')}
          </Locked>
          <details className="advanced-token">
            <summary>{t('advancedToken')}</summary>
          <label htmlFor="credential">{t('credential')}</label>
          <div className="credential-row">
            <input id="credential" data-testid="credential" type="password" value={token} autoComplete="off"
              onChange={(event)=>{setToken(event.target.value);setIdentity(null);setSignInState('idle');setSignInError(null);}}
              onKeyDown={(event)=>{if(event.key==='Enter')signIn();}}/>
            <Locked t={t} id="sign-in-action" onClick={signIn} lock={lockOf({precondition:signInState==='verifying'?'lockVerifying':!token&&'lockNeedsToken'})}>{t('signInAction')}</Locked>

          </div>
          <small>{t('credentialHint')}</small>
          </details>
          {signInState==='verifying'&&<p className="sign-in-status" data-testid="sign-in-status">{t('verifying')}</p>}
          {signInState==='signedIn'&&identity&&<div className="account-panel" data-testid="account-panel">
            <p className="sign-in-status ok" data-testid="sign-in-status">
              {t('signedInAs')} · {t('role')}: <strong>{t(`role_${identity.role}`)}</strong> · {t('tenant')}: <code>{identity.tenantId}</code>
            </p>
            <p className="session-expiry" data-testid="session-expiry">{identity.expiresAt
              ?`${t('sessionExpires')}: ${new Date(identity.expiresAt).toLocaleString(locale)}`
              :t('sessionStatic')}</p>
            <div className="actions">
              <Locked t={t} id="sign-out" className="quiet" lock={lockOf({busy})} onClick={signOut}>{t('signOut')}</Locked>
              <Locked t={t} id="switch-role" className="quiet" lock={lockOf({busy})} onClick={signOut}>{t('switchRole')}</Locked>
            </div>
          </div>}
          {signInState==='error'&&<p className="sign-in-status error" data-testid="sign-in-status" role="alert">
            {describeError(locale,signInError||{})}
            {signInError?.correlationId&&<><br/><small>{t('supportReference')}: <code>{signInError.correlationId}</code></small></>}
          </p>}
          {!ready&&<p className="locked-hint" data-testid="locked-hint">{t('lockedHint')}</p>}
        </section>
        {/* Read from the deployment's own permission registry, so what a reader is told a role can do
            and what the server will actually permit cannot diverge. */}
        <section id="roles"><RoleMatrix locale={locale} compact/></section>
        <section id="import"><SectionHead number="01" title={t('importTitle')} help={t('importHelp')}/><div className="form-grid"><label>{t('format')}<select data-testid="import-format" value={importType} onChange={(event)=>setImportType(event.target.value)}><option value="application/json">JSON</option><option value="text/csv">CSV</option></select></label><label>{t('idempotency')}<input data-testid="import-key" value={importKey} onChange={(event)=>setImportKey(event.target.value)}/></label></div><div className="rule-file-picker"><label>{t('exImportFile')}<input data-testid="import-file" type="file" accept=".json,.csv,application/json,text/csv" onChange={chooseImportFile}/></label>{importFileState&&<small className="field-help" role="status" data-testid="import-file-state">{importFileState.error?t(importFileState.error):t('exImportFileRead').replace('{name}',importFileState.name).replace('{bytes}',String(importFileState.bytes))}</small>}<small className="field-help">{t('exImportFileHelp')}</small></div><label>{t('payload')}<textarea data-testid="import-payload" value={payload} onChange={(event)=>setPayload(event.target.value)} rows="8"/></label><Locked t={t} id="run-import" lock={lock({permission:needs('packaging:write'),precondition:!payload&&'lockNeedsPayload'})} onClick={submitImport}>{t('runImport')}</Locked>
          {/* The step cannot be completed without data, and until now nothing on any reachable page
              said where data comes from: the sample files were offered only on the two marketing
              routes that a mapped deployment redirects away from. They are offered here because here
              is where the reader is looking at an empty box and a disabled button. */}
          <SampleDownloads locale={locale} variant="inline"/></section>
        {/* `read`, not `ready`. A supplier user holds `read-own`, which `/v2/catalog/summary` does not
            accept, so this button was offered to a role that could only ever receive 404 from it. */}
        <section id="catalog"><SectionHead number="02" title={t('catalogTitle')} help={t('catalogHelp')}/><Locked t={t} id="load-catalog" lock={lock({permission:needs('read')})} onClick={loadCatalog}>{t('loadCatalog')}</Locked>{catalog&&<><div className="catalog-counts">{['packaging','materials','components','boms','suppliers'].map((key)=><button className="quiet" key={key} onClick={()=>loadCatalogResource(key)}><small>{t(key)}</small><strong>{catalog[key]}</strong></button>)}</div><DataTable t={t} locale={locale} name="catalog" empty={t('emptyCatalog')} columns={catalogColumns[catalogResource]} rows={catalogItems} actions={()=>null} extra={catalogResource==='packaging'?[{key:'markets',header:t('catalogMarkets'),render:(row)=><span data-testid={`catalog-markets-${row.id}`}>{Array.isArray(row.markets)&&row.markets.length>0?<>{row.markets.map((market)=><code key={market.countryCode}>{market.countryCode}</code>)}{row.marketsTotal>row.markets.length?<small> +{row.marketsTotal-row.markets.length}</small>:null}</>:'—'}</span>}]:[]}/>{catalogResource==='packaging'&&catalogItems&&catalogItems.length>0&&<p className="field-help" data-testid="catalog-legacy-note" role="note">{t('catalogLegacyNote')}</p>}<TableFooter t={t} locale={locale} name="catalog" shown={catalogItems?.length} total={catalog[catalogResource]} hasMore={Boolean(catalogCursor)} busy={busy} onMore={loadMoreCatalog}/></>}</section>
        <section id="evidence"><SectionHead number="03" title={t('evidenceTitle')} help={t('evidenceHelp')}/><div className="actions"><Locked t={t} id="load-requirements" lock={lock({permission:needsRead})} onClick={loadRequirements}>{t('loadRequirements')}</Locked><Locked t={t} id="refresh-evidence" className="quiet" lock={lock({permission:needsRead})} onClick={loadEvidence}>{t('refreshEvidence')}</Locked></div><div className="form-grid"><label>{t('requirement')}<select data-testid="requirement" value={requirementId} onChange={(event)=>setRequirementId(event.target.value)}>{(requirements||[]).map((item)=><option key={item.id} value={item.id}>{item.packaging_id} · {item.supplier_id}</option>)}</select></label><label>{t('file')}<input data-testid="evidence-file" type="file" onChange={(event)=>setFile(event.target.files[0])}/></label></div>{requirements&&!requirements.length&&<p className="table-empty" data-testid="requirements-empty" role="status">{t('emptyRequirements')}</p>}<RequirementsFooter t={t} hasMore={Boolean(requirementsCursor)} busy={busy} onMore={loadMoreRequirements}/><Locked t={t} id="upload-evidence" lock={lock({permission:needs('evidence:upload'),precondition:!requirementId?'lockNeedsRequirement':!file&&'lockNeedsFile'})} onClick={submitEvidence}>{t('upload')}</Locked>
          {/* An action the role cannot perform is absent, not disabled — and accepting a document
              whose scan is not clean is refused by the server with 409, so it is not offered either.
              Rejecting one is legitimate and stays available. */}
          <DataTable t={t} locale={locale} name="evidence" empty={t('emptyEvidence')} columns={['supplier_id','evidence_type','version','currency','scan_status','review_status']} rows={evidence} actions={(row)=><>
            {(can('evidence:download')||can('evidence:download-own'))&&row.scan_status==='clean'&&<Locked t={t} id={`view-${row.id}`} className="quiet" lock={lockOf({busy})} onClick={()=>downloadEvidence(row)}>{t('viewEvidence')}</Locked>}
            {can('evidence:review')&&row.currency!=='superseded'&&<>
              {row.scan_status==='clean'&&<Locked t={t} id={`accept-${row.id}`} lock={lockOf({busy})} onClick={()=>review(row.id,'accepted')}>{t('accept')}</Locked>}
              <Locked t={t} id={`reject-${row.id}`} className="quiet" lock={lockOf({busy})} onClick={()=>review(row.id,'rejected')}>{t('reject')}</Locked>
            </>}
          </>}/>
          {/* No total: `/v2/evidence` returns a cursor and no count, so the line states what is shown
              rather than inventing a denominator — the same choice the gaps table already makes. */}
          <TableFooter t={t} locale={locale} name="evidence" shown={evidence?.length} hasMore={Boolean(evidenceCursor)} busy={busy} onMore={loadMoreEvidence}/></section>
        <section id="rules"><SectionHead number="" title={t('rulesTitle')} help={t('rulesHelp')}/>
          <div className="actions"><Locked t={t} id="load-rules" lock={lock({permission:needs('read')})} onClick={loadRules}>{t('loadRules')}</Locked><Locked t={t} id="load-rule-packages" className="quiet" lock={lock({permission:needs('read')})} onClick={loadRulePackages}>{t('loadRulePackages')}</Locked></div>
          {/* Reported rather than resolved in silence: selection is deterministic, but a deployment whose
              rules overlap should be told which version lost and why there was a choice at all. */}
          {ruleCollisions.length>0&&<p className="table-empty" data-testid="rules-collision" role="status">{t('rulesCollision')} {ruleCollisions.map((item)=>`${item.ruleId}: ${item.selectedVersion}`).join(', ')}</p>}
          <DataTable t={t} locale={locale} name="rules" empty={t('emptyRules')} columns={['rule_id','version','status','in_force','subject_kind','legal_basis','package_id']} rows={rules} actions={(row)=><Locked t={t} id={`withdraw-${row.id}`} className="quiet" lock={lock({permission:needs('rules:manage'),precondition:row.status==='withdrawn'&&'lockNeedsPayload'})} onClick={()=>withdrawRule(row)}>{t('withdrawRule')}</Locked>}/>
          <DataTable t={t} locale={locale} name="rule-packages" empty={t('emptyRulePackages')} columns={['package_id','version','schema_version','issuer','signature_state','supported_until']} rows={rulePackages} actions={(row)=><button type="button" className="quiet" data-testid={`rule-package-impact-${row.package_id}`} onClick={()=>setImpactFor({id:row.package_id,version:row.version})}>{t('impactShow')}</button>}/>
          {impactFor&&<ImpactPanel key={`${impactFor.id}@${impactFor.version}`} locale={locale} api={api} packageId={impactFor.id} version={impactFor.version} onSessionEnded={(error)=>{setIdentity(null);setSignInState('error');setSignInError({code:error.code,status:error.status,correlationId:error.correlationId});}}/>}
          <p className="rule-pack-draft" data-testid="rule-pack-draft" role="note">{t('rulePackDraft')}</p>
          <p><a data-testid="rule-pack-download" href={RULE_PACKAGE_DOWNLOAD.href} download={RULE_PACKAGE_DOWNLOAD.filename}>{t('rulePackDownload')}</a><br/><small className="field-help">{t('rulePackDownloadHelp')}</small></p>
          <p><a data-testid="rule-pack-2-download" href={RULE_PACKAGE_2_DOWNLOAD.href} download={RULE_PACKAGE_2_DOWNLOAD.filename}>{t('rulePack2Download')}</a><br/><small className="field-help">{t('rulePack2DownloadHelp')}</small></p>
          <p><a data-testid="rule-pack-demo-download" href={DEMONSTRATION_PACKAGE_DOWNLOAD.href} download={DEMONSTRATION_PACKAGE_DOWNLOAD.filename}>{t('rulePackDemoDownload')}</a><br/><small className="field-help">{t('rulePackDemoDownloadHelp')}</small></p>
          <p><a data-testid="rule-pack-guide-download" href={GUIDE_RULE_DOWNLOAD.href} download={GUIDE_RULE_DOWNLOAD.filename}>{t('rulePackGuideDownload')}</a><br/><small className="field-help">{t('rulePackGuideDownloadHelp')}</small></p>
          {(!ready||can('rules:manage'))&&<><div className="rule-file-picker"><label>{t('rulePackFile')}<input data-testid="rule-package-file" type="file" accept=".json,application/json" onChange={chooseRulePackageFile}/></label>
            {rulePackageFile&&<small className="field-help" role="status" data-testid="rule-package-file-state">{rulePackageFile.error?t(rulePackageFile.error):t('rulePackFileRead').replace('{name}',rulePackageFile.name).replace('{bytes}',String(rulePackageFile.bytes))}</small>}</div>
          <label>{t('rulePackagePayload')}<textarea data-testid="rule-package-payload" value={rulePackagePayload} onChange={(event)=>setRulePackagePayload(event.target.value)} rows="6"/></label>
          <Locked t={t} id="load-rule-package" lock={lock({permission:needs('rules:manage'),precondition:!rulePackagePayload&&'lockNeedsPayload'})} onClick={submitRulePackage}>{t('loadRulePackage')}</Locked>
          {rulePackageWarnings.length>0&&<aside className="results-notice" role="status" data-testid="rule-package-warnings">{rulePackageWarnings.map((warning)=>warning.code==='RULE_PACKAGE_FORMAT_1_NEEDS_REMOVED_FIELDS'?<p key={warning.code} data-testid="rule-package-warning-needs-removed-fields">{fill(t('rulePackNeedsRemovedFields'),{count:warning.ruleCount})}</p>:warning.code==='RULE_PACKAGE_FORMAT_1_READ_AS_PACKAGING'?<p key={warning.code}>{t('rulePackFormat1Notice')}</p>:null)}</aside>}</>}
        </section>
        <section id="assessment"><SectionHead number="04" title={t('assessmentTitle')} help={t('assessmentHelp')}/><ResultsNotice t={t} summary={rulesSummary}/><AssessmentRunPanel locale={locale} api={api} lock={lock({permission:needs('assessment:run')})} busy={busy} onFinished={setAssessment}/>
          <ResultsPanel onOpenExchange={openExchange} key={identity?.actorId||'signed-out'} locale={locale} ready={ready} canRead={canRead} api={api} busy={busy} rules={ruleLookup} ensureRules={ensureRules} onOpenRegister={openRegister} onGoStep={goStep} onDownloadWorkingReport={downloadWorkingReport}/></section>
        <section id="gaps"><SectionHead number="05" title={t('gapsTitle')} help={t('gapsHelp')}/>
          <div className="form-grid">
            <label>{t('owner')}<input data-testid="gap-owner" value={ownerId} onChange={(event)=>{setOwnerId(event.target.value);setOwnerEdited(true);}}/></label>
            <div className="actions align-end">
              <Locked t={t} id="own-identity" className="quiet" lock={lockOf({signedOut:!identity?.actorId,busy})} onClick={()=>{setOwnerId(identity.actorId);setOwnerEdited(false);}}>{t('useMyIdentity')}</Locked>
              <Locked t={t} id="load-gaps" lock={lock({permission:needsRead})} onClick={loadGaps}>{t('loadGaps')}</Locked>
            </div>
          </div>
          <small className="field-help">{t('ownerHelp')}</small>
          <SubjectFilters locale={locale} value={gapDraft} onChange={(next)=>setGapDraft({...gapDraft,...next})} idPrefix="gaps-filter" testPrefix="gaps-filter"/>
          <div className="form-grid">
            <label htmlFor="gaps-filter-rule">{t('resultsFilterRule')}<input id="gaps-filter-rule" data-testid="gaps-filter-rule" value={gapDraft.ruleId} onChange={(event)=>setGapDraft({...gapDraft,ruleId:event.target.value})} autoComplete="off"/></label>
            <label htmlFor="gaps-filter-status">{t('gapFilterStatus')}<select id="gaps-filter-status" data-testid="gaps-filter-status" value={gapDraft.status} onChange={(event)=>setGapDraft({...gapDraft,status:event.target.value})}><option value="">{t('resultsFilterAny')}</option>{['open','assigned','remediated','closed'].map((value)=><option key={value} value={value}>{enumLabel(locale,value)}</option>)}</select></label>
            <label htmlFor="gaps-filter-sort">{t('gapSortLabel')}<select id="gaps-filter-sort" data-testid="gaps-filter-sort" value={gapDraft.sort} onChange={(event)=>setGapDraft({...gapDraft,sort:event.target.value})}><option value="">{t('gapSortId')}</option><option value="newest">{t('gapSortNewest')}</option></select></label>
          </div>
          <small className="field-help">{t('subjectOneItem')}</small>
          <IgnoredNote locale={locale} ignored={gapIgnored} testId="gaps-ignored"/>
          {/* What the remediation writes is stated by the operator. It used to be a constant in this
              file, and that constant landed in the packaging record, the audit chain and the dossier. */}
          {(!ready||can('gap:manage'))&&<>
            <div className="form-grid">
              <label>{t('remediationNotes')}<input data-testid="remediation-notes" value={remediationNotes} onChange={(event)=>setRemediationNotes(event.target.value)}/></label>
              {recycledApplies&&<label>{t('recycledContent')}<input data-testid="remediation-recycled" type="number" min="0" max="100" step="0.1" value={recycledContent} onChange={(event)=>setRecycledContent(event.target.value)}/></label>}
            </div>
            <small className="field-help">{t('remediationNotesHelp')} {recycledApplies?t('recycledContentHelp'):''}</small>
            <small className="field-help" data-testid="gaps-fix-path">{t('gapsFixPath')}{recycledApplies?` ${t('gapsRecycledScope')}`:''}</small>
          </>}
          <DataTable t={t} locale={locale} name="gaps" empty={t('emptyGaps')} columns={['status']} extra={[
            {key:'gapSubject',header:t('subjectColumn'),render:(row)=><SubjectCell locale={locale} row={row}/>},
            {key:'gapDedup',header:t('gapsColDedup'),render:(row)=><code>{row.deduplicationKey??'—'}</code>},
            {key:'gapOwner',header:t('gapsColOwner'),render:(row)=><code>{row.ownerId??'—'}</code>},
            {key:'gapRule',header:t('gapsColRule'),render:(row)=><RuleCell locale={locale} row={row} rules={ruleLookup}/>},
            {key:'gapReason',header:t('gapsColReason'),render:(row)=><><ReasonCell locale={locale} row={row}/><MissingCell locale={locale} row={row}/></>},
            {key:'gapFix',header:t('gapsColFix'),render:(row)=>row.status==='closed'?<span>—</span>:<FixLinks locale={locale} ruleId={row.ruleId} packagingId={row.packagingId} onOpenRegister={openRegister} onGoStep={goStep} onOpenExchange={openExchange} testId={`gap-fix-${row.id}`}/>},
          ]} rows={gaps} actions={can('gap:manage')?(row)=><>
            {row.status!=='closed'&&<Locked t={t} id={`assign-${row.id}`} lock={lockOf({precondition:!ownerId&&'lockNeedsOwnerId',busy})} onClick={()=>assign(row)}>{t('assign')}</Locked>}
            {row.status!=='closed'&&<Locked t={t} id={`remediate-${row.id}`} lock={lockOf({precondition:!row.ownerId?'lockNeedsGapOwner':!remediationNotes&&'lockNeedsNote',busy})} onClick={()=>remediate(row)}>{t('remediate')}</Locked>}
            {row.status==='remediated'&&<Locked t={t} id={`reassess-${row.id}`} lock={lockOf({busy})} onClick={()=>reassess(row)}>{t('reassess')}</Locked>}
          </>:()=>null}/>
          <TableFooter t={t} locale={locale} name="gaps" shown={gaps?.length} hasMore={Boolean(gapsCursor)} busy={busy} onMore={loadMoreGaps}/></section>
        <section id="registers"><SectionHead number="" title={t('regTitle')} help={t('regHelp')}/><RegistersPanel locale={locale} identity={identity} api={api} rawFetch={rawFetch} focus={registerFocus} busy={busy} onSessionEnded={(error)=>{setIdentity(null);setSignInState('error');setSignInError({code:error.code,status:error.status,correlationId:error.correlationId});}}/></section>
        <section id="views"><ViewsPanel locale={locale} api={api} onSessionEnded={(error)=>{setIdentity(null);setSignInState('error');setSignInError({code:error.code,status:error.status,correlationId:error.correlationId});}}/></section>
        <section id="exchange"><SectionHead number="" title={t('exTitle')} help={t('exHelp')}/><ExchangePanel focus={exchangeFocus} locale={locale} identity={identity} api={api} rawFetch={rawFetch} busy={busy} onSessionEnded={(error)=>{setIdentity(null);setSignInState('error');setSignInError({code:error.code,status:error.status,correlationId:error.correlationId});}}/></section>
        {can('credential:rotate')&&<section id="accounts"><Accounts t={t} identity={identity} api={api} busy={busy}/></section>}
        {(can('survey:manage')||can('survey:review'))&&<section id="surveys"><Surveys t={t} identity={identity} api={api}/></section>}
        {can('survey:answer')&&<section id="supplier-surveys"><SupplierSurveys t={t} identity={identity} api={api}/></section>}
        {/* The documented day-30 operator remedy. `GET /v2/scan-jobs` and the requeue that follows it
            existed, were documented and were reachable only with curl: the interface told the tenant
            administrator they could requeue a stalled scan and then gave them nothing to press. */}
        {(!ready||can('scan:requeue'))&&<section id="scan-queue">
          <SectionHead number="" title={t('scanQueueTitle')} help={t('scanQueueHelp')}/>
          <Locked t={t} id="load-scan-jobs" lock={lock({permission:needs('scan:requeue')})} onClick={loadScanJobs}>{t('loadScanJobs')}</Locked>
          <DataTable t={t} locale={locale} name="scan-jobs" empty={t('emptyScanJobs')} columns={['evidence_id','status','attempts','last_error_code']} rows={scanJobs} actions={(row)=>row.requiresAttention
            ?<Locked t={t} id={`requeue-${row.id}`} lock={lockOf({busy})} onClick={()=>requeue(row)}>{t('requeue')}</Locked>
            :null}/>
        </section>}
        <ResetPanel t={t} identity={identity} demo={demoAccounts} busy={busy} onReset={resetEnvironment}/>
        <section id="dossier"><SectionHead number="06" title={t('dossierTitle')} help={t('dossierHelp')}/><ResultsNotice t={t} summary={rulesSummary}/><div className="actions"><FreezeRunPanel locale={locale} api={api} canRecord={can('gap:manage')} lock={lock({permission:needs('review:freeze')})} busy={busy} ready={ready} canRead={canRead} onDownloadWorkingReport={downloadWorkingReport} onFrozen={(run)=>setSnapshot({id:run.snapshotId})}/>{/* The step-order defect, stated. `dossier:generate` is held by the compliance manager, so nothing
            about the role explains this button being grey — the snapshot does, and the reason names the
            control that produces one. */}<Locked t={t} id="generate" lock={lock({permission:needs('dossier:generate'),precondition:!snapshot&&'lockNeedsSnapshot'})} onClick={generate}>{t('generate')}</Locked><Locked t={t} id="load-dossiers" className="quiet" lock={lock({permission:needs('dossier:download')})} onClick={loadDossiers}>{t('loadDossiers')}</Locked>{(!ready||can('audit:verify'))&&<Locked t={t} id="verify-audit" className="quiet" lock={lock({permission:needs('audit:verify')})} onClick={verifyAudit}>{t('verifyAudit')}</Locked>}</div>
          {/* The other half of the same incident, and it is not a disabled state: the freeze button is
              enabled for a role that holds `review:freeze`, and the deployment refuses it with 409
              READY_FOR_REVIEW_BLOCKED while any blocking gap is open. The client cannot know that in
              advance without asking, so the expectation is set here and the refusal itself is now
              explained in the user's language rather than as a generic conflict. */}
          <small className="field-help">{t('freezeBlockedNote')}</small>{artifacts&&!artifacts.length&&<p className="table-empty" data-testid="artifacts-empty" role="status">{t('emptyArtifacts')}</p>}{artifacts?.length>0&&<><ManifestAnchor t={t} anchor={anchor}/><p className="artifact-intro">{t('artifactIntro')}</p><ul className="artifact-list">{artifacts.map((artifact)=><li key={artifact.id}>
          <div className="artifact-meta">
            <strong>{artifactLabel(t,artifact.artifactType)}</strong>
            <small>{artifactFilename(artifact.artifactType)} · {formatBytes(artifact.sizeBytes)}{artifact.sha256?` · SHA-256 ${artifact.sha256.slice(0,12)}…`:''}</small>
          </div>
          <Locked t={t} id={`download-${artifact.artifactType}`} lock={lockOf({busy})} onClick={()=>download(artifact)}>{t('download')}</Locked>
        </li>)}</ul></>}
        {auditResult&&<div className={`audit-result ${auditResult.valid?'ok':'error'}`} data-testid="audit-result" role="status">
          <strong>{auditResult.valid?t('auditValid'):t('auditInvalid')}</strong>
          <p>{auditResult.valid
            ?t('auditCoverage').replace('{count}',auditResult.count)
            :t('auditFailedAt')}</p>
          {auditResult.firstEventAt&&auditResult.lastEventAt&&<small>{t('auditRange')}: {new Date(auditResult.firstEventAt).toLocaleString(locale)} — {new Date(auditResult.lastEventAt).toLocaleString(locale)}</small>}
          {snapshot&&<small>{t('auditSnapshot')}: <code>{snapshot.id}</code></small>}
        </div>}</section>
      </main>
      <aside className={`activity ${activity?.kind||''}`} aria-live="polite">
        <p>{t('status')}</p>
        {activity?<>
          <strong>{activity.label}</strong>
          {/* A failure is explained in the user's language first. The raw payload stays available
              for support but is never the primary experience. */}
          {activity.kind==='stale'&&<div className="activity-message" data-testid="activity-stale" role="alert"><p><strong>{t('staleTitle')}</strong> {t('staleBody')}</p>{stale&&<Locked t={t} id="refresh-view" className="quiet" lock={lockOf({busy})} onClick={refreshStale}>{t('staleRefresh')}</Locked>}</div>}
          {activity.kind==='error'&&<p className="activity-message" data-testid="activity-message" role="alert">{activity.message}</p>}
          {activity.correlationId&&<p className="activity-reference"><small>{t('supportReference')}: <code>{activity.correlationId}</code></small></p>}
          <details className="activity-details">
            <summary>{t('technicalDetails')}</summary>
            <pre data-testid="activity">{JSON.stringify(activity.result,null,2)}</pre>
          </details>
        </>:<span>{t('empty')}</span>}
      </aside>
    </div>
  </div>;
}

// Whether this deployment, this role and this endpoint can actually perform a demonstration reset.
//
// `POST /v2/demo/reset` requires all three of: demonstration sign-in enabled, the maintenance
// credential present, and the caller holding `scan:requeue` — a permission only `tenant_admin` is
// granted. The panel was gated on being signed in alone, so on an ordinary self-hosted installation it
// showed a red destructive button to every user under a heading stating that it "restores the
// demonstration environment" — a claim about their production deployment that is not true — and
// pressing it produced only "The resource does not exist or is not available to your role".
//
// The first two conditions are read from `/v2/demo/accounts`: that route answers only where
// demonstration sign-in is enabled, and it now reports whether the reset endpoint is wired as well. One
// precondition remains invisible to any client — the reset function refuses unless the installer
// declared this deployment a demonstration, which is a database fact no endpoint reports — so a
// demonstration provisioned without that declaration will still be offered the panel and refused. That
// is a narrower and more honest failure than offering it to everyone.
export function canResetEnvironment({identity,demo}={}){
  // Strictly `true`: any other answer (absent, false, a string, a number) is "this installation does not run the reset", so the button
  // is not drawn. D-AI-105: a production installation never shows it.
  return Boolean(identity&&identity.permissions?.includes('scan:requeue')&&demo?.resetAvailable===true);
}

export function ResetPanel({t,identity,demo,busy,onReset}){
  if(!canResetEnvironment({identity,demo}))return null;
  return <section id="reset" className="reset-panel">
    <SectionHead number="07" title={t('resetTitle')} help={t('resetHelp')}/>
    <Locked t={t} id="reset-environment" className="danger" lock={lockOf({busy})} onClick={onReset}>
      {busy?t('resetting'):t('resetAction')}
    </Locked>
  </section>;
}

function formatBytes(bytes){if(!Number.isFinite(bytes))return '';if(bytes<1024)return `${bytes} B`;if(bytes<1024*1024)return `${(bytes/1024).toFixed(1)} kB`;return `${(bytes/1048576).toFixed(1)} MB`;}

// The number is the workflow position. A panel that is not a workflow step passes an empty string: the
// column is kept so the heading stays aligned with the numbered sections, but no number is claimed.
function SectionHead({number,title,help}){return <div className="section-head"><span>{number}</span><div><h2>{title}</h2><p>{help}</p></div></div>;}
// Columns whose values are a closed enum are translated; identifiers and free text are shown as
// stored, because translating an identifier would make it impossible to match against the source data.
// `packaging_type` belongs here and was missing: the schema constrains it to five values
// (packages/database/migrations/001_phase4_foundation.sql), so it is exactly as closed as `status`, and
// leaving it out printed the stored English words — "sales", "grouped", "transport" — into a Polish and a
// German table. `family` is deliberately absent: the schema places no CHECK on it, so its values are the
// operator's own material identifiers and must match the imported source data character for character.
// `is_plastic` is a boolean and `recycled_content_basis` a two-value enum; without them here a Polish screen
// would read "true" and "declared" in the middle of translated columns — the same defect that put
// `packaging_type` on this list.
const enumColumns=new Set(['in_force','signature_state','supported_until','scan_status','review_status','status','currency','packaging_type','packaging_level','is_plastic','recycled_content_basis']);

// What the table can account for, stated under it. A table that holds 100 of 480 rows and says nothing
// is not a shorter answer than the whole catalog — it is a wrong one, and the summary tile above it was
// already showing the number that contradicted it.
// What the evidence-requirement selector cannot show, said out loud.
//
// The table footer below is not reusable here and must not be: a table states what it holds whether or
// not more exists, because the reader can see the rows. A `<select>` is a chooser — the requirement the
// user wants is either in it or, as far as this screen tells them, does not exist — so the only case
// worth a sentence is the case where the list is incomplete, and in that case a sentence is not optional.
// Nothing at all is rendered when the whole collection is present, which on every deployment this
// product has been run against is every deployment.
export function RequirementsFooter({t,hasMore,busy,onMore}){
  if(!hasMore)return null;
  return <div className="table-footer">
    <p className="field-help" data-testid="requirements-truncated" role="status">{t('requirementsTruncated')}</p>
    <Locked t={t} id="requirements-load-more" className="quiet" lock={lockOf({busy})} onClick={onMore}>{t('loadMoreRequirements')}</Locked>
  </div>;
}

function TableFooter({t,locale,name,shown,total,hasMore,busy,onMore}){
  if(!shown)return null;
  return <div className="table-footer">
    <p data-testid={`${name}-count`} role="status">{countLine(locale,{shown,total,hasMore})}</p>
    {hasMore&&<Locked t={t} id={`${name}-load-more`} className="quiet" lock={lockOf({busy})} onClick={onMore}>{t('loadMore')}</Locked>}
  </div>;
}

// `rows === null` means no load has been attempted and there is nothing to say. An empty array is a
// load that succeeded and found nothing, which is a result and must be stated: returning null for both
// left "Load requirements", "Load gaps" and "Load frozen reviews" looking identical to a silent failure
// on a fresh deployment.
function DataTable({t,locale,columns,rows,actions,name,empty,extra=[]}){
  if(!rows)return null;
  if(!rows.length)return <p className="table-empty" data-testid={`${name}-empty`} role="status">{empty}</p>;
  return <div className="table-wrap" role="region" tabIndex={0} aria-label={`${t('tableScroll')}: ${name}`}><table><thead><tr>
    {columns.map((column)=><th key={column}>{columnLabel(locale,column)}</th>)}{extra.map((item)=><th key={item.key}>{item.header}</th>)}<th>{t('actions')}</th>
  </tr></thead><tbody>{rows.map((row)=><tr key={row.id} id={name==='gaps'?gapAnchor(row.id):undefined} data-currency={row.currency||undefined}>
    {columns.map((column)=><td key={column}>{enumColumns.has(column)
      ?<span className={`badge badge-${String(row[column]??'unknown').toLowerCase()}`}>{enumLabel(locale,row[column])}</span>
      :<code>{row[column]??'—'}</code>}</td>)}
    {extra.map((item)=><td key={item.key}>{item.render(row)}</td>)}
    <td className="row-actions">{actions(row)}</td>
  </tr>)}</tbody></table></div>;
}
