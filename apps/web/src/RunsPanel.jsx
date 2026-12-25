// SPDX-License-Identifier: Apache-2.0
//
// The two background jobs of the workflow, as panels: the assessment run (step 04) and the review freeze (step 06). Each starts the
// job, follows it by reading the run until it ends, shows progress and a status message that a screen reader announces, and, for an
// assessment, lets the person stop it. Nothing here states whether anything complies with a regulation: it states what the job did.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { describeError, enumLabel, translate } from './i18n.js';
import { ReadinessNotice } from './Readiness.jsx';
import { readinessOf } from './readiness-logic.js';
import { assessmentRunRequest, canCancel, canCancelFreeze, emptyRunReason, isActive, outcomeEntries, POLL_MS, refusalAsError, runProgress } from './runs-logic.js';
import { fill } from './v2-copy.js';

// Reads the run at `path` every POLL_MS while `run` is active. The timer is cleared when the run ends and when the panel goes away;
// a failed read stops the polling and is reported once, so a lost connection does not become a request every second.
function useFollow({ run, setRun, path, kind, api, onError }) {
  const active = isActive(run, kind);
  const id = run?.id;
  useEffect(() => {
    if (!active) return undefined;
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        const next = await api(`${path}/${encodeURIComponent(id)}`);
        if (!stopped) setRun(next);
      } catch (error) {
        if (!stopped) onError(error);
      }
    }, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [active, id, run?.status, run?.donePairs, run?.cancelRequested]); // eslint-disable-line react-hooks/exhaustive-deps
}

function Progress({ locale, run, label }) {
  const { done, total, percent } = runProgress(run);
  const text = total === null ? fill(translate(locale, 'runProgressUnknown'), { done }) : fill(translate(locale, 'runProgress'), { done, total });
  return <div className="run-progress" data-testid="run-progress">
    <progress max={total ?? undefined} value={total === null ? undefined : done} aria-label={label} data-percent={percent ?? ''} />
    <span>{text}{percent === null ? '' : ` · ${percent}%`}</span>
  </div>;
}

const EMPTY_RUN_KEYS = Object.freeze({ noPackaging: 'assessmentNoPackaging', noApplicableRule: 'assessmentNoApplicableRule', noResults: 'assessmentNoResults' });

// The reason of a failed run, in the language of the screen; a code without a sentence is shown as it is.
function causeOf(t, run) {
  const code = run.verification?.errorCode ?? run.lastErrorCode;
  if (!code) return '';
  const key = `runCause_${code}`;
  const text = t(key);
  return text && text !== key ? text : `(${code})`;
}

export function AssessmentRunPanel({ locale, api, lock, busy, onFinished }) {
  const t = useCallback((key) => translate(locale, key), [locale]);
  const [run, setRun] = useState(null);
  const [kind, setKind] = useState('full');
  const [packagingIds, setPackagingIds] = useState('');
  const [ruleIds, setRuleIds] = useState('');
  const [message, setMessage] = useState(null);
  const [working, setWorking] = useState(false);
  const finished = useRef(null);
  const [packagingCount, setPackagingCount] = useState(null);

  const fail = (error) => setMessage({ kind: 'error', text: describeError(locale, { code: error?.code, status: error?.status }) });
  useFollow({ run, setRun, path: '/v2/assessment-runs', kind: 'assessment', api, onError: fail });

  // The parent hears once per run that it ended, so it can refresh what depends on the results.
  useEffect(() => {
    if (run && !isActive(run) && finished.current !== run.id) { finished.current = run.id; onFinished?.(run); }
  }, [run, onFinished]);

  // A run that judged nothing is explained from the number of packagings the tenant holds (one page of one is enough to tell none from some).
  useEffect(() => {
    if (run?.status !== 'succeeded' || outcomeEntries(run).length > 0) return;
    let current = true;
    api('/v2/catalog/packaging?limit=1').then((page) => { if (current) setPackagingCount(Array.isArray(page?.items) ? (page.items.length === 0 ? 0 : 1) : null); }).catch(() => { if (current) setPackagingCount(null); });
    return () => { current = false; };
  }, [run?.id, run?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = async () => {
    setMessage(null); setWorking(true);
    try {
      const created = await api('/v2/assessment-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(assessmentRunRequest({ kind, packagingIds, ruleIds })) });
      setRun(created);
    } catch (error) { fail(error); } finally { setWorking(false); }
  };
  const cancel = async () => {
    setMessage(null); setWorking(true);
    try { setRun(await api(`/v2/assessment-runs/${encodeURIComponent(run.id)}/cancel`, { method: 'POST' })); } catch (error) { fail(error); } finally { setWorking(false); }
  };

  const status = run ? t(`runStatus_${run.status}`) : null;
  const entries = outcomeEntries(run);
  const emptyReason = emptyRunReason(run, packagingCount);
  return <div className="run-panel" data-testid="assessment-run" aria-busy={isActive(run)}>
    <div className="form-grid">
      <label>{t('runKind')}
        <select data-testid="run-kind" value={kind} onChange={(event) => setKind(event.target.value)}>
          <option value="full">{t('runKind_full')}</option>
          <option value="incremental">{t('runKind_incremental')}</option>
          <option value="selection">{t('runKind_selection')}</option>
        </select>
      </label>
      {kind === 'selection' && <>
        <label>{t('runPackagings')}<input data-testid="run-packagings" value={packagingIds} onChange={(event) => setPackagingIds(event.target.value)} autoComplete="off" /></label>
        <label>{t('runRules')}<input data-testid="run-rules" value={ruleIds} onChange={(event) => setRuleIds(event.target.value)} autoComplete="off" /></label>
      </>}
    </div>
    <small className="field-help">{t(`runKindHelp_${kind}`)}</small>
    <div className="actions">
      <Locked t={t} id="run-assessment" lock={lock || lockOf({ busy: busy || working || isActive(run) })} onClick={start}>{t('runAssessment')}</Locked>
      {canCancel(run) && <Locked t={t} id="cancel-assessment" className="quiet" lock={lockOf({ busy: working })} onClick={cancel}>{t('runCancel')}</Locked>}
    </div>
    <div role="status" aria-live="polite" data-testid="run-status">
      {run && <p><strong>{status}</strong>{run.cancelRequested && isActive(run) ? ` · ${t('runCancelRequested')}` : ''}</p>}
      {run && <Progress locale={locale} run={run} label={t('runAssessmentProgress')} />}
      {['succeeded', 'incomplete'].includes(run?.status) && entries.length > 0 && <div className="verdicts" data-testid="run-outcomes">{entries.map(([key, value]) => <span key={key} data-outcome={key}>{enumLabel(locale, key)}<strong>{value}</strong></span>)}</div>}
      {emptyReason && emptyReason !== 'noRules' && <p className="table-empty" data-testid={`assessment-${emptyReason}`}>{t(EMPTY_RUN_KEYS[emptyReason])}</p>}
      {run?.status === 'incomplete' && <p className="table-empty" data-testid="run-stale-pairs">{fill(t('runStalePairs'), { count: run.verification?.stalePairs ?? 0 })}{(run.verification?.staleSubjects ?? []).length > 0 ? ` ${t('runStaleList')}: ${run.verification.staleSubjects.map((entry) => entry.packagingId ?? entry.kind).join(', ')}` : ''}</p>}
      {run?.status === 'failed' && run.lastErrorCode === 'NO_RULES_IN_FORCE' && <p className="table-empty" data-testid="assessment-no-rules">{t('errNoRulesInForce')}</p>}
      {run?.status === 'failed' && run.lastErrorCode !== 'NO_RULES_IN_FORCE' && <p className="table-empty" data-testid="run-failed-cause">{t('runFailed')}{causeOf(t, run) ? ` ${causeOf(t, run)}` : ''}</p>}
      {run?.status === 'cancelled' && <p className="table-empty">{t('runCancelled')}</p>}
    </div>
    {message && <p className="table-empty" role="alert" data-testid="run-error">{message.text}</p>}
  </div>;
}

export function FreezeRunPanel({ locale, api, lock, busy, ready, canRead, onDownloadWorkingReport, onFrozen, canRecord = false }) {
  const t = useCallback((key) => translate(locale, key), [locale]);
  const [run, setRun] = useState(null);
  const [message, setMessage] = useState(null);
  const [working, setWorking] = useState(false);
  const finished = useRef(null);

  const fail = (error) => setMessage({ text: describeError(locale, { code: error?.code, status: error?.status }) });
  useFollow({ run, setRun, path: '/v2/review-freeze-runs', kind: 'freeze', api, onError: fail });
  useEffect(() => {
    if (run?.status === 'succeeded' && finished.current !== run.id) { finished.current = run.id; onFrozen?.(run); }
  }, [run, onFrozen]);

  const start = async () => {
    setMessage(null); setWorking(true);
    try { setRun(await api('/v2/review-freeze-runs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ locale }) })); } catch (error) { fail(error); } finally { setWorking(false); }
  };

  const cancel = async () => {
    setMessage(null); setWorking(true);
    try { setRun(await api(`/v2/review-freeze-runs/${encodeURIComponent(run.id)}/cancel`, { method: 'POST' })); } catch (error) { fail(error); } finally { setWorking(false); }
  };

  const refusal = run?.status === 'refused' ? refusalAsError(run) : null;
  return <div className="run-panel" data-testid="freeze-run" aria-busy={isActive(run, 'freeze')}>
    <div className="actions">
      <Locked t={t} id="freeze" lock={lock || lockOf({ busy: busy || working || isActive(run, 'freeze') })} onClick={start}>{t('freeze')}</Locked>
      {canCancelFreeze(run) && <Locked t={t} id="freeze-cancel" className="quiet" lock={lockOf({ busy: busy || working })} onClick={cancel}>{t('freezeCancel')}</Locked>}
    </div>
    <div role="status" aria-live="polite" data-testid="freeze-status">
      {run && <p><strong>{t(`freezeStatus_${run.status}`)}</strong></p>}
      {run && isActive(run, 'freeze') && <p>{t('freezeRunning')}</p>}
      {run?.status === 'succeeded' && <p data-testid="freeze-done">{t('freezeDone')}</p>}
      {run?.status === 'failed' && <p className="table-empty">{t('runFailed')}{run.lastErrorCode ? ` (${run.lastErrorCode})` : ''}</p>}
    </div>
    {refusal && <div data-testid="freeze-refused">
      <p className="table-empty" role="alert">{t('freezeRefused')}</p>
      {readinessOf({ error: refusal }) && <ReadinessNotice locale={locale} api={api} canRecord={canRecord} readiness={readinessOf({ error: refusal })} ready={ready} canRead={canRead} busy={busy} onDownloadWorkingReport={onDownloadWorkingReport} />}
    </div>}
    {message && <p className="table-empty" role="alert" data-testid="freeze-error">{message.text}</p>}
  </div>;
}
