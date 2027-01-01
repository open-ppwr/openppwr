// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { loadTracker, readConsent, writeConsent } from './analytics-logic.js';
import { RUNTIME } from './runtime.js';

const copy = {
  en: { label: 'Visit counting', question: 'May we count your visit? We use Umami on our own server, without cookies. Nothing is measured unless you agree.', yes: 'I agree', no: 'No, thank you', more: 'Details', on: 'Visit counting is on in this browser.', off: 'Visit counting is off in this browser.' },
  pl: { label: 'Liczenie odwiedzin', question: 'Czy możemy policzyć Twoje odwiedziny? Używamy Umami na naszym serwerze, bez ciasteczek. Bez Twojej zgody nic nie mierzymy.', yes: 'Zgadzam się', no: 'Nie, dziękuję', more: 'Szczegóły', on: 'Liczenie odwiedzin jest w tej przeglądarce włączone.', off: 'Liczenie odwiedzin jest w tej przeglądarce wyłączone.' },
  de: { label: 'Besuchszählung', question: 'Dürfen wir Ihren Besuch zählen? Wir nutzen Umami auf unserem eigenen Server, ohne Cookies. Ohne Ihre Zustimmung wird nichts gemessen.', yes: 'Ich stimme zu', no: 'Nein, danke', more: 'Einzelheiten', on: 'Die Besuchszählung ist in diesem Browser eingeschaltet.', off: 'Die Besuchszählung ist in diesem Browser ausgeschaltet.' },
};

const storage = () => (typeof window === 'undefined' ? undefined : window.localStorage);

// The question on every public page until it is answered; on the cookie page also the current answer and the way to change it.
export function AnalyticsConsent({ locale, route }) {
  const text = copy[locale] || copy.en;
  const [consent, setConsent] = useState(() => { try { return readConsent(storage()); } catch { return null; } });
  useEffect(() => { if (RUNTIME.analytics && consent === 'yes') loadTracker(document, RUNTIME.analytics); }, [consent]);
  if (!RUNTIME.analytics) return null;
  const settings = route === 'cookies';
  if (consent && !settings) return null;
  const answer = (value) => {
    writeConsent(storage(), value);
    // A tracker already running stops only with the page, so a withdrawal reloads it.
    if (value === 'no' && consent === 'yes') { window.location.reload(); return; }
    setConsent(value);
  };
  return <aside className="consent-bar" aria-label={text.label} data-testid="analytics-consent">
    <p>{consent ? (consent === 'yes' ? text.on : text.off) : text.question}{!settings && <> <a href={`/${locale}/cookies`}>{text.more}</a></>}</p>
    <div><button type="button" data-testid="analytics-yes" aria-pressed={consent === 'yes'} onClick={() => answer('yes')}>{text.yes}</button><button type="button" data-testid="analytics-no" aria-pressed={consent === 'no'} onClick={() => answer('no')}>{text.no}</button></div>
  </aside>;
}
