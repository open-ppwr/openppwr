// SPDX-License-Identifier: Apache-2.0
//
// The filter by subject, shared by the results table and the gaps table. Controlled: the screen owns the draft. Every input has a
// visible label (a name for a screen reader); the kind select says in its own text what each kind means.

import { translate } from './i18n.js';
import { SUBJECT_KINDS } from './subject-logic.js';
import { fill } from './v2-copy.js';

export function SubjectFilters({ locale, value, onChange, idPrefix, testPrefix }) {
  const t = (key) => translate(locale, key);
  const set = (name) => (event) => onChange({ ...value, [name]: event.target.value });
  return <fieldset className="subject-filters" data-testid={`${testPrefix}-subject`}>
    <legend>{t('subjectFilterTitle')}</legend>
    <label htmlFor={`${idPrefix}-kind`}>{t('subjectFilterKind')}
      <select id={`${idPrefix}-kind`} data-testid={`${testPrefix}-kind`} value={value.subjectKind} onChange={set('subjectKind')}>
        <option value="">{t('subjectFilterAnyKind')}</option>
        {SUBJECT_KINDS.map((kind) => <option key={kind} value={kind}>{t(`subjectKind_${kind}`)}</option>)}
      </select>
    </label>
    <label htmlFor={`${idPrefix}-packaging`}>{t('subjectFilterPackaging')}<input id={`${idPrefix}-packaging`} data-testid={`${testPrefix}-packaging`} value={value.packagingId} onChange={set('packagingId')} autoComplete="off" /></label>
    <label htmlFor={`${idPrefix}-operator`}>{t('subjectFilterOperator')}<input id={`${idPrefix}-operator`} data-testid={`${testPrefix}-operator`} value={value.operatorId} onChange={set('operatorId')} autoComplete="off" /></label>
    <label htmlFor={`${idPrefix}-country`}>{t('subjectFilterCountry')}<input id={`${idPrefix}-country`} data-testid={`${testPrefix}-country`} value={value.country} onChange={set('country')} maxLength={2} autoComplete="off" /></label>
    <label htmlFor={`${idPrefix}-year`}>{t('subjectFilterYear')}<input id={`${idPrefix}-year`} data-testid={`${testPrefix}-year`} value={value.year} onChange={set('year')} inputMode="numeric" maxLength={4} autoComplete="off" /></label>
    <label htmlFor={`${idPrefix}-supplier`}>{t('subjectFilterSupplier')}<input id={`${idPrefix}-supplier`} data-testid={`${testPrefix}-supplier`} value={value.supplierId ?? ''} onChange={set('supplierId')} autoComplete="off" /></label>
    <label htmlFor={`${idPrefix}-q`}>{t('subjectFilterSearch')}<input id={`${idPrefix}-q`} type="search" data-testid={`${testPrefix}-q`} value={value.q ?? ''} onChange={set('q')} autoComplete="off" /></label>
  </fieldset>;
}

// What a person is told when an entry was left out of the query because it is not valid.
export function IgnoredNote({ locale, ignored, testId }) {
  if (!ignored || ignored.length === 0) return null;
  const names = ignored.map((key) => translate(locale, { subjectKind: 'subjectFilterKind', country: 'subjectFilterCountry', year: 'subjectFilterYear' }[key] || key)).join('; ');
  return <p className="table-empty" role="status" data-testid={testId}>{fill(translate(locale, 'subjectFilterIgnored'), { fields: names })}</p>;
}
