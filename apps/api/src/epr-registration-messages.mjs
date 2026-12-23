// User-facing text of the stable error codes of the registers and routes of Article 44 and Annex IX
// (`epr-registration-registers.mjs`, `epr-registration-routes.mjs`). The codes themselves are never translated. The generic suffixes
// reuse the wording of the EPR registers (`epr-messages.mjs`), so that one sentence is not kept twice.
//
// Wiring: `error-messages.mjs` merges `EPR_REGISTRATION_MESSAGES` into its table and appends `EPR_REGISTRATION_REGISTER_PREFIXES`
// to `REGISTER_PREFIXES`; until then the error responder answers with the English message the service raised.
// German regulatory wording is part of the product's pending human review (`REQUIRES HUMAN DE REGULATORY REVIEW`).

import { EPR_MESSAGES } from './epr-messages.mjs';

export const EPR_REGISTRATION_REGISTER_PREFIXES = Object.freeze(['EPR_REGISTER_FACT', 'EPR_THRESHOLD_FACT', 'EPR_REPORT']);

const SPECIFIC = {
  en: {
    EPR_NO_QUANTITIES: 'No quantity of the year is recorded for the request, so the variant of the annual report cannot be determined.',
  },
  pl: {
    EPR_NO_QUANTITIES: 'Dla żądania nie zapisano żadnej ilości z tego roku, więc nie można ustalić wariantu sprawozdania rocznego.',
  },
  de: {
    EPR_NO_QUANTITIES: 'Für die Anfrage ist keine Menge des Jahres erfasst; die Variante der Jahresmeldung kann daher nicht bestimmt werden.',
  },
};

function build() {
  const result = { en: {}, pl: {}, de: {} };
  for (const locale of Object.keys(result)) {
    const generic = Object.entries(EPR_MESSAGES[locale]).filter(([code]) => code.startsWith('EPR_STATUS_'));
    for (const prefix of EPR_REGISTRATION_REGISTER_PREFIXES) {
      for (const [code, text] of generic) result[locale][`${prefix}_${code.slice('EPR_STATUS_'.length)}`] = text;
    }
    Object.assign(result[locale], SPECIFIC[locale]);
  }
  return result;
}

export const EPR_REGISTRATION_MESSAGES = Object.freeze(build());
export const eprRegistrationMessageTemplate = (locale, code) => EPR_REGISTRATION_MESSAGES[locale]?.[code];
