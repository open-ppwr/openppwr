// SPDX-License-Identifier: Apache-2.0
//
// The results of an assessment, by packaging and rule: what passed, what did not, why, what is missing and where it is
// recorded. Everything shown comes from `GET /v2/assessments` (and `GET /v2/gaps` for the gap table); this file only
// filters, pages and links. It states no conclusion of its own about conformity.
//
// Each row is one result of one subject. The subject column says what it is about (a packaging, a packaging in one country, a
// producer, a producer in one country, a producer in one country and year) and the filter narrows by it. Paging is by cursor: the
// answer carries the cursor of the next page, and the cursors of the pages already seen are kept so that "previous" works.

import { useCallback, useEffect, useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { enumLabel, translate } from './i18n.js';
import { REGISTER_BY_ID } from './registers-spec.js';
import { articleOf, daysSinceIdentified, explanationLines, passedLines, knownRegisters, missingInputDetails, missingItems, ruleStanding, targetsFor, withQuery } from './results-logic.js';
import { nextCursorOf, pagePath } from './paging.js';
import { EMPTY_SUBJECT_FILTER, subjectLabel, subjectQuery } from './subject-logic.js';
import { IgnoredNote, SubjectFilters } from './SubjectFilters.jsx';
import { WorkingReportPanel } from './WorkingReportPanel.jsx';
import { workingReportFiltered, workingReportIgnoresKind } from './working-report-logic.js';

export const RESULTS_PAGE_SIZE = 25;
const OUTCOMES = ['PASS', 'FAIL', 'UNKNOWN', 'NOT_APPLICABLE'];

const fill = (text, values) => String(text).replace(/\{(\w+)\}/gu, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));
const registerName = (locale, id) => translate(locale, `rg_${id.replaceAll('-', '_')}`);

// Where a person records what a result lacks: one button per register that holds it, plus the evidence step and the
// import step where the rule reads those, and a sentence where it reads neither.
export function FixLinks({ locale, ruleId, packagingId, onOpenRegister, onGoStep, onOpenExchange, testId }) {
  const target = targetsFor(ruleId);
  const registers = knownRegisters(ruleId);
  return <div className="result-fix" data-testid={testId}>
    {registers.map((id) => <button key={id} type="button" className="quiet" data-testid={`${testId}-${id}`} onClick={() => onOpenRegister(id, packagingId)}>
      {fill(translate(locale, 'resultsOpenRegister'), { register: REGISTER_BY_ID.has(id) ? registerName(locale, id) : id })}
    </button>)}
    {target.evidence && <button type="button" className="quiet" data-testid={`${testId}-evidence`} onClick={() => onGoStep('evidence')}>{translate(locale, 'resultsGoEvidence')}</button>}
    {target.masterData && onOpenExchange && <button type="button" className="quiet" data-testid={`${testId}-masterdata`} onClick={() => onOpenExchange('masterdata')}>{translate(locale, 'resultsGoMasterData')}</button>}
    {target.remediate && <button type="button" className="quiet" data-testid={`${testId}-remediate`} onClick={() => onGoStep('gaps')}>{translate(locale, 'resultsGoRemediate')}</button>}
    {target.data && target.registers.length === 0 && <button type="button" className="quiet" data-testid={`${testId}-data`} onClick={() => onGoStep('import')}>{translate(locale, 'resultsGoData')}</button>}
    {target.reason && <p data-testid={`${testId}-reason`}>{translate(locale, target.reason)}</p>}
  </div>;
}

// The explanation and the missing items of one row, as lists. A row that lacks nothing says so.
export function ReasonCell({ locale, row }) {
  const lines = explanationLines(row);
  const passed = passedLines(row);
  const days = daysSinceIdentified(row);
  const daysLine = days === null ? null : <p className="result-days" data-testid="result-days-since-identified">{translate(locale, 'resultsDaysSinceIdentified').replace('{days}', String(days))}</p>;
  const passedBlock = passed.length > 0 ? <details className="result-passed" data-testid="result-passed-checks"><summary>{translate(locale, 'resultsPassedChecks').replace('{count}', String(passed.length))}</summary><ul>{passed.map((line, index) => <li key={index}>{line}</li>)}</ul></details> : null;
  return lines.length || passedBlock ? <>{lines.length > 0 && <ul className="result-reason">{lines.map((line, index) => <li key={index}>{line}</li>)}</ul>}{passedBlock}{daysLine}</> : (daysLine || <span>—</span>);
}

export function MissingCell({ locale, row }) {
  const { inputs, evidence, any } = missingItems(row);
  const details = missingInputDetails(row);
  if (!any) return <em>{translate(locale, 'resultsNothingMissing')}</em>;
  return <div>
    {inputs.length > 0 && <><strong>{translate(locale, 'resultsMissingInputs')}</strong><ul className="result-missing">{details.map((item) => <li key={item.name}>{item.label !== item.name ? <>{item.label} <small className="result-code"><code>{item.name}</code></small></> : <code>{item.name}</code>}{item.note && <small className="result-note">{item.note}</small>}</li>)}</ul></>}
    {evidence.length > 0 && <><strong>{translate(locale, 'resultsMissingEvidence')}</strong><ul className="result-missing">{evidence.map((item) => <li key={String(item)}><code>{String(item)}</code></li>)}</ul></>}
  </div>;
}

export function RuleCell({ locale, row, rules }) {
  const rule = rules.get(`${row.ruleId}@${row.ruleVersion}`);
  const article = articleOf(rule, locale);
  const standing = ruleStanding(rule);
  return <div><code>{row.ruleId}</code>{article && <small> · {article}</small>}{standing && <> <span className="badge" data-testid="rule-standing" data-standing={standing} title={translate(locale, 'rdStandingHelp')}>{translate(locale, `rdStanding_${standing}`)}</span></>}</div>;
}

// The "About" cell: the kind of subject on top, the subject under it.
export function SubjectCell({ locale, row }) {
  const { kind, detail } = subjectLabel(locale, row);
  return <div data-testid="subject-cell" data-subject-kind={row?.subject?.kind || ''}>{kind && <small className="subject-kind">{kind}</small>}<div><strong>{detail}</strong></div></div>;
}

export function ResultsPanel({ locale, ready, canRead, api, busy, rules, ensureRules, onOpenRegister, onGoStep, onOpenExchange, onDownloadWorkingReport }) {
  const t = useCallback((key) => translate(locale, key), [locale]);
  const fresh = { ...EMPTY_SUBJECT_FILTER, ruleId: '', outcome: '', current: true };
  const [draft, setDraft] = useState(fresh);
  const [applied, setApplied] = useState(fresh);
  const [ignored, setIgnored] = useState([]);
  // `cursors[n]` is the cursor that opens page n (null for the first page); the cursor of the next page is in `next`.
  const [cursors, setCursors] = useState([null]);
  const [page, setPage] = useState(0);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [rows, setRows] = useState(null);
  const [next, setNext] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async (filters, cursor) => {
    setError(null);
    try {
      ensureRules?.();
      const { query, ignored: left } = subjectQuery(filters);
      setIgnored(left);
      const path = pagePath(withQuery('/v2/assessments', { ...query, ruleId: filters.ruleId, outcome: filters.outcome, current: filters.current }), { limit: RESULTS_PAGE_SIZE, cursor });
      const result = await api(path);
      setRows(result.items);
      setNext(nextCursorOf(result));
      setLoadedOnce(true);
    } catch (failure) {
      setRows(null);
      setError(failure);
    }
  }, [api, ensureRules]);

  // A language change re-reads: the explanation arrives translated from the API, not from this screen.
  useEffect(() => { if (loadedOnce) load(applied, cursors[page]); }, [locale]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = () => { setApplied(draft); setCursors([null]); setPage(0); load(draft, null); };
  const clear = () => { setDraft(fresh); setApplied(fresh); setCursors([null]); setPage(0); load(fresh, null); };
  const forward = () => { const list = [...cursors.slice(0, page + 1), next]; setCursors(list); setPage(page + 1); load(applied, next); };
  const back = () => { setPage(page - 1); load(applied, cursors[page - 1]); };
  const set = (name) => (event) => setDraft({ ...draft, [name]: name === 'current' ? event.target.checked : event.target.value });
  const lock = lockOf({ signedOut: !ready, permission: ready && !canRead ? 'read' : null, busy });

  return <div className="results-panel" id="results" data-testid="results-panel">
    <div className="section-head"><span /><div><h3>{t('resultsTitle')}</h3><p>{t('resultsHelp')}</p></div></div>
    <SubjectFilters locale={locale} value={draft} onChange={setDraft} idPrefix="results-filter" testPrefix="results-filter" />
    <small className="field-help">{t('subjectOneItem')}</small>
    <div className="results-filters">
      <label>{t('resultsFilterRule')}<input data-testid="results-filter-rule" value={draft.ruleId} onChange={set('ruleId')} autoComplete="off" /></label>
      <label>{t('resultsFilterOutcome')}
        <select data-testid="results-filter-outcome" value={draft.outcome} onChange={set('outcome')}>
          <option value="">{t('resultsFilterAny')}</option>
          {OUTCOMES.map((value) => <option key={value} value={value}>{enumLabel(locale, value)}</option>)}
        </select>
      </label>
      <label className="check"><input type="checkbox" data-testid="results-filter-current" checked={draft.current} onChange={set('current')} />{t('resultsFilterCurrent')}</label>
    </div>
    <div className="actions">
      <Locked t={t} id="load-results" lock={lock} onClick={apply}>{loadedOnce ? t('resultsApply') : t('loadResults')}</Locked>
      <Locked t={t} id="clear-results" className="quiet" lock={lock} onClick={clear}>{t('resultsClear')}</Locked>
    </div>
    {onDownloadWorkingReport && <WorkingReportPanel locale={locale} ready={ready} canRead={canRead} busy={busy} filtered={workingReportFiltered(applied)} onDownload={(format) => onDownloadWorkingReport(format, applied)} testId="working-report-results" />}
    {onDownloadWorkingReport && workingReportIgnoresKind(applied) && <p className="field-help" role="status" data-testid="working-report-kind-ignored">{translate(locale, 'wrKindIgnored')}</p>}
    <IgnoredNote locale={locale} ignored={ignored} testId="results-ignored" />
    {error && <p className="table-empty" role="alert" data-testid="results-error">{translate(locale, 'regErrReadTitle')}</p>}
    {rows && rows.length === 0 && <p className="table-empty" role="status" data-testid="results-empty">{t('resultsEmpty')}</p>}
    {rows && rows.length > 0 && <div className="table-wrap" role="region" tabIndex={0} aria-label={t('resultsTitle')}><table data-testid="results-table"><thead><tr>
      <th>{t('subjectColumn')}</th><th>{t('resultsColRule')}</th><th>{t('resultsColOutcome')}</th><th>{t('resultsColReason')}</th><th>{t('resultsColMissing')}</th><th>{t('resultsColFix')}</th>
    </tr></thead><tbody>{rows.map((row) => <tr key={row.id} data-outcome={row.outcome}>
      <td><SubjectCell locale={locale} row={row} /></td>
      <td><RuleCell locale={locale} row={row} rules={rules} /></td>
      <td><span className={`badge badge-${String(row.outcome).toLowerCase()}`}>{enumLabel(locale, row.outcome)}</span></td>
      <td><ReasonCell locale={locale} row={row} /></td>
      <td><MissingCell locale={locale} row={row} /></td>
      <td>{row.outcome === 'FAIL' || row.outcome === 'UNKNOWN'
        ? <FixLinks locale={locale} ruleId={row.ruleId} packagingId={row.packagingId} onOpenRegister={onOpenRegister} onGoStep={onGoStep} onOpenExchange={onOpenExchange} testId={`result-fix-${row.id}`} />
        : <span>—</span>}</td>
    </tr>)}</tbody></table></div>}
    {rows && (page > 0 || next) && <div className="results-pager">
      {page > 0 && <button type="button" className="quiet" data-testid="results-prev" onClick={back}>{t('resultsPrev')}</button>}
      <p role="status" data-testid="results-page">{fill(t('resultsPage'), { page: page + 1, pages: next ? `${page + 2}+` : page + 1 })}</p>
      {next && <button type="button" className="quiet" data-testid="results-next" onClick={forward}>{t('resultsNext')}</button>}
    </div>}
  </div>;
}

