// SPDX-License-Identifier: Apache-2.0
//
// The computed views and the impact of a rule package. Both are read-only and information only: they show what was recorded and what a loaded
// rule package would change, and say nothing about conformity. Lists are read page by page with the cursor of the API.

import { useState } from 'react';
import { translate } from './i18n.js';
import { fill } from './v2-copy.js';
import { VIEW_SPECS, impactChanged, impactCounts, impactPath, viewCell, viewPath, viewSpec } from './views-logic.js';

const FILTER_KEY = { operatorId: 'viewsFilterOperator', country: 'viewsFilterCountry', year: 'viewsFilterYear', plantCode: 'viewsFilterPlant', q: 'viewsFilterSearch' };

function Problem({ t, error }) {
  return <p className="sign-in-status" role="alert" data-testid="views-error">{t('viewsError')}{error?.code ? ` (${error.code})` : ''}</p>;
}

export function ViewsPanel({ locale, api, onSessionEnded }) {
  const t = (key) => translate(locale, key);
  const [view, setView] = useState(VIEW_SPECS[0].id);
  const [filters, setFilters] = useState({});
  const [state, setState] = useState({ status: 'idle', items: [], next: null, ignored: [] });
  const spec = viewSpec(view);

  const load = async (cursor) => {
    const { path, ignored } = viewPath(view, filters, { cursor });
    setState((previous) => ({ ...previous, status: 'loading', ignored }));
    try {
      const page = await api(path);
      setState((previous) => ({ status: 'ready', items: cursor ? [...previous.items, ...page.items] : page.items, next: page.nextCursor ?? null, ignored }));
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setState((previous) => ({ ...previous, status: 'error', error }));
    }
  };

  return <div className="views-panel" data-testid="views-panel">
    <h3 id="views-title">{t('viewsTitle')}</h3>
    <p className="field-help">{t('viewsHelp')}</p>
    <div className="form-grid">
      <label htmlFor="views-kind">{t('viewsKind')}
        <select id="views-kind" data-testid="views-kind" value={view} onChange={(event) => { setView(event.target.value); setState({ status: 'idle', items: [], next: null, ignored: [] }); }}>
          {VIEW_SPECS.map((item) => <option key={item.id} value={item.id}>{t(`viewsName_${item.id}`)}</option>)}
        </select>
      </label>
      {spec.filters.map((name) => <label key={name} htmlFor={`views-filter-${name}`}>{t(FILTER_KEY[name])}
        <input id={`views-filter-${name}`} data-testid={`views-filter-${name}`} value={filters[name] ?? ''} onChange={(event) => setFilters({ ...filters, [name]: event.target.value })} autoComplete="off" />
      </label>)}
    </div>
    <div className="actions"><button type="button" data-testid="views-show" onClick={() => load(null)}>{t('viewsShow')}</button></div>
    <p className="field-help" data-testid="views-note">{t(`viewsNote_${spec.id}`)}</p>
    {state.ignored.length > 0 && <p className="table-empty" role="status" data-testid="views-ignored">{fill(t('subjectFilterIgnored'), { fields: state.ignored.map((name) => t(FILTER_KEY[name])).join('; ') })}</p>}
    {state.status === 'loading' && <p className="table-empty" role="status" aria-busy="true">{t('regLoading')}</p>}
    {state.status === 'error' && <Problem t={t} error={state.error} />}
    {state.status !== 'idle' && state.status !== 'error' && state.status !== 'loading' && state.items.length === 0 && <p className="table-empty" data-testid="views-empty">{t('viewsEmpty')}</p>}
    {state.items.length > 0 && <div className="table-wrap" role="region" aria-labelledby="views-title" tabIndex={0}>
      <table data-testid="views-table">
        <caption className="sr-only">{t(`viewsName_${spec.id}`)}</caption>
        <thead><tr>{spec.columns.map((name) => <th key={name} scope="col">{t(`viewsCol_${name}`)}</th>)}</tr></thead>
        <tbody>{state.items.map((row, index) => <tr key={index}>{spec.columns.map((name) => <td key={name}>{name === 'reason' && row.reason ? t(`viewsReason_${row.reason}`) : viewCell(name, row[name], row)}</td>)}</tr>)}</tbody>
      </table>
    </div>}
    {state.next && <div className="actions"><button type="button" className="quiet" data-testid="views-more" onClick={() => load(state.next)}>{t('viewsMore')}</button></div>}
  </div>;
}

export function ImpactPanel({ locale, api, packageId, version, onSessionEnded }) {
  const t = (key) => translate(locale, key);
  const [state, setState] = useState({ status: 'idle', items: [], next: null, ruleCount: null });
  const load = async (cursor) => {
    setState((previous) => ({ ...previous, status: 'loading' }));
    try {
      const page = await api(impactPath(packageId, { version, cursor }));
      setState((previous) => ({ status: 'ready', items: cursor ? [...previous.items, ...page.items] : page.items, next: page.nextCursor ?? null, ruleCount: page.ruleCount }));
    } catch (error) {
      if (error?.status === 401) onSessionEnded?.(error);
      setState((previous) => ({ ...previous, status: 'error', error }));
    }
  };
  return <div className="impact-panel" data-testid="impact-panel">
    <h3 id="impact-title">{fill(t('impactTitle'), { package: `${packageId}@${version}` })}</h3>
    <p className="field-help">{t('impactHelp')}</p>
    <div className="actions"><button type="button" data-testid="impact-show" onClick={() => load(null)}>{t('impactShow')}</button></div>
    {state.status === 'loading' && <p className="table-empty" role="status" aria-busy="true">{t('regLoading')}</p>}
    {state.status === 'error' && <Problem t={t} error={state.error} />}
    {state.status === 'ready' && state.items.length === 0 && <p className="table-empty" data-testid="impact-empty">{t('impactEmpty')}</p>}
    {state.items.length > 0 && <div className="table-wrap" role="region" aria-labelledby="impact-title" tabIndex={0}>
      <table data-testid="impact-table">
        <caption className="sr-only">{t('impactTitleShort')}</caption>
        <thead><tr><th scope="col">{t('impactColRule')}</th><th scope="col">{t('impactColSubject')}</th><th scope="col">{t('impactColBefore')}</th><th scope="col">{t('impactColAfter')}</th><th scope="col">{t('impactColCompared')}</th></tr></thead>
        <tbody>{state.items.map((item) => <tr key={`${item.ruleId}-${item.version}`} data-changed={impactChanged(item) ? 'true' : 'false'}>
          <td><code>{item.ruleId}</code> {item.version}{item.previousVersion ? ` (${t('impactReplaces')} ${item.previousVersion})` : ''}</td>
          <td>{item.subjectChange ? fill(t('impactSubjectChanged'), { from: t(`subjectKind_${item.subjectChange.from}`), to: t(`subjectKind_${item.subjectChange.to}`) }) : t(`subjectKind_${item.subjectKind}`)}</td>
          <td>{(impactCounts(item.before) ?? []).map(([name, n]) => `${name}: ${n}`).join(' · ') || '—'}</td>
          <td>{(impactCounts(item.after) ?? []).map(([name, n]) => `${name}: ${n}`).join(' · ') || '—'}</td>
          <td>{item.comparison ? fill(t('impactCompared'), { unchanged: item.comparison.unchanged, changed: item.comparison.changed, onlyBefore: item.comparison.onlyBefore, onlyAfter: item.comparison.onlyAfter }) : (item.reason ? t(`impactReason_${item.reason}`) : '—')}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    {state.next && <div className="actions"><button type="button" className="quiet" data-testid="impact-more" onClick={() => load(state.next)}>{t('viewsMore')}</button></div>}
  </div>;
}
