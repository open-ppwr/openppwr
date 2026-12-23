// SPDX-License-Identifier: Apache-2.0
//
// The answer of a refused freeze: what is missing, in counts and short lists, with a jump to the gap, the assessment or the
// result each line is about. Shown beside the freeze button in step 06, and only while the last action was that refusal.

import { useCallback } from 'react';
import { translate } from './i18n.js';
import { JUMPS, gapAnchor } from './readiness-logic.js';
import { WorkingReportPanel } from './WorkingReportPanel.jsx';

const fill = (text, values) => String(text).replace(/\{(\w+)\}/gu, (match, name) => (Object.hasOwn(values, name) ? String(values[name]) : match));

// Scrolls to the element a line is about when it is on the page, otherwise to the section that holds it.
function jump(event, ids) {
  for (const id of ids) {
    const target = window.document.getElementById(id);
    if (target) {
      event.preventDefault();
      target.scrollIntoView({ block: 'center' });
      if (target.tabIndex < 0) target.tabIndex = -1;
      target.focus({ preventScroll: true });
      return;
    }
  }
}

function Block({ t, title, help, list, children, testId }) {
  if (list.count === 0) return null;
  return <section className="rd-block" data-testid={testId}>
    <h4>{fill(title, { count: list.count })}</h4>
    <p className="field-help">{help}</p>
    <div className="table-wrap" role="region" tabIndex={0} aria-label={fill(title, { count: list.count })}><table>{children}</table></div>
    {list.truncated && <p className="field-help">{fill(t('rdTruncated'), { shown: list.items.length, count: list.count })}</p>}
  </section>;
}

export function ReadinessNotice({ locale, readiness, ready = true, canRead = true, busy = false, onDownloadWorkingReport }) {
  const t = useCallback((key) => translate(locale, key), [locale]);
  if (!readiness) return null;
  const link = (label, section, ids = []) => <a href={`#${section}`} onClick={(event) => jump(event, ids.length ? ids : [section])}>{label}</a>;
  return <div className="reg-problem rd-notice" role="alert" data-testid="readiness">
    <strong>{t('rdTitle')}</strong>
    <p>{t('rdIntro')}</p>
    <p data-testid="readiness-counts">{fill(t('rdCounts'), { packaging: readiness.packagingCount, rules: readiness.rulesInForce.length, expected: readiness.expectedAssessments })}</p>
    {readiness.noRulesInForce && <p data-testid="readiness-no-rules">{t('rdNoRules')}</p>}
    {readiness.packagingCount === 0 && <p data-testid="readiness-no-packaging">{t('rdNoPackaging')}</p>}
    {onDownloadWorkingReport && <WorkingReportPanel locale={locale} ready={ready} canRead={canRead} busy={busy} offered onDownload={(format) => onDownloadWorkingReport(format, {})} testId="working-report-readiness" />}
    <Block t={t} title={t('rdGaps')} help={`${t('rdGapsHelp')} ${t('rdLoadGapsFirst')}`} list={readiness.gaps} testId="readiness-gaps">
      <caption className="visually-hidden">{fill(t('rdGaps'), { count: readiness.gaps.count })}</caption>
      <thead><tr><th scope="col">{t('rdColGap')}</th><th scope="col">{t('rdColPackaging')}</th><th scope="col">{t('rdColRule')}</th><th scope="col">{t('rdColStatus')}</th><th scope="col">{t('rdColJump')}</th></tr></thead>
      <tbody>{readiness.gaps.items.map((item) => <tr key={item.id}>
        <td><code>{item.id}</code></td><td><code>{item.packagingId}</code></td><td><code>{item.ruleId}</code> <small>{item.ruleVersion}</small></td><td>{item.status}</td>
        <td>{link(t('rdGoGap'), JUMPS.gap, [gapAnchor(item.id), JUMPS.gap])}</td>
      </tr>)}</tbody>
    </Block>
    <Block t={t} title={t('rdMissing')} help={t('rdMissingHelp')} list={readiness.missing} testId="readiness-missing">
      <caption className="visually-hidden">{fill(t('rdMissing'), { count: readiness.missing.count })}</caption>
      <thead><tr><th scope="col">{t('rdColPackaging')}</th><th scope="col">{t('rdColRule')}</th><th scope="col">{t('rdColVersion')}</th><th scope="col">{t('rdColJump')}</th></tr></thead>
      <tbody>{readiness.missing.items.map((item) => <tr key={`${item.packagingId}-${item.ruleId}-${item.ruleVersion}`}>
        <td><code>{item.packagingId}</code></td><td><code>{item.ruleId}</code></td><td>{item.ruleVersion}</td><td>{link(t('rdGoAssessment'), JUMPS.missing)}</td>
      </tr>)}</tbody>
    </Block>
    <Block t={t} title={t('rdStale')} help={t('rdStaleHelp')} list={readiness.stale} testId="readiness-stale">
      <caption className="visually-hidden">{fill(t('rdStale'), { count: readiness.stale.count })}</caption>
      <thead><tr><th scope="col">{t('rdColPackaging')}</th><th scope="col">{t('rdColJump')}</th></tr></thead>
      <tbody>{readiness.stale.items.map((item) => <tr key={String(item)}>
        <td><code>{String(item?.packagingId ?? item)}</code></td><td>{link(t('rdGoRunAssessment'), JUMPS.missing)}</td>
      </tr>)}</tbody>
    </Block>
    <Block t={t} title={t('rdBlocking')} help={t('rdBlockingHelp')} list={readiness.blocking} testId="readiness-blocking">
      <caption className="visually-hidden">{fill(t('rdBlocking'), { count: readiness.blocking.count })}</caption>
      <thead><tr><th scope="col">{t('rdColPackaging')}</th><th scope="col">{t('rdColRule')}</th><th scope="col">{t('rdColVersion')}</th><th scope="col">{t('rdColOutcome')}</th><th scope="col">{t('rdColJump')}</th></tr></thead>
      <tbody>{readiness.blocking.items.map((item) => <tr key={`${item.packagingId}-${item.ruleId}-${item.ruleVersion}`}>
        <td><code>{item.packagingId}</code></td><td><code>{item.ruleId}</code></td><td>{item.ruleVersion}</td><td><span className="badge">{item.outcome}</span></td><td>{link(t('rdGoResults'), JUMPS.blocking, [JUMPS.blocking, JUMPS.missing])}</td>
      </tr>)}</tbody>
    </Block>
  </div>;
}
