// SPDX-License-Identifier: Apache-2.0
//
// The button of the working report, with the sentence that says how it differs from the dossier. It sits at the results and at the
// message of a refused freeze. It makes the request through `onDownload(format)` and shows what comes back; it decides nothing.

import { useCallback, useState } from 'react';
import { Locked, lockOf } from './Locked.jsx';
import { translate } from './i18n.js';
import { WORKING_REPORT_FORMATS, workingReportFailureKey } from './working-report-logic.js';

export function WorkingReportPanel({ locale, ready, canRead, busy, filtered = null, offered = false, onDownload, testId = 'working-report' }) {
  const t = useCallback((key) => translate(locale, key), [locale]);
  const [format, setFormat] = useState('pdf');
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState(null);
  const lock = lockOf({ signedOut: !ready, permission: ready && !canRead ? 'read' : null, busy: busy || working });
  const run = async () => {
    setFailure(null);
    setWorking(true);
    try {
      await onDownload(format);
    } catch (error) {
      setFailure(workingReportFailureKey(error?.code));
    } finally {
      setWorking(false);
    }
  };
  return <section className="working-report" data-testid={testId} aria-labelledby={`${testId}-title`}>
    <h4 id={`${testId}-title`}>{t('wrTitle')}</h4>
    {offered && <p data-testid={`${testId}-offered`}>{t('wrOffered')}</p>}
    <p data-testid={`${testId}-explain`}>{t('wrExplain')}</p>
    <p data-testid={`${testId}-difference`}><strong>{t('wrDifference')}</strong></p>
    {filtered !== null && <p data-testid={`${testId}-scope`}>{t(filtered ? 'wrScopeFiltered' : 'wrScopeAll')}</p>}
    <div className="actions">
      <label>{t('wrFormat')}
        <select data-testid={`${testId}-format`} value={format} onChange={(event) => setFormat(event.target.value)}>
          {WORKING_REPORT_FORMATS.map((value) => <option key={value} value={value}>{t(`wrFormat${value[0].toUpperCase()}${value.slice(1)}`)}</option>)}
        </select>
      </label>
      <Locked t={t} id={`${testId}-download`} lock={lock} onClick={run}>{working ? t('wrBusy') : t('wrDownload')}</Locked>
    </div>
    {failure && <p className="table-empty" role="alert" data-testid={`${testId}-error`}>{t(failure)}</p>}
  </section>;
}
