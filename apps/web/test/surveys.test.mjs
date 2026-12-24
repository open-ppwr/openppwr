// The survey screens: three languages, the logic that builds requests and answers, and what each role is shown. No browser, no
// server: the components are rendered once with a stub request function.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { register } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

register('./jsx-loader.mjs', import.meta.url);

const { Surveys } = await import('../src/Surveys.jsx');
const { SupplierSurveys } = await import('../src/SupplierSurveys.jsx');
const logic = await import('../src/surveys-logic.js');
const { surveysCopyKeys, surveysText, fillText } = await import('../src/surveys-copy.js');

const t = (locale) => (key) => surveysText(locale, key);
const api = async () => ({ items: [], nextCursor: null });
const staff = { role: 'compliance_manager' };
const reviewer = { role: 'evidence_reviewer' };
const supplier = { role: 'supplier_user', supplierId: 'S-1' };

test('three languages: every key has a text in each, and the explanation says an answer changes no result', () => {
  for (const key of surveysCopyKeys) {
    const texts = ['en', 'pl', 'de'].map((locale) => surveysText(locale, key));
    assert.ok(texts.every((text) => text && text !== key), key);
    if (key !== 'svLocale' && texts[0].length > 14) assert.equal(new Set(texts).size, 3, key);
  }
  assert.match(surveysText('en', 'svExplain'), /do not change any assessment result/u);
  assert.match(surveysText('pl', 'svExplain'), /Nie zmieniają żadnego wyniku oceny/u);
  assert.match(surveysText('de', 'svExplain'), /ändern kein Bewertungsergebnis/u);
  assert.equal(surveysText('en', 'missingKey'), 'missingKey');
  assert.equal(fillText(surveysText('en', 'svSaved'), { n: 3 }), 'Saved. Required answers still missing: 3.');
});

test('staff screen: shown to staff roles, refused text for a supplier account (negative control)', () => {
  const html = (identity, locale = 'en') => renderToStaticMarkup(createElement(Surveys, { t: t(locale), identity, api }));
  assert.match(html(staff), /data-testid="survey-requests"/u);
  assert.match(html(staff, 'pl'), /Ankiety dla dostawców/u);
  assert.match(html(staff, 'de'), /Lieferantenumfragen/u);
  assert.match(html(supplier), /surveys-no-rights/u);
  assert.doesNotMatch(html(supplier), /survey-requests/u);
  assert.match(html(null), /surveys-no-rights/u);
});

test('staff screen: the creation form is offered to the managing roles only', () => {
  const html = (identity) => renderToStaticMarkup(createElement(Surveys, { t: t('en'), identity, api }));
  assert.match(html(staff), /survey-new-request/u);
  assert.doesNotMatch(html(reviewer), /survey-new-request/u);
});

test('supplier screen: rendered only for a supplier account (negative control), with its own explanation', () => {
  const html = (identity, locale = 'en') => renderToStaticMarkup(createElement(SupplierSurveys, { t: t(locale), identity, api }));
  assert.match(html(supplier), /My surveys/u);
  assert.match(html(supplier, 'de'), /Meine Umfragen/u);
  assert.equal(html(staff), '');
  assert.equal(html(null), '');
});

test('which actions a request offers', () => {
  const request = (status) => ({ status });
  assert.deepEqual(logic.requestActions(request('draft'), staff), { send: true, cancel: true, accept: false, return: false });
  assert.deepEqual(logic.requestActions(request('submitted'), reviewer), { send: false, cancel: false, accept: true, return: true });
  assert.deepEqual(logic.requestActions(request('submitted'), supplier), { send: false, cancel: false, accept: false, return: false });
  assert.equal(logic.requestActions(request('accepted'), staff).cancel, false);
  assert.equal(logic.requestActions(request('in_progress'), reviewer).accept, false);
});

test('request paths and bodies', () => {
  assert.equal(logic.requestsPath({ own: true }), '/v2/my/survey-requests?limit=50');
  assert.equal(logic.requestsPath({ status: 'sent', cursor: 'a b' }), '/v2/survey-requests?status=sent&cursor=a+b&limit=50');
  assert.equal(logic.exportPath('x y', 'csv'), '/v2/survey-requests/x%20y/export.csv');
  assert.deepEqual(logic.createRequestBody({ templateId: 't', scopeKind: 'packaging', supplierIds: ' A \r\nB\nA\n\n', dueOn: '', note: ' hi ' }),
    { templateId: 't', scopeKind: 'packaging', items: [{ supplierId: 'A' }, { supplierId: 'B' }], noteToSupplier: 'hi' });
  assert.deepEqual(logic.returnRequestBody('  no  '), { reason: 'no' });
  assert.equal(logic.parseTemplateJson('{').problem, 'svJsonInvalid');
  assert.equal(logic.parseTemplateJson('[]').problem, 'svJsonInvalid');
  assert.deepEqual(logic.parseTemplateJson('{"a":1}').body, { a: 1 });
});

test('failures are explained by code, not by text', () => {
  assert.equal(logic.surveyFailureKey({ code: 'SURVEY_TRANSITION_NOT_ALLOWED' }), 'svNotAllowed');
  assert.equal(logic.surveyFailureKey({ code: 'SURVEY_EVIDENCE_NOT_USABLE' }), 'svEvidenceNotUsable');
  assert.equal(logic.surveyFailureKey({ code: 'SURVEY_ANSWER_INVALID' }), 'svInvalidInput');
  assert.equal(logic.surveyFailureKey({ message: 'SURVEY_TRANSITION_NOT_ALLOWED' }), 'svFailed');
  assert.equal(logic.surveyFailureKey(null), 'svFailed');
});

const detail = {
  scopeKind: 'packaging', round: 2, subjects: [{ id: 'p1', name: 'P1' }, { id: 'p2', name: 'P2' }],
  questions: [
    { code: 'n', kind: 'number', required: true, options: [] },
    { code: 'm', kind: 'multi_choice', required: false, options: [{ code: 'a', label: 'A' }, { code: 'b', label: 'B' }] },
    { code: 'y', kind: 'yes_no_unknown', required: false, options: [] },
  ],
  rounds: [{ round: 1, answers: [{ questionCode: 'n', subjectId: 'p1', value: 1 }] }, { round: 2, answers: [{ questionCode: 'n', subjectId: 'p1', value: 5 }, { questionCode: 'm', subjectId: 'p1', value: ['a'] }] }],
};

test('the draft takes the answers of the open round only and builds a typed body', () => {
  const draft = logic.draftFromDetail(detail);
  assert.equal(draft[logic.cellKey('n', 'p1')], '5');
  assert.deepEqual(draft[logic.cellKey('m', 'p1')], ['a']);
  draft[logic.cellKey('n', 'p2')] = '2,5';
  draft[logic.cellKey('y', 'p2')] = 'yes';
  draft[logic.cellKey('m', 'p2')] = [];
  const body = logic.answersBody(detail, draft);
  assert.deepEqual(body.answers.map((a) => [a.questionCode, a.subjectId, a.value]), [['n', 'p1', 5], ['n', 'p2', 2.5], ['m', 'p1', ['a']], ['y', 'p2', 'yes']]);
  assert.equal(logic.requiredMissing(detail, draft), 0);
  assert.equal(logic.requiredMissing(detail, {}), 2);
  const supplierScope = { ...detail, scopeKind: 'supplier', subjects: [] };
  assert.deepEqual(logic.answersBody(supplierScope, { [logic.cellKey('n')]: '7' }).answers, [{ questionCode: 'n', value: 7 }]);
});

test('a number that is not a number is sent as text so the server refuses it (the screen does not guess)', () => {
  assert.equal(logic.valueFromInput({ kind: 'number' }, 'abc'), 'abc');
  assert.equal(logic.valueFromInput({ kind: 'text' }, '   '), undefined);
});

test('stored answers are shown by the label of the option', () => {
  const question = detail.questions[1];
  assert.equal(logic.displayAnswer(question, ['a', 'b'], t('en')), 'A, B');
  assert.equal(logic.displayAnswer({ kind: 'yes_no_unknown', options: [] }, 'no', t('pl')), 'Nie');
});
