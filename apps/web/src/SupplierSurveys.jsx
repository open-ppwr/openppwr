// SPDX-License-Identifier: Apache-2.0
//
// The survey screen of a supplier account: the surveys its customer put to it, the questions, saving of answers in part and
// submission. It makes its requests through `api(path, options)` and shows what comes back. The server shows this account only
// the surveys of the supplier it is assigned to; nothing on this screen filters them. `t(key)` gives the text in the language of
// the screen.

import { useCallback, useEffect, useState } from 'react';
import { fillText } from './surveys-copy.js';
import { Locked, lockOf } from './Locked.jsx';
import {
  answersBody, answersPath, appendPage, cellKey, displayAnswer, draftFromDetail, isOpenForAnswers, isSupplierAccount, requestPath, requestsPath, requiredMissing,
  submitPath, surveyFailureKey,
} from './surveys-logic.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

function Field({ question, value, onChange, t, id }) {
  const common = { id, 'aria-required': question.required || undefined };
  switch (question.kind) {
    case 'text': return <textarea {...common} rows={3} maxLength={question.constraints.maxLength ?? 2000} value={value ?? ''} onChange={(event) => onChange(event.target.value)} />;
    case 'number': return <><input {...common} inputMode="decimal" value={value ?? ''} onChange={(event) => onChange(event.target.value)} />{question.constraints.unitLabel && <span> {question.constraints.unitLabel}</span>}</>;
    case 'yes_no_unknown': return <select {...common} value={value ?? ''} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t('svChoose')}</option><option value="yes">{t('svYes')}</option><option value="no">{t('svNo')}</option><option value="unknown">{t('svUnknown')}</option>
    </select>;
    case 'single_choice': return <select {...common} value={value ?? ''} onChange={(event) => onChange(event.target.value)}>
      <option value="">{t('svChoose')}</option>{question.options.map((option) => <option key={option.code} value={option.code}>{option.label}</option>)}
    </select>;
    case 'multi_choice': return <fieldset id={id}>{question.options.map((option) => {
      const held = Array.isArray(value) ? value : [];
      return <label key={option.code}><input type="checkbox" checked={held.includes(option.code)} onChange={(event) => onChange(event.target.checked ? [...held, option.code] : held.filter((code) => code !== option.code))} /> {option.label}</label>;
    })}</fieldset>;
    case 'date': return <><input {...common} placeholder="YYYY-MM-DD" value={value ?? ''} onChange={(event) => onChange(event.target.value)} /><small> {t('svDateHelp')}</small></>;
    case 'evidence': return <><input {...common} aria-describedby={`${id}-help`} value={value ?? ''} onChange={(event) => onChange(event.target.value)} /><small id={`${id}-help`}> {fillText(t('svFileHelp'), { type: question.evidenceType ?? '' })}</small></>;
    default: return null;
  }
}

function SurveyForm({ t, api, id, onBack, onChanged }) {
  const [detail, setDetail] = useState(null);
  const [draft, setDraft] = useState({});
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);

  const load = useCallback(async () => {
    try {
      const fresh = await api(requestPath(id, { own: true }));
      setDetail(fresh);
      setDraft(draftFromDetail(fresh));
    } catch (error) { setFailure(surveyFailureKey(error)); }
  }, [api, id]);
  useEffect(() => { load(); }, [load]);

  const run = async (operation) => {
    setFailure(null); setNotice(null); setWorking(true);
    try { return await operation(); } catch (error) { setFailure(surveyFailureKey(error)); return null; } finally { setWorking(false); }
  };
  const save = () => run(async () => {
    const body = answersBody(detail, draft);
    if (body.answers.length === 0) return null;
    const saved = await api(answersPath(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(body) });
    setNotice(fillText(t('svSaved'), { n: saved.missingRequired }));
    await load();
    onChanged?.();
    return saved;
  });
  const submit = () => run(async () => {
    const body = answersBody(detail, draft);
    if (body.answers.length > 0) await api(answersPath(id), { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify(body) });
    await api(submitPath(id), { method: 'POST' });
    setNotice(t('svSubmitted'));
    await load();
    onChanged?.();
  });

  if (!detail) return <section data-testid="supplier-survey">{failure ? <p role="alert">{t(failure)}</p> : <p>{t('svBusy')}</p>}<button type="button" onClick={onBack}>{t('svBack')}</button></section>;
  const open = isOpenForAnswers(detail);
  const missing = requiredMissing(detail, draft);
  const subjects = detail.scopeKind === 'supplier' ? [{ id: '', name: '' }] : detail.subjects;
  const lastReturn = [...detail.rounds].reverse().find((round) => round.decision === 'returned');
  return <section data-testid="supplier-survey" aria-labelledby="supplier-survey-title">
    <button type="button" onClick={onBack}>{t('svBack')}</button>
    <h4 id="supplier-survey-title">{detail.templateTitle}</h4>
    <p>{t('svStatus')}: <strong data-testid="survey-status">{t(`svStatus${detail.status[0].toUpperCase()}${detail.status.slice(1)}`)}</strong>.
      {detail.dueOn && <> {t('svDue')}: {detail.dueOn}.</>}{detail.overdue && <> <strong>{t('svOverdue')}</strong></>}</p>
    {detail.noteToSupplier && <p data-testid="survey-note">{detail.noteToSupplier}</p>}
    {open && lastReturn && <p role="status" data-testid="survey-returned">{t('svReturnedBanner')} <q>{lastReturn.returnReason}</q></p>}
    {!open && <p data-testid="survey-readonly">{t('svReadOnly')}</p>}
    {failure && <p className="table-empty" role="alert" data-testid="survey-error">{t(failure)}</p>}
    {notice && <p role="status" data-testid="survey-notice">{notice}</p>}
    {detail.questions.map((question) => <div key={question.code} data-testid={`question-${question.code}`}>
      <h5>{question.label}{question.required && <small> ({t('svRequired')})</small>}</h5>
      {question.help && <p>{question.help}</p>}
      {subjects.map((subject) => {
        const key = cellKey(question.code, subject.id);
        const fieldId = `f-${question.code}-${subject.id || 'supplier'}`;
        return <div key={key}>
          {subject.name && <label htmlFor={fieldId}>{subject.name}</label>}
          {open
            ? <Field question={question} id={fieldId} value={draft[key]} t={t} onChange={(value) => setDraft((held) => ({ ...held, [key]: value }))} />
            : <p>{draft[key] === undefined ? t('svNoAnswer') : displayAnswer(question, draft[key], t)}</p>}
        </div>;
      })}
    </div>)}
    {open && <div className="actions">
      <Locked t={t} id="survey-save" lock={lockOf({ busy: working })} onClick={save}>{t('svSave')}</Locked>
      <Locked t={t} id="survey-submit" lock={lockOf({ busy: working, precondition: missing > 0 ? 'svIncomplete' : null })} onClick={submit}>{t('svSubmit')}</Locked>
      {missing > 0 && <span data-testid="survey-missing">{t('svIncomplete')} ({missing})</span>}
    </div>}
  </section>;
}

export function SupplierSurveys({ t, identity, api, testId = 'supplier-surveys' }) {
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [failure, setFailure] = useState(null);
  const allowed = isSupplierAccount(identity);

  const load = useCallback(async (cursor = null) => {
    try {
      const page = await api(requestsPath({ cursor, own: true }));
      setItems((held) => (cursor ? appendPage(held, page.items) : page.items));
      setNext(page.nextCursor ?? null);
      setLoaded(true);
    } catch (error) { setFailure(surveyFailureKey(error)); }
  }, [api]);
  useEffect(() => { if (allowed) load(); }, [allowed, load]);

  if (!allowed) return null;
  if (openId) return <SurveyForm t={t} api={api} id={openId} onBack={() => setOpenId(null)} onChanged={() => load()} />;
  return <section data-testid={testId} aria-labelledby={`${testId}-title`}>
    <h3 id={`${testId}-title`}>{t('svMyTitle')}</h3>
    <p>{t('svMyExplain')}</p>
    {failure && <p className="table-empty" role="alert" data-testid="survey-error">{t(failure)}</p>}
    {loaded && items.length === 0 ? <p className="table-empty" data-testid="survey-empty">{t('svMyEmpty')}</p> : <ul>
      {items.map((item) => <li key={item.id}>
        {item.templateTitle} — {t(`svStatus${item.status[0].toUpperCase()}${item.status.slice(1)}`)}{item.overdue && <> — {t('svOverdue')}</>}{item.dueOn && <> — {t('svDue')}: {item.dueOn}</>}
        {' '}<button type="button" onClick={() => setOpenId(item.id)}>{t('svOpen')}</button>
      </li>)}
    </ul>}
    {next && <button type="button" onClick={() => load(next)}>{t('svLoadMore')}</button>}
  </section>;
}
