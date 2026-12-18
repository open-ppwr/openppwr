// SPDX-License-Identifier: Apache-2.0
//
// The notice shown on the assessment and dossier screens, always, and not dismissible (1.1.1).
//
// Results compare recorded data with the rules a deployment loaded. They are not a legal assessment and not
// a declaration of conformity. The notice also says how many rules are in force and of what status, because
// "no result" and "no rule" look the same on a screen and mean opposite things.

export function ResultsNotice({ t, summary }) {
  let rules;
  if (summary === null || summary === undefined) rules = <span data-testid="rules-notice-unknown">{t('rulesNoticeUnknown')}</span>;
  else if (summary.inForce === 0) rules = <strong data-testid="rules-notice-none">{t('rulesNoticeNone')}</strong>;
  else {
    rules = (
      <span data-testid="rules-notice-counts">
        {t('rulesNoticeInForce')}: <strong>{summary.inForce}</strong>
        {' ('}{summary.demonstration} {t('rulesNoticeDemonstration')}, {summary.authoritative} {t('rulesNoticeAuthoritative')}{')'}
      </span>
    );
  }
  return (
    <aside className="results-notice" data-testid="results-notice" role="note" aria-label={t('resultsNoticeTitle')}>
      <strong>{t('resultsNoticeTitle')}.</strong> {t('resultsNotice')} <span data-testid="results-notice-legal">{t('resultsNoticeLegal')}</span> {rules}
    </aside>
  );
}
