// SPDX-License-Identifier: Apache-2.0
//
// The read-only views of the register panel that are not a list of entries: the annual statement of quantities, the
// results of the duties of premises, the information-only preview of Article 29 and the plain "what do the rules read"
// views. `Registers.jsx` draws a register from its description; these four are drawn here, because each is the answer
// to a question, not a list.
//
// Three rules hold for everything on this page, and `test/register-views.test.mjs` asserts them on rendered output:
//   * a value that is not established reads "not established" - never 0, never "no";
//   * a result states what the records show and carries no verdict about the operator: there is no pass/fail colour, no
//     score and no percentage anywhere in these views;
//   * the preview of Article 29 says that it is information, from which date the article applies, and that no share is
//     computed.

import { Fragment, useEffect, useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { translate } from './i18n.js';
import { describeRefusal, shortId } from './registers-logic.js';
import {
  IMPORT_LIMITS, RESULT_REGISTERS_WITHOUT_AT, STATEMENT_FORMATS, defaultStatementYear, formatMass, dutyStatusKey, importFileProblem, importRefusal, importTemplate, isCountryCode, isStatementYear, reasonKeys, statementPath, withAt,
} from './registers-views-logic.js';

const fill = (text, values = {}) => String(text).replace(/\{(\w+)\}/gu, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
const has = (locale, key) => translate(locale, key) !== key;
const pick = (locale, keys, fallback) => {
  for (const key of keys) if (has(locale, key)) return translate(locale, key);
  return fallback;
};

// A reason code from the API in the language of the screen. A code this build has no text for is shown as the code - a
// refusal to translate is better than a wrong translation of a compliance reason.
export function ReasonText({ locale, reason }) {
  if (reason === null || reason === undefined || reason === '') return null;
  const keys = reasonKeys(reason);
  if (keys.every((key) => has(locale, key))) return <>{keys.map((key) => translate(locale, key)).join(': ')}</>;
  return <code>{String(reason)}</code>;
}

function Unset({ locale }) { return <em className="reg-unset">{translate(locale, 'regUnset')}</em>; }

function valueText(locale, key, value) {
  const named = [`rr_${value}`, `rv_${value}`];
  return pick(locale, named, String(value));
}

// ---------------------------------------------------------------------------------------------------
// Reading a route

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

function ReadProblem({ t, locale, error, onReload }) {
  const info = describeRefusal(error);
  return <div className="reg-problem" role="alert" data-testid="reg-load-error">
    <strong>{t('regErrReadTitle')}</strong>
    <p>{fill(t(info.key), { field: '' })}</p>
    <small>{info.code && <>{t('regErrCode')}: <code>{info.code}</code></>}{info.correlationId && <> · {t('supportReference')}: <code>{info.correlationId}</code></>}</small>
    {onReload && <button type="button" className="quiet" data-testid="reg-reload" onClick={onReload}>{t('regReload')}</button>}
  </div>;
}

function Loading({ t }) { return <p className="table-empty" role="status" aria-busy="true" data-testid="reg-loading">{t('regLoading')}</p>; }

function AtField({ t, id, at, onChange }) {
  return <label htmlFor={id}>{t('regAtLabel')}
    <input id={id} data-testid={id} type="date" value={at} onChange={(event) => onChange(event.target.value)} min="2000-01-01" max="2100-12-31" />
    <small className="field-help">{t('regAtHelp')}</small>
  </label>;
}

// ---------------------------------------------------------------------------------------------------
// "What do the rules read": any answer of the API shown as it is, without a verdict of its own

function Scalar({ locale, name, value }) {
  if (value === null || value === undefined) return <Unset locale={locale} />;
  if (typeof value === 'boolean') return <span className="badge">{translate(locale, value ? 'regYes' : 'regNo')}</span>;
  if (typeof value === 'number') return <>{value}</>;
  const text = String(value);
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/iu.test(text)) return <code title={text}>{shortId(text)}</code>;
  if (/^\d{4}-\d{2}-\d{2}/u.test(text)) return <time dateTime={text}>{text.slice(0, 10)}</time>;
  return <>{valueText(locale, name, text)}</>;
}

function KeyLabel({ locale, name }) {
  return has(locale, `rf_${name}`) ? <>{translate(locale, `rf_${name}`)}</> : <code>{name}</code>;
}

export function Tree({ locale, name = '', value, depth = 0 }) {
  if (Array.isArray(value)) {
    if (value.length === 0) return <span>—</span>;
    return <ol className="reg-tree-list">{value.map((item, index) => <li key={index}><Tree locale={locale} name={name} value={item} depth={depth + 1} /></li>)}</ol>;
  }
  if (value && typeof value === 'object') {
    if (depth > 8) return <code>…</code>;
    return <dl className="doc-meta reg-tree">{Object.entries(value).map(([key, item]) => <Fragment key={key}>
      <dt><KeyLabel locale={locale} name={key} /></dt>
      <dd><Tree locale={locale} name={key} value={item} depth={depth + 1} /></dd>
    </Fragment>)}</dl>;
  }
  return <Scalar locale={locale} name={name} value={value} />;
}

export function ResultView({ t, locale, api, path, onSessionEnded, testId, dated = true }) {
  const [at, setAt] = useState('');
  const [state, reload] = useRead(api, path ? (dated ? withAt(path, at) : path) : null, [path, at], onSessionEnded);
  return <div className="reg-result" data-testid={testId || 'reg-result'}>
    {dated && <div className="form-grid"><AtField t={t} id="reg-result-at" at={at} onChange={setAt} /></div>}
    {state.status === 'loading' && <Loading t={t} />}
    {state.status === 'error' && <ReadProblem t={t} locale={locale} error={state.error} onReload={reload} />}
    {state.status === 'ready' && <Tree locale={locale} value={state.body} />}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// Annual statement of quantities

function Table({ caption, testId, columns, rows, locale }) {
  return <div className="table-wrap" role="region" tabIndex={0} aria-label={caption} data-testid={testId}>
    <table>
      <caption className="visually-hidden">{caption}</caption>
      <thead><tr>{columns.map((column) => <th key={column.key} scope="col">{column.title}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>{columns.map((column) => <td key={column.key}>{column.cell(row, locale)}</td>)}</tr>)}</tbody>
    </table>
  </div>;
}

const massCell = (value, locale, unit) => (value === null || value === undefined ? <Unset locale={locale} /> : <>{formatMass(value, unit, locale)}</>);

export function StatementView({ t, locale, api, rawFetch, operators, onSessionEnded }) {
  const [year, setYear] = useState(String(defaultStatementYear()));
  const [country, setCountry] = useState('');
  const [producer, setProducer] = useState('');
  const [request, setRequest] = useState(null);
  const [downloadResult, setDownloadResult] = useState('');
  const yearOk = isStatementYear(year);
  const countryOk = country === '' || isCountryCode(country);
  const [state, reload] = useRead(api, request, [request], onSessionEnded);
  const statement = state.status === 'ready' ? state.body : null;
  const notice = statement?.notice ? (statement.notice[locale] || statement.notice.en) : null;

  const show = () => { if (yearOk && countryOk) setRequest(statementPath({ year, countryCode: country, producerOperatorId: producer, format: 'json' })); };
  const download = async (item) => {
    try {
      const response = await rawFetch(statementPath({ year, countryCode: country, producerOperatorId: producer, format: item.format }));
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      const name = `epr-annual-statement-working-format-${year}.${item.extension}`;
      const link = window.document.createElement('a');
      link.href = URL.createObjectURL(new Blob([blob], { type: item.mime }));
      link.download = name;
      window.document.body.append(link); link.click(); link.remove();
      URL.revokeObjectURL(link.href);
      setDownloadResult(fill(t('regDownloadDone'), { name }));
    } catch { setDownloadResult(t('regDownloadFailed')); }
  };

  const col = (key, title, cell) => ({ key, title, cell });
  const cellMaterial = (row) => valueText(locale, 'materialGroup', row.materialGroup);
  const cellCategory = (row, loc) => (row.annexIICategory === null || row.annexIICategory === undefined ? <Unset locale={loc} /> : <>{row.annexIICategory}</>);

  return <div className="reg-statement" data-testid="reg-statement">
    <div className="form-grid">
      <label htmlFor="reg-statement-year">{t('regStatementYear')}
        <input id="reg-statement-year" data-testid="reg-statement-year" inputMode="numeric" maxLength={4} value={year} onChange={(event) => setYear(event.target.value)} aria-invalid={!yearOk} />
      </label>
      <label htmlFor="reg-statement-country">{t('regStatementCountry')}
        <input id="reg-statement-country" data-testid="reg-statement-country" maxLength={2} value={country} onChange={(event) => setCountry(event.target.value.toUpperCase())} aria-invalid={!countryOk} />
      </label>
      <label htmlFor="reg-statement-producer">{t('regStatementProducer')}
        <select id="reg-statement-producer" data-testid="reg-statement-producer" value={producer} onChange={(event) => setProducer(event.target.value)}>
          <option value="">{t('regStatementAllProducers')}</option>
          {operators.map((operator) => <option key={operator.id} value={operator.id}>{operator.legalName}</option>)}
        </select>
      </label>
    </div>
    <div className="actions">
      <Locked t={t} id="reg-statement-show" lock={lockOf({ precondition: !yearOk ? 'regStatementNeedsYear' : !countryOk ? 'regStatementNeedsCountry' : null })} onClick={show}>{t('regStatementShow')}</Locked>
    </div>
    {state.status === 'loading' && <Loading t={t} />}
    {state.status === 'error' && <ReadProblem t={t} locale={locale} error={state.error} onReload={reload} />}
    {statement && <>
      {notice && <p className="reg-doc-banner" role="status" data-testid="reg-statement-notice"><strong>{notice}</strong></p>}
      <p className="field-help" data-testid="reg-statement-format">{t('regStatementFormat')}: <code>{statement.format}</code></p>
      <div className="reg-doc-downloads" role="group" aria-label={t('regDownloadHeading')}>
        <span>{t('regDownloadHeading')}</span>
        {STATEMENT_FORMATS.map((item) => <button key={item.format} type="button" className="quiet" data-testid={`reg-statement-download-${item.format}`} onClick={() => download(item)}>{t(item.key)}</button>)}
        {downloadResult && <small data-testid="reg-statement-download-result" role="status">{downloadResult}</small>}
      </div>
      {statement.rows.length === 0 && statement.unresolved.length === 0
        ? <p className="table-empty" role="status" data-testid="reg-statement-empty">{t('regStatementEmpty')}</p>
        : <>
          <h3>{t('regStatementRows')}</h3>
          {statement.rows.length === 0 ? <p className="table-empty" role="status">{t('regStatementNoMass')}</p>
            : <Table locale={locale} testId="reg-statement-rows" caption={t('regStatementRows')} rows={statement.rows} columns={[
              col('country', t('rf_countryCode'), (row) => row.countryCode),
              col('material', t('rf_materialGroup'), cellMaterial),
              col('category', t('rf_annexIICategory'), cellCategory),
              col('t', t('rf_massT'), (row, loc) => massCell(row.massT, loc, 't')),
              col('kg', t('rf_massKg'), (row, loc) => massCell(row.massKg, loc, 'kg')),
              col('n', t('rf_quantityRows'), (row) => row.quantityRows),
            ]} />}
          {statement.totalsByCountry.length > 0 && <>
            <h3>{t('regStatementTotals')}</h3>
            <Table locale={locale} testId="reg-statement-totals" caption={t('regStatementTotals')} rows={statement.totalsByCountry} columns={[
              col('country', t('rf_countryCode'), (row) => row.countryCode),
              col('t', t('rf_massT'), (row, loc) => massCell(row.massT, loc, 't')),
              col('kg', t('rf_massKg'), (row, loc) => massCell(row.massKg, loc, 'kg')),
            ]} />
          </>}
          <h3>{t('regStatementUnresolved')}</h3>
          {statement.unresolved.length === 0
            ? <p className="field-help" data-testid="reg-statement-no-unresolved">{t('regStatementNoUnresolved')}</p>
            : <>
              <p className="field-help">{t('regStatementUnresolvedHelp')}</p>
              <Table locale={locale} testId="reg-statement-unresolved" caption={t('regStatementUnresolved')} rows={statement.unresolved} columns={[
                col('country', t('rf_countryCode'), (row) => row.countryCode),
                col('packaging', t('regPackaging'), (row) => <code title={row.packagingId}>{shortId(row.packagingId)}</code>),
                col('component', t('rf_componentId'), (row, loc) => (row.componentId ? <code title={row.componentId}>{shortId(row.componentId)}</code> : <Unset locale={loc} />)),
                col('reason', t('rf_reason'), (row) => <ReasonText locale={locale} reason={row.reason} />),
                col('known', t('rf_knownMassKg'), (row, loc) => massCell(row.knownMassKg, loc, 'kg')),
              ]} />
            </>}
          {statement.coverage.length > 0 && <>
            <h3>{t('regStatementCoverage')}</h3>
            <Table locale={locale} testId="reg-statement-coverage" caption={t('regStatementCoverage')} rows={statement.coverage} columns={[
              col('country', t('rf_countryCode'), (row) => row.countryCode),
              col('packaging', t('regPackaging'), (row) => <code title={row.packagingId}>{shortId(row.packagingId)}</code>),
              col('days', t('rf_coveredDays'), (row) => `${row.coveredDays} / ${row.daysInYear}`),
            ]} />
          </>}
          {statement.includesEstimates && <p className="field-help" data-testid="reg-statement-estimates">{t('regStatementEstimates')}</p>}
        </>}
    </>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// CSV import of quantities

export function QuantityImport({ t, locale, api, canWrite, busy, onImported }) {
  const [file, setFile] = useState(null);
  const [working, setWorking] = useState(false);
  const [outcome, setOutcome] = useState(null);
  const problem = importFileProblem(file);

  const choose = (event) => { setFile(event.target.files?.[0] || null); setOutcome(null); };
  const send = async () => {
    setWorking(true); setOutcome(null);
    try {
      const body = await file.text();
      const result = await api('/v2/market-quantities/import', { method: 'POST', headers: { 'content-type': 'text/csv' }, body });
      setOutcome({ kind: 'done', imported: result?.imported ?? null });
      onImported?.();
    } catch (error) { setOutcome(importRefusal(error)); } finally { setWorking(false); }
  };
  const downloadTemplate = () => {
    const link = window.document.createElement('a');
    link.href = URL.createObjectURL(new Blob([importTemplate()], { type: 'text/csv' }));
    link.download = 'market-quantities-import-template.csv';
    window.document.body.append(link); link.click(); link.remove();
    URL.revokeObjectURL(link.href);
  };
  const lock = lockOf({ permission: canWrite ? null : 'packaging:write', precondition: !file ? 'regImportNeedsFile' : problem === 'tooLarge' ? 'regImportTooLarge' : problem === 'empty' ? 'regImportEmpty' : null, busy: busy || working });

  return <fieldset className="reg-group" data-testid="reg-import">
    <legend>{t('regImportTitle')}</legend>
    <p className="field-help">{fill(t('regImportHelp'), { rows: IMPORT_LIMITS.maxRows, size: IMPORT_LIMITS.maxBytes / (1024 * 1024) })}</p>
    <p className="field-help"><code>{importTemplate().trim()}</code></p>
    <div className="actions">
      <button type="button" className="quiet" data-testid="reg-import-template" onClick={downloadTemplate}>{t('regImportTemplate')}</button>
    </div>
    <label htmlFor="reg-import-file">{t('regImportFile')}
      <input id="reg-import-file" data-testid="reg-import-file" type="file" accept=".csv,text/csv" onChange={choose} />
    </label>
    <Locked t={t} id="reg-import-send" lock={lock} onClick={send}>{t('regImportSend')}</Locked>
    {outcome?.kind === 'done' && <p className="sign-in-status ok" role="status" data-testid="reg-import-done">{fill(t('regImportDone'), { count: outcome.imported ?? '' })}</p>}
    {outcome?.kind === 'rows' && <div className="reg-problem" role="alert" data-testid="reg-import-rejected">
      <strong>{t('regImportRejected')}</strong>
      <p>{fill(t('regImportRejectedCounts'), { checked: outcome.checked ?? '', total: outcome.total })}{outcome.total > outcome.shown ? ` ${fill(t('regImportShown'), { shown: outcome.shown })}` : ''}</p>
      <div className="table-wrap" role="region" tabIndex={0} aria-label={t('regImportRejected')}>
        <table data-testid="reg-import-errors">
          <caption className="visually-hidden">{t('regImportRejected')}</caption>
          <thead><tr><th scope="col">{t('regImportRow')}</th><th scope="col">{t('regImportField')}</th><th scope="col">{t('regImportCode')}</th></tr></thead>
          <tbody>{outcome.rows.map((item, index) => <tr key={index}>
            <td>{item.row ?? '—'}</td>
            <td>{item.field ? <code>{item.field}</code> : '—'}</td>
            <td>{item.code ? <code>{item.code}</code> : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </div>}
    {outcome?.kind === 'other' && <div className="reg-problem" role="alert" data-testid="reg-import-failed">
      <strong>{t('regImportFailed')}</strong>
      <small>{outcome.code && <>{t('regErrCode')}: <code>{outcome.code}</code></>}{outcome.correlationId && <> · {t('supportReference')}: <code>{outcome.correlationId}</code></>}</small>
    </div>}
  </fieldset>;
}

// ---------------------------------------------------------------------------------------------------
// Results of the duties of premises (Articles 28, 32 and 33)

export function SiteDutyResults({ t, locale, api, operatorId, onSessionEnded }) {
  const [at, setAt] = useState('');
  const [state, reload] = useRead(api, operatorId ? withAt(`/v2/economic-operators/${encodeURIComponent(operatorId)}/site-duty-results`, at) : null, [operatorId, at], onSessionEnded);
  const body = state.status === 'ready' ? state.body : null;
  return <div className="reg-site-results" data-testid="reg-site-results">
    <div className="form-grid"><AtField t={t} id="reg-site-at" at={at} onChange={setAt} /></div>
    {state.status === 'loading' && <Loading t={t} />}
    {state.status === 'error' && <ReadProblem t={t} locale={locale} error={state.error} onReload={reload} />}
    {body && <>
      <p className="results-notice" data-testid="reg-site-notice">{t('regSiteNotice')}</p>
      <dl className="doc-meta">
        <dt>{t('rf_microEnterprise')}</dt><dd><Scalar locale={locale} name="microEnterprise" value={body.microEnterprise ?? null} /></dd>
        <dt>{t('regSiteCount')}</dt><dd data-testid="reg-site-count">{body.siteCount}</dd>
      </dl>
      {body.sites.length === 0 ? <p className="table-empty" role="status" data-testid="reg-site-empty">{t('regSiteEmpty')}</p>
        : body.sites.map((site) => <section key={site.siteReference} className="reg-site" data-testid={`reg-site-${site.siteReference}`}>
          <h3>{site.siteReference} <small>{site.countryCode}</small></h3>
          <Table locale={locale} testId={`reg-site-duties-${site.siteReference}`} caption={fill(t('regSiteDutiesCaption'), { site: site.siteReference })} rows={site.duties} columns={[
            { key: 'duty', title: t('rf_dutyKind'), cell: (row) => <>{valueText(locale, 'dutyKind', `${row.duty}`)}</> },
            { key: 'from', title: t('regSiteFrom'), cell: (row) => <time dateTime={row.from}>{row.from}</time> },
            { key: 'status', title: t('regSiteStatus'), cell: (row) => <span className="badge" data-status={row.status}>{t(dutyStatusKey(row))}</span> },
            { key: 'reason', title: t('rf_reason'), cell: (row) => <ReasonText locale={locale} reason={row.reason} /> },
          ]} />
        </section>)}
    </>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// Preview of Article 29 for transport packaging: information, no verdict, no indicator

export function ReuseTargetsView({ t, locale, api, packagingId, onSessionEnded }) {
  const [at, setAt] = useState('');
  const [state, reload] = useRead(api, packagingId ? withAt(`/v2/packaging/${encodeURIComponent(packagingId)}/reuse-targets`, at) : null, [packagingId, at], onSessionEnded);
  const body = state.status === 'ready' ? state.body : null;
  return <div className="reg-targets" data-testid="reg-targets">
    <div className="form-grid"><AtField t={t} id="reg-targets-at" at={at} onChange={setAt} /></div>
    {state.status === 'loading' && <Loading t={t} />}
    {state.status === 'error' && <ReadProblem t={t} locale={locale} error={state.error} onReload={reload} />}
    {body && <>
      <p className="results-notice" data-testid="reg-targets-notice">{fill(t('regTargetsNotice'), { date: body.appliesFrom })}</p>
      <p className="field-help" data-testid="reg-targets-shares">{t('regTargetsShares')}</p>
      {!body.classified || body.results.length === 0 ? <p className="table-empty" role="status" data-testid="reg-targets-empty">{t('regTargetsEmpty')}</p>
        : <Table locale={locale} testId="reg-targets-rows" caption={t('rg_reuse_targets')} rows={body.results} columns={[
          { key: 'flow', title: t('rf_flowKind'), cell: (row) => <>{valueText(locale, 'flowKind', row.flowKind)}</> },
          { key: 'format', title: t('rf_transportFormat'), cell: (row) => <>{valueText(locale, 'transportFormat', row.transportFormat)}</> },
          { key: 'paragraph', title: t('regTargetsParagraph'), cell: (row) => (row.paragraph ? `Art. ${row.paragraph}` : <Unset locale={locale} />) },
          { key: 'scope', title: t('regTargetsScope'), cell: (row) => <>{t(`regTargetsScope_${row.scope}`)}</> },
          { key: 'reason', title: t('rf_reason'), cell: (row) => (row.scope === 'excluded_art_29_4' ? <>{t('regTargetsExcluded')} <code>{row.reason}</code></> : <ReasonText locale={locale} reason={row.reason} />) },
          { key: 'preview', title: t('regTargetsPreview'), cell: (row) => <>{row.preview ? t(`regTargetsPreview_${row.preview}`) : '—'}</> },
        ]} />}
    </>}
  </div>;
}

// ---------------------------------------------------------------------------------------------------
// The dispatcher the panel calls for every register whose `view` is `custom`

export function CustomView({ register, t, locale, api, rawFetch, target, operators, onSessionEnded }) {
  if (register.custom === 'epr-statement') return <StatementView t={t} locale={locale} api={api} rawFetch={rawFetch} operators={operators} onSessionEnded={onSessionEnded} />;
  if (register.custom === 'site-duty-results') return <SiteDutyResults t={t} locale={locale} api={api} operatorId={target.operatorId} onSessionEnded={onSessionEnded} />;
  if (register.custom === 'reuse-targets') return <ReuseTargetsView t={t} locale={locale} api={api} packagingId={target.params.id} onSessionEnded={onSessionEnded} />;
  const path = target.ready ? (() => {
    const params = target.params;
    return register.list.route.replace(/:([A-Za-z]+)/gu, (_m, name) => encodeURIComponent(params[name]));
  })() : null;
  return <ResultView t={t} locale={locale} api={api} path={path} onSessionEnded={onSessionEnded} testId={`reg-result-${register.id}`} dated={!RESULT_REGISTERS_WITHOUT_AT.includes(register.id)} />;
}
