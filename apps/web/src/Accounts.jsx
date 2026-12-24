// SPDX-License-Identifier: Apache-2.0
//
// The accounts screen of the tenant administrator: the named accounts of the people who work in the installation, with the
// creation of an account, blocking and the renewal of a credential. It makes its requests through `api(path, options)` (the
// request function of the workbench, which carries the credential of the person signed in) and shows what comes back; every
// decision belongs to the server. The credential of a new or renewed account is held in this component's state only, shown
// once, and discarded by the button below it.

import { useCallback, useEffect, useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { fill } from './accounts-copy.js';
import {
  ACCOUNTS_PERMISSION, ACCOUNT_ROLES, accountActionPath, accountFailureKey, accountStatus, accountsListPath, appendAccounts, canManageAccounts, createAccountRequest,
  formatDay, isOwnAccount, issuedFromCreate, issuedFromRenew, renewAccountRequest,
} from './accounts-logic.js';

const JSON_HEADERS = { 'content-type': 'application/json' };

export function Accounts({ t, identity, api, busy = false, now = Date.now(), testId = 'accounts' }) {
  const allowed = canManageAccounts(identity);
  const [items, setItems] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [working, setWorking] = useState(false);
  const [form, setForm] = useState({ displayName: '', role: 'compliance_manager', validDays: '' });
  const [problem, setProblem] = useState(null);
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const [issued, setIssued] = useState(null);
  const [copied, setCopied] = useState(null);

  const guarded = useCallback(async (operation) => {
    setFailure(null);
    setProblem(null);
    setNotice(null);
    setWorking(true);
    try {
      return await operation();
    } catch (error) {
      setFailure(accountFailureKey(error));
      return null;
    } finally {
      setWorking(false);
    }
  }, []);

  const load = useCallback((cursor = null) => guarded(async () => {
    const page = await api(accountsListPath(cursor));
    setItems((held) => (cursor ? appendAccounts(held, page.items) : page.items));
    setNextCursor(page.nextCursor ?? null);
    setLoaded(true);
  }), [api, guarded]);

  useEffect(() => { if (allowed && !loaded) load(); }, [allowed]); // eslint-disable-line react-hooks/exhaustive-deps

  const lock = lockOf({ signedOut: !identity, permission: identity && !allowed ? ACCOUNTS_PERMISSION : null, busy: busy || working });

  if (identity && !allowed) {
    return <section className="accounts" data-testid={testId} aria-labelledby={`${testId}-title`}>
      <h3 id={`${testId}-title`}>{t('accTitle')}</h3>
      <p data-testid={`${testId}-no-rights`}>{t('accNoRights')}</p>
    </section>;
  }

  const create = async () => {
    const request = createAccountRequest(form);
    if (!request.ok) { setProblem(request.problem); return; }
    const result = await guarded(() => api('/v2/accounts', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(request.body) }));
    if (!result) return;
    setIssued(issuedFromCreate(result));
    setCopied(null);
    setForm({ displayName: '', role: form.role, validDays: '' });
    await load();
  };

  const block = async (item) => {
    const question = isOwnAccount(identity, item) ? t('accBlockOwnConfirm') : fill(t('accBlockConfirm'), { name: item.displayName });
    if (!globalThis.confirm?.(question)) return;
    const result = await guarded(() => api(accountActionPath(item.id, 'block'), { method: 'POST' }));
    if (!result) return;
    setNotice(fill(t(result.blocked ? 'accBlockedResult' : 'accAlreadyBlocked'), { name: item.displayName, count: result.revokedSessions }));
    await load();
  };

  const renew = async (item) => {
    if (!globalThis.confirm?.(fill(t('accRenewConfirm'), { name: item.displayName }))) return;
    const request = renewAccountRequest('');
    const result = await guarded(() => api(accountActionPath(item.id, 'renew'), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(request.body) }));
    if (!result) return;
    setIssued(issuedFromRenew(result, item));
    setCopied(null);
    await load();
  };

  const copy = async () => {
    try {
      await globalThis.navigator.clipboard.writeText(issued.credential);
      setCopied('accCopied');
    } catch {
      setCopied('accCopyFailed');
    }
  };

  const issuedKey = { created: 'accIssuedCreated', renewed: 'accIssuedRenewed', renewedBlocked: 'accIssuedRenewedBlocked' };

  return <section className="accounts" data-testid={testId} aria-labelledby={`${testId}-title`}>
    <h3 id={`${testId}-title`}>{t('accTitle')}</h3>
    <p data-testid={`${testId}-intro`}>{t('accIntro')}</p>

    {issued && <div className="account-panel issued-credential" role="alert" data-testid={`${testId}-issued`}>
      <h4>{fill(t('accIssuedTitle'), { name: issued.name })}</h4>
      <p>{t(issuedKey[issued.kind])} {fill(t('accIssuedRole'), { role: t(`role_${issued.role}`) })} {fill(t('accIssuedExpires'), { date: formatDay(issued.expiresAt) })}</p>
      <p><strong data-testid={`${testId}-issued-once`}>{t('accIssuedOnce')}</strong></p>
      <p><code data-testid={`${testId}-issued-credential`}>{issued.credential}</code></p>
      <p>{t('accIssuedHow')} „{t('advancedToken')}” {t('accIssuedHowEnd')}</p>
      <div className="actions">
        <button type="button" data-testid={`${testId}-copy`} onClick={copy}>{t('accCopy')}</button>
        <button type="button" className="quiet" data-testid={`${testId}-issued-done`} onClick={() => { setIssued(null); setCopied(null); }}>{t('accIssuedDone')}</button>
      </div>
      {copied && <p data-testid={`${testId}-copied`}>{t(copied)}</p>}
    </div>}

    <div className="form-grid" data-testid={`${testId}-form`}>
      <h4>{t('accNewTitle')}</h4>
      <label htmlFor={`${testId}-name`}>{t('accNewName')}
        <input id={`${testId}-name`} data-testid={`${testId}-name`} type="text" maxLength={120} autoComplete="off" value={form.displayName}
          onChange={(event) => { setForm({ ...form, displayName: event.target.value }); setProblem(null); }}/>
      </label>
      <label htmlFor={`${testId}-role`}>{t('accNewRole')}
        <select id={`${testId}-role`} data-testid={`${testId}-role`} value={form.role} onChange={(event) => { setForm({ ...form, role: event.target.value }); setProblem(null); }}>
          {ACCOUNT_ROLES.map((role) => <option key={role} value={role}>{t(`role_${role}`)}</option>)}
        </select>
      </label>
      <p className="field-help" data-testid={`${testId}-role-use`}>{t(`roleUse_${form.role}`)}</p>
      <label htmlFor={`${testId}-days`}>{t('accNewDays')}
        <input id={`${testId}-days`} data-testid={`${testId}-days`} type="text" inputMode="numeric" autoComplete="off" value={form.validDays}
          onChange={(event) => { setForm({ ...form, validDays: event.target.value }); setProblem(null); }}/>
      </label>
      <small className="field-help">{t('accNewHelp')}</small>
      <Locked t={t} id={`${testId}-create`} lock={lock} onClick={create}>{working ? t('accCreating') : t('accCreate')}</Locked>
      {problem && <p className="table-empty" role="alert" data-testid={`${testId}-problem`}>{t(problem)}</p>}
    </div>

    {failure && <p className="table-empty" role="alert" data-testid={`${testId}-error`}>{t(failure)}</p>}
    {notice && <p role="status" data-testid={`${testId}-notice`}>{notice}</p>}

    <div className="actions">
      <Locked t={t} id={`${testId}-load`} className="quiet" lock={lock} onClick={() => load()}>{loaded ? t('accReload') : t('accLoad')}</Locked>
    </div>
    {!loaded && !working && <p className="table-empty" data-testid={`${testId}-empty`}>{t('accEmpty')}</p>}
    {loaded && <div className="table-wrap"><table data-testid={`${testId}-table`}>
      <thead><tr>
        <th>{t('accColName')}</th><th>{t('accColRole')}</th><th>{t('accColStatus')}</th><th>{t('accColExpires')}</th><th>{t('accColCreated')}</th><th>{t('accColActions')}</th>
      </tr></thead>
      <tbody>{items.map((item) => {
        const status = accountStatus(item, now);
        const own = isOwnAccount(identity, item);
        return <tr key={item.id} data-testid={`${testId}-row`} data-status={status}>
          <td>{item.displayName}{own ? ` (${t('accYou')})` : ''}</td>
          <td>{t(`role_${item.role}`)}</td>
          <td>{t(`accStatus${status[0].toUpperCase()}${status.slice(1)}`)}</td>
          <td>{formatDay(item.credentialExpiresAt)}</td>
          <td>{formatDay(item.createdAt)}</td>
          <td className="actions">
            {status !== 'blocked' && <Locked t={t} id={`${testId}-block-${item.id}`} className="quiet" lock={lock} onClick={() => block(item)}>{t('accBlock')}</Locked>}
            <Locked t={t} id={`${testId}-renew-${item.id}`} className="quiet" lock={lock} onClick={() => renew(item)}>{t('accRenew')}</Locked>
          </td>
        </tr>;
      })}</tbody>
    </table></div>}
    {loaded && nextCursor && <Locked t={t} id={`${testId}-more`} className="quiet" lock={lock} onClick={() => load(nextCursor)}>{t('accLoadMore')}</Locked>}
  </section>;
}

