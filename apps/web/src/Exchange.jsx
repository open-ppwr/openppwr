// SPDX-License-Identifier: Apache-2.0
//
// Data exchange: files in and out of the product, and the accounts of the suppliers that deliver evidence.
//
//   Import       a CSV file into one of five registers; checked without saving first, refused as a whole with row and column
//   Master data  the update of suppliers, materials, components, packaging and bills of materials from CSV files, with the
//                differences before and after and the decision of Article 15(4) for every changed packaging
//   Export       the catalogue, the registers, the results, the gaps and the missing evidence as CSV or JSON
//   Suppliers    the accounts of one supplier (create, block, renew) and the list of what the supplier still owes, with a
//                request text to copy. The product sends nothing.
//
// A control is drawn only for a role that holds the permission its route checks. The credential of a new supplier account is
// held in this component's state alone, shown once, and dropped when the person closes it, leaves the tab or signs out.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { translate } from './i18n.js';
import { permissionLabel } from './RoleMatrix.jsx';
import { describeRefusal, loadAllPages, shortId } from './registers-logic.js';
import { pagePath } from './paging.js';
import {
  ACCOUNT_NAME_MAX, IMPORT_LIMITS, MASTER_DATA_KINDS, REQUEST_LANGUAGES, VALID_DAYS,
  accountCreateBody, accountFormProblem, accountStatusKey, applyLock, checkOutcome, choiceProblem, copyText, decisionsFrom, differenceRows, differenceValue,
  CORRECTION_MASS_UNITS, CORRECTION_VOLUME_UNITS, correctionCsv, correctionProblem, emptyCorrection,
  emptyChoice, exportPath, fileProblem, filenameFrom, importableRegisters, newIdempotencyKey, refusalOf, requestPath, shownCredential, validDaysProblem, visibleTabs,
} from './exchange-logic.js';

const fill = (text, values = {}) => String(text).replace(/\{(\w+)\}/gu, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
const has = (locale, key) => translate(locale, key) !== key;
const keyOf = (id) => id.replaceAll('-', '_');

// The register a bulk file belongs to, named as the register screen names it.
const BULK_REGISTER_SCREEN = Object.freeze({
  'packaging-operators': 'packaging-operators', 'packaging-identification': 'identification', 'operator-verifications': 'operator-verifications',
  'chain-of-custody': 'chain-of-custody', 'packaging-markets': 'markets',
});
const registerTitle = (locale, key, fallback) => {
  const screen = BULK_REGISTER_SCREEN[key];
  return screen && has(locale, `rg_${keyOf(screen)}`) ? translate(locale, `rg_${keyOf(screen)}`) : fallback;
};
const labelOr = (locale, key, fallback) => (has(locale, key) ? translate(locale, key) : fallback);

// A file to the browser's download, under a name. The object address lives for the click only.
function saveBlob(blob, name, mime) {
  const link = window.document.createElement('a');
  link.href = URL.createObjectURL(new Blob([blob], { type: mime }));
  link.download = name;
  window.document.body.append(link); link.click(); link.remove();
  URL.revokeObjectURL(link.href);
}

// A failed download as the error shape the screens already describe (status, code, the body of the API).
async function failureOf(response) {
  let body = null;
  try { body = await response.json(); } catch { body = null; }
  return Object.assign(new Error(`Request failed: ${response.status}`), { status: response.status, code: body?.error?.code, body, correlationId: response.headers.get('x-correlation-id') || body?.error?.correlationId || null });
}

async function downloadFile(rawFetch, path, fallbackName, mime) {
  const response = await rawFetch(path);
  if (!response.ok) throw await failureOf(response);
  const blob = await response.blob();
  const name = filenameFrom(response.headers.get('content-disposition'), fallbackName);
  saveBlob(blob, name, mime);
  return name;
}

function useRead(api, path, deps, onExpired) {
  const [state, setState] = useState({ status: 'idle' });
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    if (!path) { setState({ status: 'idle' }); return undefined; }
    let active = true;
    setState({ status: 'loading' });
    api(path).then((body) => { if (active) setState({ status: 'ready', body }); }).catch((error) => {
      if (!active) return;
      if (error?.status === 401) onExpired?.(error);
      setState({ status: 'error', error });
    });
    return () => { active = false; };
  }, [...deps, reloads]); // eslint-disable-line react-hooks/exhaustive-deps
  return [state, () => setReloads((value) => value + 1)];
}

function Problem({ t, locale, error, testId = 'ex-problem' }) {
  const info = describeRefusal(error);
  return <div className="reg-problem" role="alert" data-testid={testId}>
    <strong>{t('exProblemTitle')}</strong>
    <p>{fill(t(info.key), { field: '' })}</p>
    <small>{info.code && <>{t('regErrCode')}: <code>{info.code}</code></>}{info.correlationId && <> · {t('supportReference')}: <code>{info.correlationId}</code></>}</small>
  </div>;
}

function Region({ label, testId, children }) {
  return <div className="table-wrap" role="region" tabIndex={0} aria-label={label} data-testid={testId}>{children}</div>;
}

// The list of rows a refused file or a refused change is answered with: row, column, code and the message of the API in the
// language of the screen. A row without a number (a header problem) shows a dash.
function RefusalTable({ t, refusal, testId }) {
  const hasFile = refusal.rows.some((item) => item.file);
  return <div className="reg-problem" role="alert" data-testid={testId}>
    <strong>{t('exRefusedTitle')}</strong>
    <p>{fill(t('exRefusedCounts'), { checked: refusal.checked ?? '—', total: refusal.total })}{refusal.total > refusal.shown ? ` ${fill(t('exRefusedShown'), { shown: refusal.shown })}` : ''}</p>
    <Region label={t('exRefusedTitle')} testId={`${testId}-rows`}>
      <table>
        <caption className="visually-hidden">{t('exRefusedTitle')}</caption>
        <thead><tr>
          {hasFile && <th scope="col">{t('exFile')}</th>}
          <th scope="col">{t('regImportRow')}</th><th scope="col">{t('regImportField')}</th><th scope="col">{t('regImportCode')}</th><th scope="col">{t('exMessage')}</th>
        </tr></thead>
        <tbody>{refusal.rows.map((item, index) => <tr key={index}>
          {hasFile && <td>{item.file ? <code>{item.file}</code> : '—'}</td>}
          <td>{item.row ?? '—'}</td>
          <td>{item.column ? <code>{item.column}</code> : '—'}</td>
          <td>{item.code ? <code>{item.code}</code> : '—'}</td>
          <td>{item.message ?? '—'}</td>
        </tr>)}</tbody>
      </table>
    </Region>
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// Import

function ImportTab({ t, locale, api, rawFetch, can, busy, onSessionEnded }) {
  const [registers, reloadRegisters] = useRead(api, '/v1/bulk/registers', [], onSessionEnded);
  const items = registers.status === 'ready' ? importableRegisters(registers.body.items, can) : [];
  const [registerKey, setRegisterKey] = useState('');
  const [file, setFile] = useState(null);
  const [key, setKey] = useState(null);
  const [check, setCheck] = useState(null);
  const [done, setDone] = useState(null);
  const [working, setWorking] = useState(false);
  const [templateResult, setTemplateResult] = useState('');
  const picker = useRef(null);
  const chosen = items.find((item) => item.key === registerKey) ?? null;
  const problem = fileProblem(file);

  useEffect(() => { if (!chosen && items.length > 0) setRegisterKey(items[0].key); }, [items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const reset = () => { setCheck(null); setDone(null); };
  const chooseRegister = (value) => { setRegisterKey(value); reset(); setTemplateResult(''); };
  const chooseFile = (event) => { const next = event.target.files?.[0] || null; setFile(next); setKey(next ? newIdempotencyKey() : null); reset(); };

  const send = async (dryRun) => {
    setWorking(true); reset();
    try {
      const body = await file.text();
      const headers = { 'content-type': 'text/csv' };
      if (!dryRun) headers['idempotency-key'] = key;
      const result = await api(`/v1/bulk/registers/${encodeURIComponent(chosen.key)}/import${dryRun ? '?dryRun=true' : ''}`, { method: 'POST', headers, body });
      if (dryRun) setCheck(checkOutcome(result));
      else setDone({ kind: 'done', imported: result.imported ?? null, replayed: result.replayed === true });
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      const refusal = refusalOf(error);
      if (dryRun) setCheck(refusal); else setDone(refusal);
    } finally { setWorking(false); }
  };

  const template = async () => {
    try {
      const name = await downloadFile(rawFetch, `/v1/bulk/registers/${encodeURIComponent(chosen.key)}/template.csv`, `openppwr-${chosen.key}-template.csv`, 'text/csv');
      setTemplateResult(fill(t('regDownloadDone'), { name }));
    } catch { setTemplateResult(t('regDownloadFailed')); }
  };

  if (registers.status === 'loading' || registers.status === 'idle') return <p className="table-empty" role="status" aria-busy="true">{t('regLoading')}</p>;
  if (registers.status === 'error') return <div><Problem t={t} locale={locale} error={registers.error} /><button type="button" className="quiet" onClick={reloadRegisters}>{t('regReload')}</button></div>;
  if (items.length === 0) return <p className="table-empty" role="status" data-testid="ex-import-none">{fill(t('exImportNone'), { permission: permissionLabel(locale, 'packaging:write') })}</p>;

  const limits = registers.body.limits ?? IMPORT_LIMITS;
  const checkedClean = check?.kind === 'valid';
  const lockCheck = lockOf({ precondition: !file ? 'regImportNeedsFile' : problem === 'tooLarge' ? 'regImportTooLarge' : problem === 'empty' ? 'regImportEmpty' : null, busy: busy || working });
  const lockImport = lockOf({ precondition: !file ? 'regImportNeedsFile' : !checkedClean ? 'exImportNeedsCheck' : done?.kind === 'done' ? 'exImportAlreadyDone' : null, busy: busy || working });

  return <div className="ex-tab" data-testid="ex-import">
    <p className="field-help">{fill(t('exImportHelp'), { rows: limits.maxRows ?? IMPORT_LIMITS.maxRows, size: (limits.maxBytes ?? IMPORT_LIMITS.maxBytes) / (1024 * 1024) })}</p>
    <div className="form-grid">
      <label htmlFor="ex-import-register">{t('exImportRegister')}
        <select id="ex-import-register" data-testid="ex-import-register" value={registerKey} onChange={(event) => chooseRegister(event.target.value)}>
          {items.map((item) => <option key={item.key} value={item.key}>{registerTitle(locale, item.key, item.title)}</option>)}
        </select>
      </label>
    </div>
    {chosen && <>
      <h3>{t('exColumns')}</h3>
      <p className="field-help">{t('exColumnsHelp')}</p>
      <Region label={t('exColumns')} testId="ex-import-columns">
        <table>
          <caption className="visually-hidden">{t('exColumns')}</caption>
          <thead><tr><th scope="col">{t('exColumnName')}</th><th scope="col">{t('exColumnType')}</th><th scope="col">{t('exColumnRequired')}</th><th scope="col">{t('exColumnValues')}</th></tr></thead>
          <tbody>{chosen.columns.map((column) => <tr key={column.name}>
            <td><code>{column.name}</code></td>
            <td>{labelOr(locale, `exType_${column.type}`, column.type)}</td>
            <td>{column.required ? t('regYes') : '—'}</td>
            <td>{Array.isArray(column.values) && column.values.length > 0 ? <span className="ex-values">{column.values.map((value) => <code key={value}>{value}</code>)}</span> : '—'}</td>
          </tr>)}</tbody>
        </table>
      </Region>
      <div className="actions">
        <button type="button" className="quiet" data-testid="ex-import-template" onClick={template}>{t('regImportTemplate')}</button>
        {templateResult && <small role="status" data-testid="ex-import-template-result">{templateResult}</small>}
      </div>
      <ReferenceIds t={t} locale={locale} api={api} onSessionEnded={onSessionEnded} />
      <label htmlFor="ex-import-file">{t('regImportFile')}
        <input id="ex-import-file" data-testid="ex-import-file" type="file" accept=".csv,text/csv" ref={picker} onChange={chooseFile} />
      </label>
      {key && <p className="field-help" data-testid="ex-import-key">{t('exImportKey')}: <code>{key}</code></p>}
      <div className="actions">
        <Locked t={t} id="ex-import-check" lock={lockCheck} onClick={() => send(true)}>{t('exCheck')}</Locked>
        <Locked t={t} id="ex-import-run" lock={lockImport} onClick={() => send(false)}>{t('regImportSend')}</Locked>
      </div>
      {checkedClean && <p className="sign-in-status ok" role="status" data-testid="ex-import-valid">{fill(t('exCheckValid'), { count: check.wouldImport ?? check.checked ?? '' })}</p>}
      {check?.kind === 'rows' && <RefusalTable t={t} refusal={check} testId="ex-import-errors" />}
      {check?.kind === 'other' && <Problem t={t} locale={locale} error={{ code: check.code, status: check.status, correlationId: check.correlationId }} testId="ex-import-failed" />}
      {done?.kind === 'done' && <p className="sign-in-status ok" role="status" data-testid="ex-import-done">{done.replayed ? t('exImportReplayed') : fill(t('exImportDone'), { count: done.imported ?? '' })}</p>}
      {done?.kind === 'rows' && <RefusalTable t={t} refusal={done} testId="ex-import-rejected" />}
      {done?.kind === 'other' && <Problem t={t} locale={locale} error={{ code: done.code, status: done.status, correlationId: done.correlationId }} testId="ex-import-failed" />}
    </>}
  </div>;
}

// The identifiers a file refers to. A person does not type a UUID into a form; a file needs them, so they are listed here with the
// name they belong to.
function ReferenceIds({ t, locale, api, onSessionEnded }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState({ status: 'idle' });
  useEffect(() => {
    if (!open || state.status !== 'idle') return undefined;
    let active = true;
    setState({ status: 'loading' });
    loadAllPages(api, (offset) => pagePath('/v1/economic-operators', { limit: 500, offset }), { isActive: () => active }).then((body) => {
      if (active && !body?.aborted) setState({ status: 'ready', items: body.items || [], truncated: Boolean(body.truncated) });
    }).catch((error) => { if (!active) return; if (error?.status === 401) onSessionEnded?.(error); setState({ status: 'error', error }); });
    return () => { active = false; };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return <details className="ex-reference" data-testid="ex-reference" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{t('exReferenceTitle')}</summary>
    <p className="field-help">{t('exReferenceHelp')}</p>
    {state.status === 'loading' && <p className="table-empty" role="status" aria-busy="true">{t('regLoading')}</p>}
    {state.status === 'error' && <Problem t={t} locale={locale} error={state.error} />}
    {state.status === 'ready' && (state.items.length === 0
      ? <p className="table-empty" role="status">{t('regNoOperator')}</p>
      : <Region label={t('exReferenceTitle')} testId="ex-reference-rows">
        <table>
          <caption className="visually-hidden">{t('exReferenceTitle')}</caption>
          <thead><tr><th scope="col">{t('rf_legalName')}</th><th scope="col">{t('exReferenceId')}</th></tr></thead>
          <tbody>{state.items.map((item) => <tr key={item.id}><td>{item.legalName}</td><td><code>{item.id}</code></td></tr>)}</tbody>
        </table>
      </Region>)}
  </details>;
}

// ---------------------------------------------------------------------------------------------------
// Master data

const KIND_LABEL = Object.freeze({ suppliers: 'exKind_suppliers', materials: 'exKind_materials', components: 'exKind_components', packaging: 'exKind_packaging', 'bom-lines': 'exKind_bom_lines' });

// The packaging list a correction is chosen from: every packaging record of the tenant, by name and reference, never a typed identifier.
function CorrectionForm({ t, locale, api, rows, onChange, onSessionEnded }) {
  const [options, setOptions] = useState(null);
  const [form, setForm] = useState(emptyCorrection());
  const [problem, setProblem] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const items = [];
        for (let offset = 0; offset < 2000; offset += 100) {
          const page = await api(pagePath('/v1/catalog/packaging', { offset, limit: 100 }));
          items.push(...(page.items ?? []));
          if (!page.hasMore) break;
        }
        if (active) setOptions(items.map((item) => ({ id: item.id, name: item.name })).sort((a, b) => String(a.id).localeCompare(String(b.id))));
      } catch (error) {
        if (error?.status === 401) onSessionEnded?.(error);
        if (active) { setOptions([]); setFailed(true); }
      }
    })();
    return () => { active = false; };
  }, [api, onSessionEnded]);

  const set = (name) => (event) => { setForm((current) => ({ ...current, [name]: event.target.value })); setProblem(null); };
  const add = () => {
    const found = correctionProblem(form);
    if (found) { setProblem(found); return; }
    onChange([...rows.filter((row) => row.id !== form.id), form]);
    setForm(emptyCorrection());
  };

  return <fieldset className="reg-group ex-correction" data-testid="ex-correction">
    <legend>{t('exCorrTitle')}</legend>
    <p className="field-help">{t('exCorrHelp')}</p>
    <div className="form-grid">
      <label htmlFor="ex-corr-packaging">{t('exCorrPackaging')}
        <select id="ex-corr-packaging" data-testid="ex-corr-packaging" value={form.id} onChange={set('id')}>
          <option value="">{t('regChoose')}</option>
          {(options ?? []).map((item) => <option key={item.id} value={item.id}>{item.name} ({item.id})</option>)}
        </select>
      </label>
      <label htmlFor="ex-corr-mass">{t('exCorrMass')}
        <input id="ex-corr-mass" data-testid="ex-corr-mass" inputMode="decimal" autoComplete="off" value={form.massValue} onChange={set('massValue')} />
      </label>
      <label htmlFor="ex-corr-mass-unit">{t('exCorrMassUnit')}
        <select id="ex-corr-mass-unit" data-testid="ex-corr-mass-unit" value={form.massUnit} onChange={set('massUnit')}>{CORRECTION_MASS_UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select>
      </label>
      <label htmlFor="ex-corr-volume">{t('exCorrVolume')}
        <input id="ex-corr-volume" data-testid="ex-corr-volume" inputMode="decimal" autoComplete="off" value={form.volumeValue} onChange={set('volumeValue')} />
      </label>
      <label htmlFor="ex-corr-volume-unit">{t('exCorrVolumeUnit')}
        <select id="ex-corr-volume-unit" data-testid="ex-corr-volume-unit" value={form.volumeUnit} onChange={set('volumeUnit')}>{CORRECTION_VOLUME_UNITS.map((unit) => <option key={unit} value={unit}>{unit}</option>)}</select>
      </label>
      <label htmlFor="ex-corr-content">{t('exCorrContent')}
        <input id="ex-corr-content" data-testid="ex-corr-content" inputMode="decimal" autoComplete="off" value={form.contentVolumeCm3} onChange={set('contentVolumeCm3')} />
      </label>
    </div>
    {failed && <p className="reg-problem" role="alert">{t('exCorrLoadFailed')}</p>}
    {problem && <p className="reg-problem" role="alert" tabIndex={-1} data-testid="ex-corr-problem">{t(problem)}</p>}
    <div className="actions"><button type="button" className="quiet" data-testid="ex-corr-add" onClick={add}>{t('exCorrAdd')}</button></div>
    {rows.length > 0 && <>
      <p role="status" data-testid="ex-corr-count">{fill(t('exCorrRows'), { count: rows.length })} <small>{t('exCorrOverrides')}</small></p>
      <ul className="ex-corr-list" data-testid="ex-corr-list">{rows.map((row) => <li key={row.id}>
        <code>{row.id}</code>{row.massValue && <> {t('exCorrMass')}: {row.massValue} {row.massUnit}</>}{row.volumeValue && <> {t('exCorrVolume')}: {row.volumeValue} {row.volumeUnit}</>}{row.contentVolumeCm3 && <> {t('exCorrContent')}: {row.contentVolumeCm3}</>}
        {' '}<button type="button" className="quiet" data-testid={`ex-corr-remove-${row.id}`} onClick={() => onChange(rows.filter((other) => other.id !== row.id))}>{t('exCorrRemove')}</button>
      </li>)}</ul>
    </>}
  </fieldset>;
}

export function MasterDataTab({ t, locale, api, rawFetch, can, busy, onSessionEnded }) {
  const [files, setFiles] = useState({});
  const [key, setKey] = useState(null);
  const [preview, setPreview] = useState(null);
  const [choices, setChoices] = useState({});
  const [confirmed, setConfirmed] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const [working, setWorking] = useState(false);
  const [templateResult, setTemplateResult] = useState('');
  const [corrections, setCorrections] = useState([]);
  // The rows typed on this screen are the packaging file of the update and replace a packaging file that was chosen.
  const effective = useMemo(() => (corrections.length ? { ...files, packaging: new File([correctionCsv(corrections)], 'packaging-correction.csv', { type: 'text/csv' }) } : files), [files, corrections]);

  const chosenKinds = MASTER_DATA_KINDS.filter((kind) => effective[kind]);
  const problems = chosenKinds.map((kind) => fileProblem(effective[kind])).filter(Boolean);
  const packagingIds = preview?.packagingNeedingDecision?.map((item) => item.packagingId) ?? [];
  const invalidate = () => { setPreview(null); setChoices({}); setConfirmed(false); setOutcome(null); };

  const chooseFile = (kind, event) => {
    const next = event.target.files?.[0] || null;
    setFiles((current) => ({ ...current, [kind]: next }));
    setKey(newIdempotencyKey());
    invalidate();
  };

  const readFiles = async () => {
    const body = {};
    for (const kind of chosenKinds) body[kind] = await effective[kind].text();
    return body;
  };

  const post = async (payload, headers = {}) => api('/v1/master-data/imports', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });

  const runPreview = async () => {
    setWorking(true); invalidate();
    try {
      const result = await post({ dryRun: true, files: await readFiles() });
      setPreview(result);
      setChoices(Object.fromEntries((result.packagingNeedingDecision || []).map((item) => [item.packagingId, emptyChoice()])));
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setOutcome(refusalOf(error));
    } finally { setWorking(false); }
  };

  const apply = async () => {
    const decisions = decisionsFrom(packagingIds, choices);
    if (decisions === null) return;
    setWorking(true); setOutcome(null);
    try {
      const result = await post({ files: await readFiles(), decisions }, { 'idempotency-key': key });
      setOutcome({ kind: 'done', replayed: result.replayed === true, counts: result.counts ?? preview?.counts ?? null });
      setPreview(null); setChoices({}); setConfirmed(false);
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setOutcome(refusalOf(error));
    } finally { setWorking(false); }
  };

  const template = async (kind) => {
    try {
      const name = await downloadFile(rawFetch, `/v1/master-data/files/${encodeURIComponent(kind)}/template.csv`, `openppwr-master-data-${kind}-template.csv`, 'text/csv');
      setTemplateResult(fill(t('regDownloadDone'), { name }));
    } catch { setTemplateResult(t('regDownloadFailed')); }
  };

  const changeCorrections = (next) => { setCorrections(next); setKey(newIdempotencyKey()); invalidate(); };

  const setChoice = (id, name, value) => { setChoices((current) => ({ ...current, [id]: { ...(current[id] ?? emptyChoice()), [name]: value } })); setConfirmed(false); };
  const applyToAll = () => {
    const first = choices[packagingIds[0]];
    if (!first || choiceProblem(first) !== null) return;
    setChoices(Object.fromEntries(packagingIds.map((id) => [id, { ...first }])));
    setConfirmed(false);
  };

  const previewLock = lockOf({ precondition: chosenKinds.length === 0 ? 'exMasterNeedsFile' : problems.includes('tooLarge') ? 'regImportTooLarge' : problems.includes('empty') ? 'regImportEmpty' : null, busy: busy || working });
  const mayDecide = can('gap:manage');
  const applyReason = applyLock({ previewed: Boolean(preview), packagingIds, choices, confirmed }) || (packagingIds.length > 0 && !mayDecide ? 'exApplyNeedsGapManage' : null);
  const rows = preview ? differenceRows(preview.differences) : [];
  const counts = preview?.counts ?? null;
  const totalChanges = counts ? Object.values(counts.created ?? {}).reduce((sum, n) => sum + n, 0) + Object.values(counts.updated ?? {}).reduce((sum, n) => sum + n, 0) : 0;

  return <div className="ex-tab" data-testid="ex-master">
    <p className="field-help">{t('exMasterHelp')}</p>
    {mayDecide
      ? <p className="field-help" role="status" data-testid="ex-master-role" data-may-save="yes">{t('exMasterRoleCan')}</p>
      : <p className="reg-problem" role="status" data-testid="ex-master-role" data-may-save="no">{fill(t('exMasterRoleCannot'), { permission: permissionLabel(locale, 'gap:manage') })}</p>}
    <p className="results-notice" data-testid="ex-master-notice">{t('exMasterNotice')}</p>
    <fieldset className="reg-group">
      <legend>{t('exMasterFiles')}</legend>
      <p className="field-help">{t('exMasterFilesHelp')}</p>
      <div className="form-grid">
        {MASTER_DATA_KINDS.map((kind) => <div key={kind} className="ex-file-row">
          <label htmlFor={`ex-master-file-${kind}`}>{t(KIND_LABEL[kind])}
            <input id={`ex-master-file-${kind}`} data-testid={`ex-master-file-${kind}`} type="file" accept=".csv,text/csv" onChange={(event) => chooseFile(kind, event)} />
          </label>
          <button type="button" className="quiet" data-testid={`ex-master-template-${kind}`} onClick={() => template(kind)}>{t('exTemplateOf')}</button>
        </div>)}
      </div>
      {templateResult && <small role="status" data-testid="ex-master-template-result">{templateResult}</small>}
    </fieldset>
    <CorrectionForm t={t} locale={locale} api={api} rows={corrections} onChange={changeCorrections} onSessionEnded={onSessionEnded} />
    <div className="actions"><Locked t={t} id="ex-master-preview" lock={previewLock} onClick={runPreview}>{t('exMasterPreview')}</Locked></div>

    {outcome?.kind === 'rows' && <RefusalTable t={t} refusal={outcome} testId="ex-master-errors" />}
    {outcome?.kind === 'decisions' && <div className="reg-problem" role="alert" data-testid="ex-master-decisions-missing">
      <strong>{t('exDecisionsMissingTitle')}</strong>
      <p>{t('exDecisionsMissingText')}</p>
      <ul>{outcome.missing.map((id) => <li key={id}><code>{id}</code></li>)}</ul>
    </div>}
    {outcome?.kind === 'other' && <Problem t={t} locale={locale} error={{ code: outcome.code, status: outcome.status, correlationId: outcome.correlationId }} testId="ex-master-failed" />}
    {outcome?.kind === 'done' && <div className="sign-in-status ok" role="status" data-testid="ex-master-done">
      <p>{outcome.replayed ? t('exMasterReplayed') : t('exMasterDone')}</p>
      {outcome.counts && <p>{fill(t('exMasterDoneCounts'), { created: Object.values(outcome.counts.created ?? {}).reduce((sum, n) => sum + n, 0), updated: Object.values(outcome.counts.updated ?? {}).reduce((sum, n) => sum + n, 0), versions: outcome.counts.bomVersionsCreated ?? 0 })}</p>}
    </div>}

    {preview && <section className="ex-preview" aria-labelledby="ex-preview-title" data-testid="ex-master-preview-result">
      <h3 id="ex-preview-title">{t('exPreviewTitle')}</h3>
      <p className="results-notice" role="status">{t('exPreviewNothingSaved')}</p>
      {counts && <dl className="doc-meta" data-testid="ex-master-counts">
        <dt>{t('exCountsCreated')}</dt><dd>{Object.entries(counts.created ?? {}).map(([name, n]) => `${labelOr(locale, `exCount_${name}`, name)}: ${n}`).join(' · ')}</dd>
        <dt>{t('exCountsUpdated')}</dt><dd>{Object.entries(counts.updated ?? {}).map(([name, n]) => `${labelOr(locale, `exCount_${name}`, name)}: ${n}`).join(' · ')}</dd>
        <dt>{t('exCountsBomVersions')}</dt><dd>{counts.bomVersionsCreated ?? 0}</dd>
        <dt>{t('exCountsUnchanged')}</dt><dd>{typeof counts.unchanged === 'number' ? counts.unchanged : Object.values(counts.unchanged ?? {}).reduce((sum, n) => sum + (typeof n === 'number' ? n : 0), 0)}</dd>
      </dl>}
      {totalChanges === 0 && rows.length === 0
        ? <p className="table-empty" role="status" data-testid="ex-master-nochange">{t('exPreviewNoChange')}</p>
        : <>
          <h4>{t('exDifferences')}</h4>
          <p className="field-help">{t('exDifferencesHelp')}</p>
          <Region label={t('exDifferences')} testId="ex-master-differences">
            <table>
              <caption className="visually-hidden">{t('exDifferences')}</caption>
              <thead><tr><th scope="col">{t('exEntity')}</th><th scope="col">{t('exRecord')}</th><th scope="col">{t('exAction')}</th><th scope="col">{t('exField')}</th><th scope="col">{t('exBefore')}</th><th scope="col">{t('exAfter')}</th></tr></thead>
              <tbody>{rows.map((row, index) => <tr key={index}>
                <td>{labelOr(locale, `exEntity_${row.entity}`, row.entity)}</td>
                <td><code>{row.id ?? '—'}</code>{row.packagingId && row.entity === 'bill_of_materials' && <small className="ex-sub"> {t('regPackaging')}: <code>{row.packagingId}</code></small>}</td>
                <td><span className="badge">{labelOr(locale, `exAction_${row.action}`, row.action)}</span></td>
                <td>{row.field === null ? '—' : String(row.field).startsWith('line:') ? <><code>{String(row.field).slice(5)}</code> <small>{labelOr(locale, `exLine_${row.change}`, row.change)}</small></> : <><code>{row.field}</code>{has(locale, `exFld_${row.field}`) && <small className="ex-sub">{translate(locale, `exFld_${row.field}`)}</small>}</>}</td>
                <td>{differenceValue(row.before) ?? <em className="reg-unset">{t('regUnset')}</em>}</td>
                <td>{differenceValue(row.after) ?? <em className="reg-unset">{t('regUnset')}</em>}</td>
              </tr>)}</tbody>
            </table>
          </Region>
          {preview.differencesTruncated && <p className="field-help" data-testid="ex-master-truncated">{fill(t('exDifferencesTruncated'), { shown: rows.length, total: preview.differencesTotal })}</p>}
        </>}

      {packagingIds.length > 0 && <fieldset className="reg-group ex-decisions" data-testid="ex-master-decisions">
        <legend>{t('exDecisionTitle')}</legend>
        <p className="field-help">{t('exDecisionHelp')}</p>
        {packagingIds.length > 1 && <div className="actions"><Locked t={t} id="ex-decision-all" className="quiet" lock={lockOf({ precondition: !choices[packagingIds[0]] || choiceProblem(choices[packagingIds[0]]) !== null ? 'exDecisionAllNeeds' : null })} onClick={applyToAll}>{t('exDecisionAll')}</Locked><small>{t('exDecisionAllHelp')}</small></div>}
        {preview.packagingNeedingDecision.map((item) => {
          const choice = choices[item.packagingId] ?? emptyChoice();
          const problem = choiceProblem(choice);
          return <fieldset key={item.packagingId} className="reg-row ex-decision" data-testid={`ex-decision-${item.packagingId}`}>
            <legend>{t('regPackaging')}: <code>{item.packagingId}</code></legend>
            <p className="field-help">{t('exDecisionReasons')}: {item.reasons.map((reason) => { const [kind, ...rest] = String(reason).split(':'); const named = labelOr(locale, `exReason_${kind}`, kind); return rest.length ? `${named} ${rest.join(':')}` : named; }).join(', ')}</p>
            <div className="form-grid">
              <label htmlFor={`ex-affected-${item.packagingId}`}>{t('exDecisionAffected')}
                <select id={`ex-affected-${item.packagingId}`} data-testid={`ex-affected-${item.packagingId}`} value={choice.affected} aria-required="true" onChange={(event) => setChoice(item.packagingId, 'affected', event.target.value)}>
                  <option value="">{t('regChoose')}</option><option value="yes">{t('regYes')}</option><option value="no">{t('regNo')}</option>
                </select>
              </label>
              <label htmlFor={`ex-reassess-${item.packagingId}`}>{t('exDecisionReassess')}
                <select id={`ex-reassess-${item.packagingId}`} data-testid={`ex-reassess-${item.packagingId}`} value={choice.reassess} aria-required="true" onChange={(event) => setChoice(item.packagingId, 'reassess', event.target.value)}>
                  <option value="">{t('regChoose')}</option><option value="yes">{t('regYes')}</option><option value="no">{t('regNo')}</option>
                </select>
              </label>
            </div>
            {problem === 'contradiction' && <p className="reg-problem" role="alert" data-testid={`ex-contradiction-${item.packagingId}`}>{t('exDecisionContradiction')}</p>}
          </fieldset>;
        })}
      </fieldset>}

      {!(totalChanges === 0 && rows.length === 0 && packagingIds.length === 0) && <>
      <label className="reg-inline ex-confirm" htmlFor="ex-master-confirm">
        <input id="ex-master-confirm" data-testid="ex-master-confirm" type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} /> {t('exConfirmWrite')}
      </label>
      <div className="actions"><Locked t={t} id="ex-master-apply" lock={lockOf({ precondition: applyReason, busy: busy || working })} onClick={apply}>{t('exMasterApply')}</Locked></div>
      </>}
    </section>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// Export

function ExportTab({ t, locale, api, rawFetch, can, identity, busy, onSessionEnded }) {
  const [list, reload] = useRead(api, '/v1/bulk/exports', [], onSessionEnded);
  const staff = can('read');
  const [suppliers] = useRead(api, staff ? pagePath('/v1/catalog/suppliers', { limit: 500 }) : null, [staff], onSessionEnded);
  const [supplierId, setSupplierId] = useState('');
  const [results, setResults] = useState({});
  const [working, setWorking] = useState('');

  const run = async (resource, format) => {
    setWorking(`${resource.resource}-${format}`);
    try {
      const name = await downloadFile(rawFetch, exportPath(resource.resource, { format, supplierId: resource.scopedToSupplier ? supplierId : '' }), `openppwr-${resource.resource}.${format}`, format === 'json' ? 'application/json' : 'text/csv');
      setResults((current) => ({ ...current, [resource.resource]: { kind: 'done', name } }));
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setResults((current) => ({ ...current, [resource.resource]: { kind: 'failed', error } }));
    } finally { setWorking(''); }
  };

  if (list.status === 'loading' || list.status === 'idle') return <p className="table-empty" role="status" aria-busy="true">{t('regLoading')}</p>;
  if (list.status === 'error') return <div><Problem t={t} locale={locale} error={list.error} /><button type="button" className="quiet" onClick={reload}>{t('regReload')}</button></div>;
  const items = list.body.items || [];
  const supplierItems = suppliers.status === 'ready' ? suppliers.body.items || [] : [];
  return <div className="ex-tab" data-testid="ex-export">
    <p className="field-help">{fill(t('exExportHelp'), { rows: list.body.maxRowsWithoutPaging ?? '' })}</p>
    {staff && <div className="form-grid">
      <label htmlFor="ex-export-supplier">{t('exExportSupplier')}
        <select id="ex-export-supplier" data-testid="ex-export-supplier" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
          <option value="">{t('exExportAllSuppliers')}</option>
          {supplierItems.map((item) => <option key={item.id} value={item.id}>{item.name ? `${item.name} (${item.id})` : item.id}</option>)}
        </select>
        <small className="field-help">{t('exExportSupplierHelp')}</small>
      </label>
    </div>}
    {!staff && identity?.supplierId && <p className="field-help" data-testid="ex-export-own">{t('exExportOwnOnly')}</p>}
    {items.length === 0 ? <p className="table-empty" role="status">{t('exExportNone')}</p>
      : <Region label={t('exTabExport')} testId="ex-export-table">
        <table>
          <caption className="visually-hidden">{t('exTabExport')}</caption>
          <thead><tr><th scope="col">{t('exExportResource')}</th><th scope="col">{t('exExportColumns')}</th><th scope="col">{t('exExportScope')}</th><th scope="col">{t('regActions')}</th></tr></thead>
          <tbody>{items.map((item) => {
            const result = results[item.resource];
            return <tr key={item.resource} data-testid={`ex-export-${item.resource}`}>
              <td><strong>{labelOr(locale, `exExport_${keyOf(item.resource)}`, item.resource)}</strong></td>
              <td><span className="ex-values">{item.columns.map((column) => <code key={column}>{column}</code>)}</span></td>
              <td>{item.scopedToSupplier ? t('exExportScopeSupplier') : t('exExportScopeTenant')}</td>
              <td className="row-actions">
                <Locked t={t} id={`ex-export-${item.resource}-csv`} className="quiet" lock={lockOf({ busy: busy || working !== '' })} onClick={() => run(item, 'csv')}>CSV</Locked>
                <Locked t={t} id={`ex-export-${item.resource}-json`} className="quiet" lock={lockOf({ busy: busy || working !== '' })} onClick={() => run(item, 'json')}>JSON</Locked>
                {result?.kind === 'done' && <small role="status" data-testid={`ex-export-${item.resource}-done`}>{fill(t('regDownloadDone'), { name: result.name })}</small>}
                {result?.kind === 'failed' && <small role="alert" data-testid={`ex-export-${item.resource}-failed`}>{result.error?.status === 413 ? t('exExportTooLarge') : t(describeRefusal(result.error).key).replace('{field}', '')}</small>}
              </td>
            </tr>;
          })}</tbody>
        </table>
      </Region>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// Suppliers: what a supplier owes, the request text, and the accounts

function SupplierPicker({ t, locale, api, identity, can, value, onChange, onSessionEnded }) {
  const staff = can('read');
  const [suppliers] = useRead(api, staff ? pagePath('/v1/catalog/suppliers', { limit: 500 }) : null, [staff], onSessionEnded);
  const items = suppliers.status === 'ready' ? suppliers.body.items || [] : [];
  useEffect(() => { if (!staff && identity?.supplierId && value !== identity.supplierId) onChange(identity.supplierId); }, [staff, identity?.supplierId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!staff) return identity?.supplierId ? <p className="field-help" data-testid="ex-supplier-own">{fill(t('exSupplierOwn'), { id: identity.supplierId })}</p> : <p className="table-empty" role="status">{t('exSupplierNone')}</p>;
  if (suppliers.status === 'error') return <Problem t={t} locale={locale} error={suppliers.error} />;
  if (suppliers.status === 'ready' && items.length === 0) return <p className="table-empty" role="status" data-testid="ex-supplier-empty">{t('exSupplierNone')}</p>;
  return <div className="form-grid">
    <label htmlFor="ex-supplier">{t('exSupplier')}
      <select id="ex-supplier" data-testid="ex-supplier" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{t('regChoose')}</option>
        {items.map((item) => <option key={item.id} value={item.id}>{item.name ? `${item.name} (${item.id})` : item.id}</option>)}
      </select>
    </label>
  </div>;
}

function MissingEvidence({ t, locale, api, rawFetch, supplierId, busy, onSessionEnded }) {
  const [list, reload] = useRead(api, supplierId ? requestPath(supplierId, { format: 'json' }) : null, [supplierId], onSessionEnded);
  const [language, setLanguage] = useState(REQUEST_LANGUAGES.includes(locale) ? locale : 'en');
  const [requestText, setRequestText] = useState(null);
  const [copied, setCopied] = useState('');
  const [csvResult, setCsvResult] = useState('');
  useEffect(() => { setRequestText(null); setCopied(''); setCsvResult(''); }, [supplierId]);

  const showText = async () => {
    try {
      const response = await rawFetch(requestPath(supplierId, { format: 'text', lang: language }));
      if (!response.ok) throw await failureOf(response);
      setRequestText({ kind: 'text', text: await response.text(), language });
      setCopied('');
    } catch (error) { if (error?.status === 401) onSessionEnded?.(error); setRequestText({ kind: 'failed', error }); }
  };
  const csv = async () => {
    try {
      const name = await downloadFile(rawFetch, requestPath(supplierId, { format: 'csv' }), 'openppwr-missing-evidence.csv', 'text/csv');
      setCsvResult(fill(t('regDownloadDone'), { name }));
    } catch { setCsvResult(t('regDownloadFailed')); }
  };
  const copy = async () => setCopied((await copyText(requestText.text)) ? 'done' : 'failed');

  if (!supplierId) return <p className="table-empty" role="status" data-testid="ex-missing-select">{t('exSupplierSelect')}</p>;
  if (list.status === 'loading' || list.status === 'idle') return <p className="table-empty" role="status" aria-busy="true">{t('regLoading')}</p>;
  if (list.status === 'error') return <div><Problem t={t} locale={locale} error={list.error} /><button type="button" className="quiet" onClick={reload}>{t('regReload')}</button></div>;
  const items = list.body.items || [];
  return <div data-testid="ex-missing">
    <p className="field-help" data-testid="ex-missing-count">{fill(t(items.length === 0 ? 'exMissingNone' : 'exMissingCount'), { count: items.length, supplier: list.body.supplierName ?? supplierId })}</p>
    {list.body.truncated && <p className="field-help" data-testid="ex-missing-truncated">{fill(t('exMissingTruncated'), { count: items.length })}</p>}
    {items.length > 0 && <Region label={t('exMissingTitle')} testId="ex-missing-rows">
      <table>
        <caption className="visually-hidden">{t('exMissingTitle')}</caption>
        <thead><tr><th scope="col">{t('regPackaging')}</th><th scope="col">{t('exEvidenceType')}</th><th scope="col">{t('exMissingRule')}</th><th scope="col">{t('exMissingState')}</th></tr></thead>
        <tbody>{items.map((item) => <tr key={item.requirement_id}>
          <td>{item.packaging_name ?? '—'} <small className="ex-sub"><code>{item.packaging_id}</code></small></td>
          <td><code>{item.evidence_type}</code></td>
          <td><code>{item.rule_id}</code></td>
          <td><span className="badge">{labelOr(locale, `exMissingState_${item.state}`, item.state)}</span></td>
        </tr>)}</tbody>
      </table>
    </Region>}
    <div className="actions">
      <Locked t={t} id="ex-missing-csv" className="quiet" lock={lockOf({ busy })} onClick={csv}>{t('exMissingCsv')}</Locked>
      {csvResult && <small role="status" data-testid="ex-missing-csv-result">{csvResult}</small>}
    </div>
    <h3>{t('exRequestTitle')}</h3>
    <p className="field-help">{t('exRequestHelp')}</p>
    <div className="form-grid">
      <label htmlFor="ex-request-lang">{t('exRequestLanguage')}
        <select id="ex-request-lang" data-testid="ex-request-lang" value={language} onChange={(event) => { setLanguage(event.target.value); setRequestText(null); }}>
          {REQUEST_LANGUAGES.map((item) => <option key={item} value={item}>{t(`exLanguage_${item}`)}</option>)}
        </select>
      </label>
    </div>
    <div className="actions"><button type="button" data-testid="ex-request-show" onClick={showText}>{t('exRequestShow')}</button></div>
    {requestText?.kind === 'failed' && <Problem t={t} locale={locale} error={requestText.error} testId="ex-request-failed" />}
    {requestText?.kind === 'text' && <div className="ex-request" data-testid="ex-request">
      <label htmlFor="ex-request-text">{t('exRequestText')}
        <textarea id="ex-request-text" data-testid="ex-request-text" readOnly rows={14} lang={requestText.language} value={requestText.text} />
      </label>
      <div className="actions">
        <button type="button" data-testid="ex-request-copy" onClick={copy}>{t('exRequestCopy')}</button>
        {copied === 'done' && <small role="status" data-testid="ex-request-copied">{t('exRequestCopied')}</small>}
        {copied === 'failed' && <small role="alert" data-testid="ex-request-copy-failed">{t('exRequestCopyFailed')}</small>}
      </div>
      <p className="field-help">{t('exRequestSendNote')}</p>
    </div>}
  </div>;
}

// The credential of a supplier account, once. It is the only place the value exists: not in the address, not in the activity log, not
// in browser storage. It leaves memory when this component unmounts or the person closes it, and after five idle minutes.
const CREDENTIAL_SHOWN_MS = 5 * 60 * 1000;

function CredentialOnce({ t, locale, shown, onClose }) {
  const [copied, setCopied] = useState('');
  useEffect(() => {
    const timer = setTimeout(onClose, CREDENTIAL_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [shown]); // eslint-disable-line react-hooks/exhaustive-deps
  const copy = async () => setCopied((await copyText(shown.credential)) ? 'done' : 'failed');
  return <section className="ex-credential reg-doc-banner blocking" aria-labelledby="ex-credential-title" data-testid="ex-credential-panel">
    <h4 id="ex-credential-title">{t('exCredentialTitle')}</h4>
    <p><strong>{t('exCredentialOnce')}</strong></p>
    <p>{t('exCredentialHelp')}</p>
    {shown.displayName && <p className="field-help">{t('exAccountName')}: {shown.displayName}</p>}
    <p><code className="ex-secret" data-testid="ex-credential" tabIndex={0}>{shown.credential}</code></p>
    {shown.expiresAt && <p className="field-help">{t('exAccountExpires')}: <time dateTime={shown.expiresAt}>{new Date(shown.expiresAt).toLocaleString(locale)}</time></p>}
    <div className="actions">
      <button type="button" data-testid="ex-credential-copy" onClick={copy}>{t('exRequestCopy')}</button>
      <button type="button" className="quiet" data-testid="ex-credential-close" onClick={onClose}>{t('exCredentialClose')}</button>
      {copied === 'done' && <small role="status">{t('exRequestCopied')}</small>}
      {copied === 'failed' && <small role="alert">{t('exRequestCopyFailed')}</small>}
    </div>
  </section>;
}

function Accounts({ t, locale, api, supplierId, busy, onSessionEnded }) {
  const [list, reload] = useRead(api, supplierId ? `/v1/suppliers/${encodeURIComponent(supplierId)}/accounts` : null, [supplierId], onSessionEnded);
  const [form, setForm] = useState({ displayName: '', validDays: String(VALID_DAYS.standard) });
  const [shown, setShown] = useState(null);
  const [step, setStep] = useState(null);
  const [renewDays, setRenewDays] = useState(String(VALID_DAYS.standard));
  const [message, setMessage] = useState(null);
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState(null);
  useEffect(() => { setShown(null); setStep(null); setMessage(null); setProblem(null); }, [supplierId]);
  const close = useCallback(() => setShown(null), []);

  const formProblem = accountFormProblem(form);
  const perform = async (operation) => {
    setWorking(true); setProblem(null); setMessage(null);
    try { await operation(); reload(); } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setProblem(error);
    } finally { setWorking(false); }
  };
  const create = () => perform(async () => {
    const answer = await api(`/v1/suppliers/${encodeURIComponent(supplierId)}/accounts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(accountCreateBody(form)) });
    setShown(shownCredential(answer));
    setForm({ displayName: '', validDays: String(VALID_DAYS.standard) });
  });
  const block = (identityId) => perform(async () => {
    await api(`/v1/supplier-accounts/${encodeURIComponent(identityId)}/block`, { method: 'POST' });
    setStep(null); setShown(null); setMessage('exAccountBlocked');
  });
  const renew = (identityId) => perform(async () => {
    const answer = await api(`/v1/supplier-accounts/${encodeURIComponent(identityId)}/renew`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ validDays: Number(renewDays) }) });
    setStep(null); setShown(shownCredential(answer)); setMessage('exAccountRenewed');
  });

  if (!supplierId) return <p className="table-empty" role="status" data-testid="ex-accounts-select">{t('exSupplierSelect')}</p>;
  if (list.status === 'loading' || list.status === 'idle') return <p className="table-empty" role="status" aria-busy="true">{t('regLoading')}</p>;
  if (list.status === 'error') return <div><Problem t={t} locale={locale} error={list.error} testId="ex-accounts-error" /><button type="button" className="quiet" onClick={reload}>{t('regReload')}</button></div>;
  const items = list.body.items || [];
  const active = items.filter((item) => item.status === 'active').length;
  const atLimit = typeof list.body.maxActiveAccounts === 'number' && active >= list.body.maxActiveAccounts;
  const createLock = lockOf({ precondition: formProblem ?? (atLimit ? 'exAccountLimit' : null), busy: busy || working });

  return <div data-testid="ex-accounts">
    <p className="field-help">{fill(t('exAccountsHelp'), { supplier: list.body.supplierName ?? supplierId, limit: list.body.maxActiveAccounts ?? '' })}</p>
    {shown && <CredentialOnce t={t} locale={locale} shown={shown} onClose={close} />}
    {message && !shown && <p className="sign-in-status ok" role="status" data-testid="ex-accounts-message">{t(message)}</p>}
    {problem && <Problem t={t} locale={locale} error={problem} testId="ex-accounts-failed" />}
    {items.length === 0 ? <p className="table-empty" role="status" data-testid="ex-accounts-empty">{t('exAccountsEmpty')}</p>
      : <Region label={t('exAccountsTitle')} testId="ex-accounts-rows">
        <table>
          <caption className="visually-hidden">{t('exAccountsTitle')}</caption>
          <thead><tr><th scope="col">{t('exAccountName')}</th><th scope="col">{t('exAccountStatus')}</th><th scope="col">{t('exAccountExpires')}</th><th scope="col">{t('exAccountCreated')}</th><th scope="col">{t('regActions')}</th></tr></thead>
          <tbody>{items.map((item) => <tr key={item.identityId} data-testid={`ex-account-${item.identityId}`}>
            <td>{item.displayName}</td>
            <td><span className="badge" data-status={item.status}>{t(accountStatusKey(item.status))}</span></td>
            <td><time dateTime={item.credentialExpiresAt}>{new Date(item.credentialExpiresAt).toLocaleString(locale)}</time></td>
            <td><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleDateString(locale)}</time></td>
            <td className="row-actions">
              {step?.id === item.identityId && step.action === 'block'
                ? <span className="ex-confirm-step" role="group" aria-label={t('exAccountBlock')}>
                  <span>{fill(t('exAccountBlockAsk'), { name: item.displayName })}</span>
                  <Locked t={t} id={`ex-block-confirm-${item.identityId}`} className="danger" lock={lockOf({ busy: busy || working })} onClick={() => block(item.identityId)}>{t('exAccountBlockConfirm')}</Locked>
                  <button type="button" className="quiet" onClick={() => setStep(null)}>{t('regCancel')}</button>
                </span>
                : step?.id === item.identityId && step.action === 'renew'
                  ? <span className="ex-confirm-step" role="group" aria-label={t('exAccountRenew')}>
                    <label htmlFor={`ex-renew-days-${item.identityId}`}>{t('exAccountDays')}
                      <input id={`ex-renew-days-${item.identityId}`} data-testid={`ex-renew-days-${item.identityId}`} inputMode="numeric" maxLength={3} value={renewDays} onChange={(event) => setRenewDays(event.target.value)} aria-invalid={validDaysProblem(renewDays) !== null} />
                    </label>
                    <Locked t={t} id={`ex-renew-confirm-${item.identityId}`} lock={lockOf({ precondition: validDaysProblem(renewDays), busy: busy || working })} onClick={() => renew(item.identityId)}>{t('exAccountRenewConfirm')}</Locked>
                    <button type="button" className="quiet" onClick={() => setStep(null)}>{t('regCancel')}</button>
                  </span>
                  : <>
                    {item.status === 'active' && <Locked t={t} id={`ex-block-${item.identityId}`} className="quiet" lock={lockOf({ busy: busy || working })} onClick={() => { setStep({ id: item.identityId, action: 'block' }); setShown(null); }}>{t('exAccountBlock')}</Locked>}
                    <Locked t={t} id={`ex-renew-${item.identityId}`} className="quiet" lock={lockOf({ busy: busy || working })} onClick={() => { setStep({ id: item.identityId, action: 'renew' }); setShown(null); }}>{t('exAccountRenew')}</Locked>
                  </>}
            </td>
          </tr>)}</tbody>
        </table>
      </Region>}
    <fieldset className="reg-group" data-testid="ex-account-form">
      <legend>{t('exAccountCreate')}</legend>
      <p className="field-help">{t('exAccountCreateHelp')}</p>
      <div className="form-grid">
        <label htmlFor="ex-account-name">{t('exAccountName')} ({t('regRequiredMark')})
          <input id="ex-account-name" data-testid="ex-account-name" maxLength={ACCOUNT_NAME_MAX} autoComplete="off" value={form.displayName} aria-required="true" onChange={(event) => setForm((current) => ({ ...current, displayName: event.target.value }))} />
        </label>
        <label htmlFor="ex-account-days">{t('exAccountDays')}
          <input id="ex-account-days" data-testid="ex-account-days" inputMode="numeric" maxLength={3} autoComplete="off" value={form.validDays} onChange={(event) => setForm((current) => ({ ...current, validDays: event.target.value }))} aria-invalid={validDaysProblem(form.validDays) !== null} />
          <small className="field-help">{fill(t('exAccountDaysHelp'), { min: VALID_DAYS.min, max: VALID_DAYS.max })}</small>
        </label>
      </div>
      <div className="actions"><Locked t={t} id="ex-account-create" lock={createLock} onClick={create}>{t('exAccountCreate')}</Locked></div>
    </fieldset>
  </div>;
}

function SuppliersTab({ t, locale, api, rawFetch, can, identity, busy, onSessionEnded }) {
  const [supplierId, setSupplierId] = useState('');
  const canAccounts = can('credential:rotate');
  const canMissing = can('read') || can('read-own');
  return <div className="ex-tab" data-testid="ex-suppliers">
    <SupplierPicker t={t} locale={locale} api={api} identity={identity} can={can} value={supplierId} onChange={setSupplierId} onSessionEnded={onSessionEnded} />
    {canMissing && <section aria-labelledby="ex-missing-title" className="ex-section">
      <h3 id="ex-missing-title">{t('exMissingTitle')}</h3>
      <p className="field-help">{t('exMissingHelp')}</p>
      <MissingEvidence t={t} locale={locale} api={api} rawFetch={rawFetch} supplierId={supplierId} busy={busy} onSessionEnded={onSessionEnded} />
    </section>}
    {canAccounts
      ? <section aria-labelledby="ex-accounts-title" className="ex-section">
        <h3 id="ex-accounts-title">{t('exAccountsTitle')}</h3>
        <Accounts t={t} locale={locale} api={api} supplierId={supplierId} busy={busy} onSessionEnded={onSessionEnded} />
      </section>
      : can('read') && <p className="field-help" data-testid="ex-accounts-needs">{fill(t('exAccountsNeeds'), { permission: permissionLabel(locale, 'credential:rotate') })}</p>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// The panel

export function ExchangePanel({ locale, identity, api, rawFetch, busy, onSessionEnded, focus = null }) {
  const t = useCallback((key) => translate(locale, key), [locale]);
  const ready = Boolean(identity);
  const can = useMemo(() => (permission) => Boolean(identity?.permissions?.includes(permission)), [identity]);
  const tabs = visibleTabs(can);
  const [tab, setTab] = useState('import');
  // A link elsewhere on the page (a gap that is closed by the master data update) opens the tab it names.
  useEffect(() => { if (focus?.tab) setTab(focus.tab); }, [focus]);
  const current = tabs.includes(tab) ? tab : tabs[0];
  const move = (event, index) => {
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length : event.key === 'ArrowLeft' ? (index - 1 + tabs.length) % tabs.length : null;
    if (next === null) return;
    event.preventDefault();
    setTab(tabs[next]);
    window.document.getElementById(`ex-tab-${tabs[next]}`)?.focus();
  };

  if (!ready) return <div className="exchange" data-testid="exchange"><p className="locked-hint" data-testid="ex-signed-out">{t('lockedHint')}</p></div>;
  if (tabs.length === 0) return <div className="exchange" data-testid="exchange"><p className="table-empty" role="status" data-testid="ex-no-access">{t('exNoAccess')}</p></div>;
  return <div className="exchange" data-testid="exchange">
    <p className="results-notice" data-testid="ex-notice">{t('exNotice')}</p>
    <div className="ex-tabs" role="tablist" aria-label={t('exTitle')}>
      {tabs.map((id, index) => <button key={id} type="button" role="tab" id={`ex-tab-${id}`} data-testid={`ex-tab-${id}`} aria-selected={id === current} aria-controls={`ex-panel-${id}`} tabIndex={id === current ? 0 : -1} className={id === current ? 'ex-tab-on' : 'quiet'} onClick={() => setTab(id)} onKeyDown={(event) => move(event, index)}>{t(`exTab_${id}`)}</button>)}
    </div>
    <div role="tabpanel" id={`ex-panel-${current}`} aria-labelledby={`ex-tab-${current}`} className="ex-panel">
      {current === 'import' && <ImportTab t={t} locale={locale} api={api} rawFetch={rawFetch} can={can} busy={busy} onSessionEnded={onSessionEnded} />}
      {current === 'masterdata' && (can('packaging:write')
        ? <MasterDataTab t={t} locale={locale} api={api} rawFetch={rawFetch} can={can} busy={busy} onSessionEnded={onSessionEnded} />
        : <p className="table-empty" role="status">{fill(t('regReadOnlyNeeds'), { permission: permissionLabel(locale, 'packaging:write') })}</p>)}
      {current === 'export' && <ExportTab t={t} locale={locale} api={api} rawFetch={rawFetch} can={can} identity={identity} busy={busy} onSessionEnded={onSessionEnded} />}
      {current === 'suppliers' && <SuppliersTab t={t} locale={locale} api={api} rawFetch={rawFetch} can={can} identity={identity} busy={busy} onSessionEnded={onSessionEnded} />}
    </div>
  </div>;
}

export { shortId };
