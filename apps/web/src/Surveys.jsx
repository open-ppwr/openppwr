// SPDX-License-Identifier: Apache-2.0
//
// The survey screen of the staff: requests (list, detail with the answers of every round, send, cancel, accept, return with a
// reason, export), templates (list, create from JSON, publish, retire, new version) and the creation of requests. It makes its
// requests through `api(path, options)` (the request function of the workbench) and shows what comes back; every decision belongs
// to the server. `t(key)` gives the text in the language of the screen; `download(path, fileName)` is optional and, when given,
// offers the exports.

import { useCallback, useEffect, useState } from 'react';
import { fillText } from './surveys-copy.js';
import { Locked, lockOf } from './Locked.jsx';
import {
  appendPage, canManageSurveys, canReadSurveys, createRequestBody, exportPath, parseTemplateJson, requestActionPath, requestActions,
  requestPath, requestsPath, returnRequestBody, surveyFailureKey, templateActionPath, templatesPath, displayAnswer,
} from './surveys-logic.js';

const JSON_HEADERS = { 'content-type': 'application/json' };
const EXAMPLE_TEMPLATE = JSON.stringify({
  code: 'site-profile', title: { en: 'Site profile' }, intro: { en: 'Facts about your site.' },
  questions: [{ code: 'sites', kind: 'number', required: true, label: { en: 'How many sites do you operate?' }, constraints: { min: 0 } }],
}, null, 2);

function AnswerList({ detail, round, t }) {
  const questions = new Map(detail.questions.map((question) => [question.code, question]));
  if (round.answers.length === 0) return <p className="table-empty">{t('svNoAnswer')}</p>;
  return <table className="data-table" data-testid="survey-answers">
    <thead><tr>{detail.scopeKind !== 'supplier' && <th>{t('svSubject')}</th>}<th>{t('svQuestions')}</th><th>{t('svAnswer')}</th></tr></thead>
    <tbody>{round.answers.map((answer) => {
      const question = questions.get(answer.questionCode);
      const subject = detail.subjects.find((item) => item.id === answer.subjectId);
      return <tr key={`${answer.questionCode}/${answer.subjectId}`}>
        {detail.scopeKind !== 'supplier' && <td>{subject?.name ?? answer.subjectId}</td>}
        <td>{question?.label ?? answer.questionCode}</td>
        <td>{question ? displayAnswer(question, answer.value, t) : String(answer.value)}</td>
      </tr>;
    })}</tbody>
  </table>;
}

function RequestDetail({ t, identity, api, download, id, onBack, onChanged }) {
  const [detail, setDetail] = useState(null);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState(null);
  const [reason, setReason] = useState('');
  const [reasonMissing, setReasonMissing] = useState(false);

  const load = useCallback(async () => {
    try { setDetail(await api(requestPath(id))); } catch (error) { setFailure(surveyFailureKey(error)); }
  }, [api, id]);
  useEffect(() => { load(); }, [load]);

  const act = async (action, options = {}) => {
    setFailure(null);
    setWorking(true);
    try {
      await api(requestActionPath(id, action), options);
      await load();
      onChanged?.();
    } catch (error) {
      setFailure(surveyFailureKey(error));
    } finally {
      setWorking(false);
    }
  };
  const giveBack = () => {
    const body = returnRequestBody(reason);
    if (body.reason === '') { setReasonMissing(true); return; }
    setReasonMissing(false);
    act('return', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  };

  if (!detail) return <section data-testid="survey-detail">{failure ? <p role="alert">{t(failure)}</p> : <p>{t('svBusy')}</p>}<button type="button" onClick={onBack}>{t('svBack')}</button></section>;
  const actions = requestActions(detail, identity);
  return <section data-testid="survey-detail" aria-labelledby="survey-detail-title">
    <button type="button" onClick={onBack}>{t('svBack')}</button>
    <h4 id="survey-detail-title">{detail.templateTitle} ({t('svVersion')} {detail.templateVersion})</h4>
    <p>{t('svSupplier')}: {detail.supplierName}. {t('svStatus')}: <strong data-testid="survey-status">{t(`svStatus${detail.status[0].toUpperCase()}${detail.status.slice(1)}`)}</strong>. {t('svRound')}: {detail.round}.
      {detail.dueOn && <> {t('svDue')}: {detail.dueOn}.</>}{detail.overdue && <> <strong>{t('svOverdue')}</strong></>}</p>
    {failure && <p className="table-empty" role="alert" data-testid="survey-error">{t(failure)}</p>}
    {detail.status === 'draft' || detail.status === 'sent' || detail.status === 'in_progress' ? <>
      <label>{t('svRequestText')}
        <textarea readOnly rows={8} value={detail.requestText[t('svLocale')] ?? detail.requestText.en} data-testid="survey-request-text" />
      </label>
      <p>{t('svRequestTextHelp')}</p>
    </> : null}
    <div className="actions">
      {actions.send && <Locked t={t} id="survey-send" lock={lockOf({ busy: working })} onClick={() => act('send', { method: 'POST' })}>{t('svSend')}</Locked>}
      {actions.send && <span>{t('svSendHelp')}</span>}
      {actions.cancel && <Locked t={t} id="survey-cancel" lock={lockOf({ busy: working })} onClick={() => act('cancel', { method: 'POST' })}>{t('svCancel')}</Locked>}
      {download && <button type="button" onClick={() => download(exportPath(id, 'json'), `survey-${id}.json`)}>{t('svExportJson')}</button>}
      {download && <button type="button" onClick={() => download(exportPath(id, 'csv'), `survey-${id}.csv`)}>{t('svExportCsv')}</button>}
    </div>
    {detail.rounds.map((round) => <article key={round.round} data-testid={`survey-round-${round.round}`}>
      <h5>{t('svRound')} {round.round}</h5>
      <AnswerList detail={detail} round={round} t={t} />
      {round.answersSha256 && <p>{t('svHash')}: <code>{round.answersSha256}</code>{round.answersHashMatches === false && <strong role="alert"> {t('svHashMismatch')}</strong>}</p>}
      {round.returnReason && <p>{t('svReturnedReason')}: {round.returnReason}</p>}
    </article>)}
    {(actions.accept || actions.return) && <div data-testid="survey-review">
      <p>{t('svReviewNote')}</p>
      <label>{t('svReturnReason')}
        <textarea rows={3} maxLength={1000} value={reason} onChange={(event) => setReason(event.target.value)} aria-invalid={reasonMissing} data-testid="survey-return-reason" />
      </label>
      {reasonMissing && <p role="alert">{t('svReturnReasonMissing')}</p>}
      <div className="actions">
        {actions.accept && <Locked t={t} id="survey-accept" lock={lockOf({ busy: working })} onClick={() => act('accept', { method: 'POST' })}>{t('svAccept')}</Locked>}
        {actions.return && <Locked t={t} id="survey-return" lock={lockOf({ busy: working })} onClick={giveBack}>{t('svReturn')}</Locked>}
      </div>
    </div>}
  </section>;
}

function Requests({ t, identity, api, download, templates }) {
  const [items, setItems] = useState([]);
  const [next, setNext] = useState(null);
  const [status, setStatus] = useState('');
  const [openId, setOpenId] = useState(null);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const [form, setForm] = useState({ templateId: '', scopeKind: 'supplier', supplierIds: '', dueOn: '', note: '' });
  const manage = canManageSurveys(identity);

  const load = useCallback(async (cursor = null) => {
    try {
      const page = await api(requestsPath({ status, cursor }));
      setItems((held) => (cursor ? appendPage(held, page.items) : page.items));
      setNext(page.nextCursor ?? null);
    } catch (error) { setFailure(surveyFailureKey(error)); }
  }, [api, status]);
  useEffect(() => { load(); }, [load]);

  const create = async () => {
    setFailure(null); setNotice(null);
    try {
      await api('/v2/survey-requests', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(createRequestBody(form)) });
      setNotice('svCreated');
      await load();
    } catch (error) { setFailure(surveyFailureKey(error)); }
  };

  if (openId) return <RequestDetail t={t} identity={identity} api={api} download={download} id={openId} onBack={() => setOpenId(null)} onChanged={() => load()} />;
  const published = templates.filter((template) => template.status === 'published');
  return <div data-testid="survey-requests">
    <label>{t('svStatus')}
      <select value={status} onChange={(event) => setStatus(event.target.value)} data-testid="survey-status-filter">
        <option value="">—</option>
        {['draft', 'sent', 'in_progress', 'submitted', 'accepted', 'cancelled'].map((value) => <option key={value} value={value}>{t(`svStatus${value[0].toUpperCase()}${value.slice(1)}`)}</option>)}
      </select>
    </label>
    {failure && <p className="table-empty" role="alert" data-testid="survey-error">{t(failure)}</p>}
    {notice && <p role="status">{t(notice)}</p>}
    {items.length === 0 ? <p className="table-empty">{t('svEmptyRequests')}</p> : <table className="data-table">
      <thead><tr><th>{t('svSupplier')}</th><th>{t('svTemplate')}</th><th>{t('svStatus')}</th><th>{t('svDue')}</th><th /></tr></thead>
      <tbody>{items.map((item) => <tr key={item.id}>
        <td>{item.supplierName}</td><td>{item.templateTitle}</td>
        <td>{t(`svStatus${item.status[0].toUpperCase()}${item.status.slice(1)}`)}{item.overdue && <> — {t('svOverdue')}</>}</td>
        <td>{item.dueOn ?? ''}</td>
        <td><button type="button" onClick={() => setOpenId(item.id)}>{t('svOpen')}</button></td>
      </tr>)}</tbody>
    </table>}
    {next && <button type="button" onClick={() => load(next)}>{t('svLoadMore')}</button>}
    {manage && <fieldset data-testid="survey-new-request">
      <legend>{t('svNewRequest')}</legend>
      <label>{t('svTemplate')}
        <select value={form.templateId} onChange={(event) => setForm({ ...form, templateId: event.target.value })} data-testid="survey-new-template">
          <option value="">{t('svChoose')}</option>
          {published.map((template) => <option key={template.id} value={template.id}>{template.title} ({t('svVersion')} {template.version})</option>)}
        </select>
      </label>
      <label>{t('svScope')}
        <select value={form.scopeKind} onChange={(event) => setForm({ ...form, scopeKind: event.target.value })}>
          <option value="supplier">{t('svScopeSupplier')}</option><option value="packaging">{t('svScopePackaging')}</option><option value="component">{t('svScopeComponent')}</option>
        </select>
      </label>
      <label>{t('svSuppliersIds')}
        <textarea rows={4} value={form.supplierIds} onChange={(event) => setForm({ ...form, supplierIds: event.target.value })} />
      </label>
      <p>{t('svSuppliersHelp')}</p>
      <label>{t('svDue')} ({t('svDateHelp')})<input value={form.dueOn} onChange={(event) => setForm({ ...form, dueOn: event.target.value })} /></label>
      <label>{t('svNote')}<textarea rows={2} maxLength={1000} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} /></label>
      <Locked t={t} id="survey-create-requests" lock={lockOf({ precondition: !form.templateId || !form.supplierIds.trim() ? 'svNeedsTemplateAndSuppliers' : null })} onClick={create}>{t('svCreate')}</Locked>
      {(!form.templateId || !form.supplierIds.trim()) && <span> {t('svChoose')}: {t('svTemplate')}, {t('svSuppliersIds')}.</span>}
    </fieldset>}
  </div>;
}

function Templates({ t, identity, api, items, next, reload, loadMore }) {
  const [text, setText] = useState(EXAMPLE_TEMPLATE);
  const [failure, setFailure] = useState(null);
  const manage = canManageSurveys(identity);
  const act = async (path, options) => {
    setFailure(null);
    try { await api(path, options); await reload(); } catch (error) { setFailure(surveyFailureKey(error)); }
  };
  const create = () => {
    const parsed = parseTemplateJson(text);
    if (parsed.problem) { setFailure(parsed.problem); return; }
    act('/v2/survey-templates', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(parsed.body) });
  };
  return <div data-testid="survey-templates">
    {failure && <p className="table-empty" role="alert" data-testid="survey-error">{t(failure)}</p>}
    {items.length === 0 ? <p className="table-empty">{t('svEmptyTemplates')}</p> : <table className="data-table">
      <thead><tr><th>{t('svTemplate')}</th><th>{t('svVersion')}</th><th>{t('svStatus')}</th><th>{t('svQuestions')}</th><th /></tr></thead>
      <tbody>{items.map((item) => <tr key={item.id}>
        <td>{item.title} <code>{item.code}</code></td><td>{item.version}</td>
        <td>{item.status === 'draft' ? t('svStatusDraft') : t(`svStatus${item.status[0].toUpperCase()}${item.status.slice(1)}`)}</td><td>{item.questionCount}</td>
        <td>{manage && <>
          {item.status === 'draft' && <button type="button" onClick={() => act(templateActionPath(item.id, 'publish'), { method: 'POST' })}>{t('svPublish')}</button>}
          {item.status === 'published' && <button type="button" onClick={() => act(templateActionPath(item.id, 'retire'), { method: 'POST' })}>{t('svRetire')}</button>}
          {item.status !== 'draft' && <button type="button" onClick={() => act(templateActionPath(item.id, 'versions'), { method: 'POST' })}>{t('svNewVersion')}</button>}
        </>}</td>
      </tr>)}</tbody>
    </table>}
    {next && <button type="button" onClick={loadMore}>{t('svLoadMore')}</button>}
    {manage && <div>
      <label>{t('svTemplateJson')}<textarea rows={12} value={text} onChange={(event) => setText(event.target.value)} data-testid="survey-template-json" /></label>
      <p>{t('svTemplateJsonHelp')}</p>
      <button type="button" onClick={create} data-testid="survey-create-template">{t('svCreateTemplate')}</button>
    </div>}
  </div>;
}

export function Surveys({ t, identity, api, download = null, testId = 'surveys' }) {
  const [tab, setTab] = useState('requests');
  const [templates, setTemplates] = useState([]);
  const [next, setNext] = useState(null);
  const loadTemplates = useCallback(async (cursor = null) => {
    try {
      const page = await api(templatesPath(cursor));
      setTemplates((held) => (cursor ? appendPage(held, page.items) : page.items));
      setNext(page.nextCursor ?? null);
    } catch { /* the tabs show their own failures */ }
  }, [api]);
  useEffect(() => { if (canReadSurveys(identity)) loadTemplates(); }, [identity, loadTemplates]);

  if (!canReadSurveys(identity)) {
    return <section data-testid={testId} aria-labelledby={`${testId}-title`}><h3 id={`${testId}-title`}>{t('svTitle')}</h3><p data-testid={`${testId}-no-rights`}>{t('svNoRights')}</p></section>;
  }
  return <section data-testid={testId} aria-labelledby={`${testId}-title`}>
    <h3 id={`${testId}-title`}>{t('svTitle')}</h3>
    <p>{t('svExplain')}</p>
    <div role="tablist" className="actions">
      <button type="button" role="tab" aria-selected={tab === 'requests'} onClick={() => setTab('requests')}>{t('svTabRequests')}</button>
      <button type="button" role="tab" aria-selected={tab === 'templates'} onClick={() => setTab('templates')}>{t('svTabTemplates')}</button>
    </div>
    {tab === 'requests'
      ? <Requests t={t} identity={identity} api={api} download={download} templates={templates} />
      : <Templates t={t} identity={identity} api={api} items={templates} next={next} reload={() => loadTemplates()} loadMore={() => loadTemplates(next)} />}
  </section>;
}

export { fillText };
