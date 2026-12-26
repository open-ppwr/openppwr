// SPDX-License-Identifier: Apache-2.0
//
// Where a person finds a register: by the role they act in, and by the provision of Regulation (EU) 2025/40 they
// are looking for. The registers are grouped by subject, which is how the data model is built; a person arrives
// with a duty ("I am an importer") or an article number, and the two views below answer those questions without a
// second list to keep in step - the role and the provisions of each register are stated once, here, and the
// register list is narrowed from them.
//
// What this file does not do: it does not say which duties a role has. A register appears under a role when the
// Regulation addresses that role in the register's subject; whether an obligation applies to an operator is decided
// by the rules from the facts recorded, never by this index.

import { EPR_REGISTRATION_INDEX } from './registers-spec-epr-registration.js';
import { PREPARED_ACTS_INDEX } from './registers-spec-prepared-acts.js';
import { DECLARED_INDEX } from './registers-spec-declared-records.js';
import { AWAITING_ACT_INDEX } from './registers-spec-awaiting-acts.js';
import { ACT_INDEPENDENT_INDEX } from './registers-spec-act-independent.js';

export const ROLE_FILTERS = Object.freeze(['all', 'producer', 'importer', 'distributor', 'premises']);

const ALL = ['producer', 'importer', 'distributor', 'premises'];
const MAKERS = ['producer', 'importer', 'distributor'];

// id -> { roles, provisions }. `provisions` are article or annex references written the way a person types them.
export const REGISTER_INDEX = Object.freeze({
  ...EPR_REGISTRATION_INDEX,
  ...PREPARED_ACTS_INDEX,
  ...DECLARED_INDEX,
  ...AWAITING_ACT_INDEX,
  ...ACT_INDEPENDENT_INDEX,
  'epr-registration-inputs': { roles: ['producer'], provisions: ['Art. 44(2)', 'Art. 44(4)', 'Art. 44(5)', 'Art. 44(7)', 'Art. 44(12)'] },
  'component-facts': { roles: ['producer'], provisions: ['Art. 6(9)', 'Art. 7(3)'] },
  'operators': { roles: ALL, provisions: ['Art. 15', 'Art. 17', 'Art. 18', 'Art. 19', 'Art. 20'] },
  'operator-roles': { roles: ALL, provisions: ['Art. 15', 'Art. 17', 'Art. 18', 'Art. 19', 'Art. 20'] },
  'operator-mandates': { roles: ['producer'], provisions: ['Art. 17'] },
  'contact-point': { roles: ['producer', 'importer'], provisions: ['Art. 15(6)'] },
  'packaging-operators': { roles: ALL, provisions: ['Art. 15', 'Art. 18', 'Art. 19'] },
  'chain-of-custody': { roles: ALL, provisions: ['Art. 22'] },
  'markets': { roles: ALL, provisions: ['Art. 44(2)', 'Art. 25'] },
  'identification': { roles: ['producer', 'importer'], provisions: ['Art. 15(5)'] },
  'substance-facts': { roles: ['producer'], provisions: ['Art. 5'] },
  'heavy-metals': { roles: ['producer'], provisions: ['Art. 5'] },
  'heavy-metal-derogation-facts': { roles: ['producer'], provisions: ['Art. 5(4)'] },
  'exemption-facts': { roles: ALL, provisions: ['Art. 6(11)', 'Art. 7(4)', 'Art. 7(5)', 'Art. 12(11)', 'Art. 15(9)', 'Art. 29(4)'] },
  'statements': { roles: ALL, provisions: ['Art. 4(4)', 'Art. 5(6)', 'Art. 7(6)', 'Art. 12(8)', 'Art. 15(7)', 'Art. 16(2)', 'Art. 18(4)', 'Art. 19(3)', 'Art. 24(4)', 'Art. 35', 'Art. 39(2)'] },
  'annex-vii-exclusions': { roles: ['producer'], provisions: ['Art. 15', 'Annex VII'] },
  'innovative-notification': { roles: ['producer'], provisions: ['Art. 6(10)'] },
  'directive-2019-904': { roles: ['producer', 'importer'], provisions: ['Art. 25', 'Annex V'] },
  'pfas': { roles: ['producer'], provisions: ['Art. 5'] },
  'claims': { roles: ['producer'], provisions: [] },
  'claims-reviews': { roles: ['producer'], provisions: [] },
  'technical-documentation': { roles: ['producer'], provisions: ['Art. 15', 'Annex VII'] },
  'declaration': { roles: ['producer'], provisions: ['Art. 15', 'Annex VII'] },
  'declaration-signatures': { roles: ['producer'], provisions: ['Art. 15'] },
  'corrective-measures': { roles: MAKERS, provisions: ['Art. 15(8)', 'Art. 18(6)', 'Art. 19(5)'] },
  'measure-notifications': { roles: MAKERS, provisions: ['Art. 15(8)', 'Art. 18(6)', 'Art. 19(5)'] },
  'authority-requests': { roles: MAKERS, provisions: ['Art. 15(10)'] },
  'authority-responses': { roles: MAKERS, provisions: ['Art. 15(10)'] },
  'operator-verifications': { roles: ['importer', 'distributor'], provisions: ['Art. 18(2)', 'Art. 19(2)'] },
  'change-log': { roles: ['producer'], provisions: ['Art. 15(4)'] },
  'deemed-manufacturer-facts': { roles: ['importer', 'distributor'], provisions: ['Art. 21'] },
  'micro-enterprise-statements': { roles: ALL, provisions: ['Art. 21', 'Art. 25(4)'] },
  'epr-references': { roles: ['producer'], provisions: ['Art. 12(9)', 'Art. 44(2)'] },
  'beverage-bottle-fact': { roles: ['producer'], provisions: ['Art. 7(1)'] },
  'substances-assessments': { roles: ['producer'], provisions: ['Art. 5(1)'] },
  'substance-entries': { roles: ['producer'], provisions: ['Art. 5(1)'] },
  'reuse-systems': { roles: ['producer'], provisions: ['Art. 11', 'Annex VI'] },
  'reuse-declarations': { roles: ['producer'], provisions: ['Art. 11(1)', 'Annex VI'] },
  'reuse-conditions': { roles: ['producer'], provisions: ['Art. 11(1)'] },
  'format-classifications': { roles: ['producer', 'importer'], provisions: ['Art. 25', 'Annex V'] },
  'format-derogations': { roles: ['producer', 'importer'], provisions: ['Art. 25(2)', 'Art. 25(4)', 'Annex V'] },
  'epr-categories': { roles: ['producer'], provisions: ['Art. 44', 'Art. 45', 'Annex II'] },
  'market-quantities': { roles: ['producer'], provisions: ['Art. 44', 'Art. 45', 'Annex II'] },
  'epr-status': { roles: ['producer'], provisions: ['Art. 44', 'Art. 3(1)(15)'] },
  'epr-change-notifications': { roles: ['producer'], provisions: ['Art. 44(12)'] },
  'epr-mandates': { roles: ['producer'], provisions: ['Art. 17', 'Art. 44'] },
  'own-name-arrangements': { roles: ['producer', 'importer', 'distributor'], provisions: ['Art. 15(12)'] },
  'importer-retention-records': { roles: ['importer'], provisions: ['Art. 18(7)'] },
  'recipient-completeness-statements': { roles: ['producer', 'importer', 'distributor'], provisions: ['Art. 22(1)'] },
  'epr-authorisations': { roles: ['producer'], provisions: ['Art. 47(1)'] },
  'epr-authorisation-changes': { roles: ['producer'], provisions: ['Art. 47(4)'] },
  'epr-data-transfers': { roles: ['producer'], provisions: ['Art. 20', 'Art. 44'] },
  'epr-end-user-information': { roles: ['producer'], provisions: ['Art. 55'] },
  'epr-annual-statement': { roles: ['producer'], provisions: ['Art. 44', 'Art. 45', 'Annex II', 'Annex IX'] },
  'epr-rule-inputs': { roles: ['producer'], provisions: ['Art. 44', 'Art. 45'] },
  'reuse-system-facts': { roles: ['producer'], provisions: ['Art. 26', 'Art. 27', 'Annex VI'] },
  'reuse-system-markets': { roles: ['producer'], provisions: ['Art. 26', 'Art. 27'] },
  'reuse-system-requirements': { roles: ['producer'], provisions: ['Art. 26', 'Annex VI'] },
  'reuse-system-confirmations': { roles: ['producer'], provisions: ['Art. 26', 'Annex VI'] },
  'reuse-system-obligations': { roles: ['producer'], provisions: ['Art. 26', 'Art. 27'] },
  'annex-vi-points': { roles: ['producer'], provisions: ['Art. 26', 'Annex VI'] },
  'transport-classifications': { roles: ['producer', 'importer', 'distributor'], provisions: ['Art. 29', 'Art. 30'] },
  'reuse-targets': { roles: ['producer', 'importer', 'distributor'], provisions: ['Art. 29'] },
  'minimisation-assessments': { roles: ['producer'], provisions: ['Art. 10', 'Annex IV'] },
  'minimisation-criteria': { roles: ['producer'], provisions: ['Art. 10', 'Annex IV'] },
  'minimisation-result': { roles: ['producer'], provisions: ['Art. 10', 'Annex IV'] },
  'distribution-sites': { roles: ['premises'], provisions: ['Art. 28', 'Art. 32', 'Art. 33'] },
  'site-duty-statements': { roles: ['premises'], provisions: ['Art. 28', 'Art. 32', 'Art. 33'] },
  'site-duty-results': { roles: ['premises'], provisions: ['Art. 28', 'Art. 32', 'Art. 33'] },
});

const fold = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}/gu, '').replace(/ł/gu, 'l').toLowerCase().replace(/\s+/gu, ' ').trim();

// "28", "art. 28", "Article 28(2)", "Art 28 Abs. 2" and "annex vi" all find what mentions that provision.
const provisionKey = (text) => fold(text).replace(/\b(?:article|artikel|artykul|art|annex|anhang|zalacznik|zal)\b\.?/gu, (word) => (/^(?:annex|anhang|zalacznik|zal)/u.test(word) ? 'annex' : 'art')).replace(/[.\s]+/gu, ' ').trim();

export function provisionsOf(id) { return REGISTER_INDEX[id]?.provisions || []; }

// The registers a role looks at and a query matches. `text` is the register's name and help text in the screen
// language; a query matches when every word of it is found in the name, the help or one of the provisions.
export function filterRegisters(registers, { role = 'all', query = '', textOf = () => '' } = {}) {
  const words = fold(query).split(' ').filter(Boolean);
  const provisionWords = words.map((word) => provisionKey(word));
  return registers.filter((register) => {
    const entry = REGISTER_INDEX[register.id];
    if (role !== 'all' && !entry?.roles.includes(role)) return false;
    if (words.length === 0) return true;
    const haystack = fold(`${textOf(register)} ${(entry?.provisions || []).join(' ')} ${(entry?.provisions || []).map(provisionKey).join(' ')}`);
    return words.every((word, index) => haystack.includes(word) || haystack.includes(provisionWords[index]));
  });
}

// A packaging, operator or system chooser narrowed by what a person typed. The currently chosen entry stays in the
// list even when it no longer matches, so typing never silently clears a selection.
export function narrowChoices(items, query, textOf, keepId = '') {
  const words = fold(query).split(' ').filter(Boolean);
  if (words.length === 0) return items;
  return items.filter((item) => item.id === keepId || words.every((word) => fold(textOf(item)).includes(word)));
}

const PROVISION_WORDS = { en: { art: 'Art.', annex: 'Annex' }, pl: { art: 'art.', annex: 'załącznik' }, de: { art: 'Art.', annex: 'Anhang' } };
// "Art. 28(2)" and "Annex VI" in the language of the screen: "art. 28(2)", "załącznik VI", "Anhang VI".
export function localizeProvision(locale, text) {
  const words = PROVISION_WORDS[locale] || PROVISION_WORDS.en;
  return String(text).replace(/^Art\./u, words.art).replace(/^Annex/u, words.annex);
}

// Which register is on screen after the role or the search changed: the current one while it still matches, else the
// first that does, else none (the screen then says that nothing matches and shows no register).
export function registerToShow(matching, currentId) {
  if (matching.some((item) => item.id === currentId)) return currentId;
  return matching[0]?.id ?? null;
}
