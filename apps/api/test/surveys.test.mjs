// Unit tests of the supplier surveys: validation by kind, the state matrix, the canonical hash, the CSV export, the texts in
// three languages, the route contract and a static read of migrations 101 to 103. No database; the behaviour of the database
// is proved in `surveys.integration.test.mjs` and `surveys-isolation.integration.test.mjs`.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { assertMatchesContract } from '@openppwr/testing/contract';
import { ROUTE_CONTRACT } from '../src/survey-service.mjs';
import { SURVEY_MESSAGES, SURVEY_MESSAGE_CODES, surveyRequestText } from '../src/survey-messages.mjs';
import {
  REQUEST_STATUSES, TRANSITIONS, answersSha256, calendarDate, canonicalAnswers, canonicalJson, exportCsv, exportHashProblems, isOverdue,
  isTransitionAllowed, missingRequiredAnswers, parseAnswerValue, parseAnswersBody, parseTemplateBody, pickText, requestLanguage,
} from '../src/survey-validation.mjs';

const migration = (name) => readFileSync(new URL(`../../../packages/database/migrations/${name}`, import.meta.url), 'utf8');
const codeOf = (fn) => { try { fn(); } catch (error) { return error.code; } return null; };

const label = { en: 'Question' };
const goodTemplate = () => ({
  code: 'site-profile', title: { en: 'Site profile', pl: 'Profil zakładu' }, intro: { en: 'Intro' },
  questions: [
    { code: 'q_text', kind: 'text', required: true, label },
    { code: 'q_num', kind: 'number', label, constraints: { min: 0, max: 100, unitLabel: 'kg' } },
    { code: 'q_yn', kind: 'yes_no_unknown', label },
    { code: 'q_one', kind: 'single_choice', label, options: [{ code: 'a', label }, { code: 'b', label }] },
    { code: 'q_many', kind: 'multi_choice', label, options: [{ code: 'a', label }, { code: 'b', label }, { code: 'c', label }], constraints: { min: 1, max: 2 } },
    { code: 'q_date', kind: 'date', label },
    { code: 'q_file', kind: 'evidence', label, evidenceType: 'declaration' },
  ],
});

test('a well-formed template is accepted and numbered', () => {
  const parsed = parseTemplateBody(goodTemplate(), { withCode: true });
  assert.equal(parsed.questions.length, 7);
  assert.deepEqual(parsed.questions.map((question) => question.position), [1, 2, 3, 4, 5, 6, 7]);
});

test('template validation refuses malformed bodies (negative controls)', () => {
  const mutate = (change) => { const body = goodTemplate(); change(body); return body; };
  const refused = (change, code) => assert.equal(codeOf(() => parseTemplateBody(mutate(change), { withCode: true })), code);
  refused((b) => { b.code = 'Bad Code'; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.title = {}; }, 'SURVEY_FIELD_REQUIRED');
  refused((b) => { b.extra = 1; }, 'SURVEY_FIELD_UNKNOWN');
  refused((b) => { b.questions[0].code = 'Q-1'; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[1].code = b.questions[0].code; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[0].kind = 'formula'; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[3].options = [{ code: 'a', label }]; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[0].options = [{ code: 'a', label }, { code: 'b', label }]; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[6].evidenceType = undefined; }, 'SURVEY_FIELD_REQUIRED');
  refused((b) => { b.questions[0].evidenceType = 'declaration'; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[1].constraints = { min: 5, max: 1 }; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[0].constraints = { min: 1 }; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[0].label = { en: 'bad\u0000text' }; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions[0].label = { fr: 'non' }; }, 'SURVEY_FIELD_INVALID');
  refused((b) => { b.questions = Array.from({ length: 101 }, (_, i) => ({ code: `q${i}`, kind: 'text', label })); }, 'SURVEY_LIMIT_EXCEEDED');
});

test('answers are checked by kind', () => {
  const questions = new Map(parseTemplateBody(goodTemplate(), { withCode: true }).questions.map((question) => [question.code, question]));
  const ok = (code, value) => parseAnswerValue(questions.get(code), value, 'v');
  const bad = (code, value) => assert.equal(codeOf(() => ok(code, value)), 'SURVEY_ANSWER_INVALID', `${code} ${JSON.stringify(value)}`);
  assert.equal(ok('q_text', 'free text\nline').value, 'free text\nline');
  bad('q_text', ''); bad('q_text', 5); bad('q_text', 'x\u0007'); bad('q_text', 'x\u202eevil');
  assert.equal(ok('q_num', 12.5).value, 12.5);
  bad('q_num', '12'); bad('q_num', Number.NaN); bad('q_num', -1); bad('q_num', 101); bad('q_num', Infinity);
  assert.equal(ok('q_yn', 'unknown').value, 'unknown');
  bad('q_yn', true); bad('q_yn', 'maybe');
  assert.equal(ok('q_one', 'b').value, 'b');
  bad('q_one', 'z'); bad('q_one', ['a']);
  assert.deepEqual(ok('q_many', ['b', 'a']).value, ['a', 'b']);
  bad('q_many', []); bad('q_many', ['a', 'a']); bad('q_many', ['a', 'b', 'c']); bad('q_many', ['z']); bad('q_many', 'a');
  assert.equal(ok('q_date', '2026-02-28').value, '2026-02-28');
  bad('q_date', '2026-02-30'); bad('q_date', '28.02.2026'); bad('q_date', '1999-12-31');
  const id = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
  assert.equal(ok('q_file', id).evidenceId, id.toLowerCase());
  bad('q_file', 'not-an-id'); bad('q_file', 7);
});

test('answers body: unknown question or subject, duplicates and the supplier scope are refused', () => {
  const questions = parseTemplateBody(goodTemplate(), { withCode: true }).questions;
  const supplierScope = { scopeKind: 'supplier', questions, subjectIds: [] };
  const packagingScope = { scopeKind: 'packaging', questions, subjectIds: ['pk-1', 'pk-2'] };
  assert.equal(parseAnswersBody({ answers: [{ questionCode: 'q_text', value: 'x' }] }, supplierScope)[0].subjectId, '');
  assert.equal(parseAnswersBody({ answers: [{ questionCode: 'q_text', subjectId: 'pk-1', value: 'x' }] }, packagingScope)[0].subjectId, 'pk-1');
  const refused = (body, scope, code) => assert.equal(codeOf(() => parseAnswersBody(body, scope)), code);
  refused({ answers: [{ questionCode: 'nope', value: 'x' }] }, supplierScope, 'SURVEY_QUESTION_UNKNOWN');
  refused({ answers: [{ questionCode: 'q_text', subjectId: 'pk-1', value: 'x' }] }, supplierScope, 'SURVEY_SUBJECT_UNKNOWN');
  refused({ answers: [{ questionCode: 'q_text', value: 'x' }] }, packagingScope, 'SURVEY_SUBJECT_UNKNOWN');
  refused({ answers: [{ questionCode: 'q_text', subjectId: 'pk-9', value: 'x' }] }, packagingScope, 'SURVEY_SUBJECT_UNKNOWN');
  refused({ answers: [{ questionCode: 'q_text', value: 'x' }, { questionCode: 'q_text', value: 'y' }] }, supplierScope, 'SURVEY_FIELD_INVALID');
  refused({ answers: [{ questionCode: 'q_text' }] }, supplierScope, 'SURVEY_FIELD_REQUIRED');
  refused({ answers: [] }, supplierScope, 'SURVEY_FIELD_REQUIRED');
  refused({ answers: [{ questionCode: 'q_text', value: 'x', extra: 1 }] }, supplierScope, 'SURVEY_FIELD_UNKNOWN');
});

test('required answers are counted per question and subject', () => {
  const questions = parseTemplateBody(goodTemplate(), { withCode: true }).questions;
  assert.equal(missingRequiredAnswers(questions, 'supplier', [], []).length, 1);
  assert.equal(missingRequiredAnswers(questions, 'supplier', [], [{ questionCode: 'q_text', subjectId: '' }]).length, 0);
  assert.equal(missingRequiredAnswers(questions, 'packaging', ['a', 'b'], [{ questionCode: 'q_text', subjectId: 'a' }]).length, 1);
  assert.equal(missingRequiredAnswers(questions, 'packaging', ['a', 'b'], [{ questionCode: 'q_text', subjectId: 'a' }])[0].subjectId, 'b');
});

test('state matrix: exactly nine transitions, nothing else', () => {
  assert.equal(TRANSITIONS.length, 9);
  let allowed = 0;
  for (const from of REQUEST_STATUSES) for (const to of REQUEST_STATUSES) if (isTransitionAllowed(from, to)) allowed += 1;
  assert.equal(allowed, 9);
  assert.ok(isTransitionAllowed('submitted', 'accepted'));
  for (const final of ['accepted', 'cancelled', 'returned']) for (const to of REQUEST_STATUSES) assert.equal(isTransitionAllowed(final, to), false, `${final} -> ${to}`);
  assert.equal(isTransitionAllowed('draft', 'submitted'), false);
  assert.equal(isTransitionAllowed('submitted', 'cancelled'), false);
});

test('canonical form and hash: stable under order, sensitive to every member', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] }), '{"a":[2,{"c":2,"d":1}],"b":1}');
  const a = [{ questionCode: 'q2', subjectId: '', value: 'x', evidenceId: null }, { questionCode: 'q1', subjectId: '', value: 5, evidenceId: null }];
  const reversed = [...a].reverse();
  assert.equal(answersSha256(a), answersSha256(reversed));
  assert.match(answersSha256(a), /^[0-9a-f]{64}$/u);
  assert.deepEqual(canonicalAnswers(a).map((x) => x.questionCode), ['q1', 'q2']);
  const changedValue = a.map((x) => (x.questionCode === 'q1' ? { ...x, value: 6 } : x));
  const changedSubject = a.map((x) => (x.questionCode === 'q1' ? { ...x, subjectId: 's' } : x));
  const dropped = a.slice(1);
  assert.notEqual(answersSha256(a), answersSha256(changedValue));
  assert.notEqual(answersSha256(a), answersSha256(changedSubject));
  assert.notEqual(answersSha256(a), answersSha256(dropped));
  assert.equal(answersSha256([{ questionCode: 'q', value: 1 }]), answersSha256([{ questionCode: 'q', subjectId: '', value: 1, evidenceId: null, answeredAt: 'x' }]));
});

const exported = (answerValue) => {
  const answers = [{ questionCode: 'q_text', subjectId: '', value: answerValue, evidenceId: null, answeredAt: '2026-01-01T00:00:00.000Z' }];
  return {
    template: { questions: [{ code: 'q_text', kind: 'text', labelByLanguage: { en: 'Name?', pl: 'Nazwa?' } }] },
    rounds: [{ round: 1, submittedAt: '2026-01-01T00:00:00.000Z', decision: 'accepted', answersSha256: answersSha256(answers), answers }],
  };
};

test('CSV export neutralises spreadsheet formulas in answers (negative control: raw text is not neutralised)', () => {
  for (const hostile of ['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx']) {
    const csv = exportCsv(exported(hostile));
    const dataLine = csv.split('\r\n')[1];
    assert.ok(!dataLine.includes(`,${hostile},`) && !dataLine.includes(`,"${hostile}",`), `unneutralised: ${JSON.stringify(hostile)}`);
    assert.match(dataLine, /'/u);
  }
  assert.match(exportCsv(exported('plain')).split('\r\n')[1], /,plain,/u);
  assert.match(exportCsv(exported('plain'), 'pl'), /Nazwa\?/u);
});

test('export hash check finds a round whose answers were altered', () => {
  const good = exported('x');
  assert.deepEqual(exportHashProblems(good), []);
  good.rounds[0].answers[0].value = 'changed';
  assert.deepEqual(exportHashProblems(good), [1]);
});

test('small helpers', () => {
  assert.equal(calendarDate('2026-02-29'), null);
  assert.equal(calendarDate('2028-02-29'), '2028-02-29');
  assert.equal(pickText({ de: 'd', pl: 'p' }, 'en'), 'p');
  assert.equal(pickText({ en: 'e', pl: 'p' }, 'pl'), 'p');
  assert.equal(requestLanguage('de-DE,de;q=0.9'), 'de');
  assert.equal(requestLanguage('fr'), 'en');
  const now = new Date('2026-06-15T10:00:00Z');
  assert.equal(isOverdue({ status: 'sent', dueOn: '2026-06-14' }, now), true);
  assert.equal(isOverdue({ status: 'sent', dueOn: '2026-06-15' }, now), false);
  assert.equal(isOverdue({ status: 'accepted', dueOn: '2020-01-01' }, now), false);
  assert.equal(isOverdue({ status: 'sent', dueOn: null }, now), false);
});

test('error texts exist in English, Polish and German for every code and keep their placeholder', () => {
  const english = Object.keys(SURVEY_MESSAGES.en);
  assert.ok(english.length >= 20);
  for (const language of ['pl', 'de']) {
    assert.deepEqual(Object.keys(SURVEY_MESSAGES[language]).sort(), [...english].sort());
    for (const code of SURVEY_MESSAGE_CODES) {
      assert.equal(SURVEY_MESSAGES[language][code].includes('{field}'), SURVEY_MESSAGES.en[code].includes('{field}'), `${language} ${code}`);
      assert.notEqual(SURVEY_MESSAGES[language][code], SURVEY_MESSAGES.en[code], `${language} ${code} is not translated`);
    }
  }
  // every code the service can raise has a text
  const source = readFileSync(new URL('../src/survey-service.mjs', import.meta.url), 'utf8') + readFileSync(new URL('../src/survey-validation.mjs', import.meta.url), 'utf8');
  const raised = new Set([...source.matchAll(/surveyError\('(SURVEY_[A-Z_]+)'/gu)].map((match) => match[1]));
  for (const code of raised) assert.ok(SURVEY_MESSAGE_CODES.includes(code), `no text for ${code}`);
});

test('the request text names the survey and the due date in each language and promises nothing legal', () => {
  for (const language of ['en', 'pl', 'de']) {
    const text = surveyRequestText(language, { supplierName: 'Acme', templateTitle: 'Site profile', dueOn: '2026-09-01', note: 'Thank you' });
    assert.match(text, /Acme/u); assert.match(text, /Site profile/u); assert.match(text, /2026-09-01/u);
    assert.doesNotMatch(text, /compliance|zgodno|konform/iu);
  }
  assert.doesNotMatch(surveyRequestText('en', { supplierName: 'A', templateTitle: 'T' }), /Please answer by/u);
});

test('route contract: 20 routes, the right permissions, answers only for the supplier permission', () => {
  assert.equal(ROUTE_CONTRACT.length, 20);
  const find = (method, path) => ROUTE_CONTRACT.find((route) => route.method === method && route.path === path);
  assert.equal(find('put', '/v2/my/survey-requests/:id/answers').permission, 'survey:answer');
  assert.equal(find('post', '/v2/my/survey-requests/:id/submit').permission, 'survey:answer');
  assert.equal(find('post', '/v2/survey-requests/:id/accept').permission, 'survey:review');
  assert.equal(find('post', '/v2/survey-requests').permission, 'survey:manage');
  for (const route of ROUTE_CONTRACT) {
    if (route.path.startsWith('/v2/my/')) assert.ok(['read-own', 'survey:answer'].includes(route.permission), route.path);
    if (route.method !== 'get') assert.ok(route.permission.startsWith('survey:'), `${route.method} ${route.path}`);
  }
});

test('a response with a secret or an unknown member does not match the contract (negative control)', async () => {
  const route = ROUTE_CONTRACT.find((entry) => entry.method === 'post' && entry.path === '/v2/survey-requests/:id/send');
  const id = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
  await assertMatchesContract(route, { status: 200, body: { id, status: 'sent', round: 1 } });
  await assert.rejects(assertMatchesContract(route, { status: 200, body: { id, status: 'sent', round: 1, actorId: 'x' } }), /actorId/u);
  await assert.rejects(assertMatchesContract(route, { status: 200, body: { id, status: 'returned_to_nobody', round: 1 } }));
});

test('migrations 101 to 103: tables carry row-level security, forced, with a tenant policy and the supplier scope', () => {
  const first = migration('101_survey_templates.sql');
  const second = migration('102_survey_requests.sql');
  for (const [sql, tables] of [[first, ['survey_templates', 'survey_questions']], [second, ['survey_requests', 'survey_request_subjects', 'survey_rounds', 'survey_answers']]]) {
    assert.match(sql, /FORCE ROW LEVEL SECURITY/u);
    assert.match(sql, /CREATE POLICY tenant_isolation ON %I USING \(tenant_id = openppwr_current_tenant\(\)\)/u);
    for (const table of tables) assert.ok(sql.includes(`'${table}'`), table);
  }
  assert.ok(second.includes('CREATE POLICY supplier_scope ON survey_requests AS RESTRICTIVE'));
  assert.ok(second.includes('CREATE POLICY supplier_scope ON survey_templates AS RESTRICTIVE'));
  assert.ok(second.includes('CREATE POLICY supplier_scope ON survey_questions AS RESTRICTIVE'));
  assert.match(second, /CREATE POLICY supplier_scope ON %I AS RESTRICTIVE/u);
});

test('migrations 101 to 103: no tracking trigger, no SECURITY DEFINER, no ERP or customer words, no internal references', () => {
  const all = ['101_survey_templates.sql', '102_survey_requests.sql', '103_survey_audit_and_grants.sql'].map(migration).join('\n').split('\n').filter((line) => !/^\s*--/u.test(line) && !/RAISE EXCEPTION/u.test(line)).join('\n');
  assert.doesNotMatch(all, /EXECUTE FUNCTION track_assessment_input_change/u);
  assert.doesNotMatch(all, /SECURITY DEFINER/u);
  assert.doesNotMatch(all, /\b(SAP|ERP|TRACES|Kiel|MATVERIS)\b/u);
  assert.doesNotMatch(all, /\b(W[1-9]|D-AI-\d+|AR-AI-\d+|review round|stream)\b/u);
});

test('migration 103: nine audit actions are registered and every one is used by the service', () => {
  const sql = migration('103_survey_audit_and_grants.sql');
  const service = readFileSync(new URL('../src/survey-service.mjs', import.meta.url), 'utf8');
  const actions = ['survey_template.created', 'survey_template.published', 'survey_template.retired', 'survey_request.created', 'survey_request.sent',
    'survey_request.cancelled', 'survey_request.submitted', 'survey_request.accepted', 'survey_request.returned'];
  for (const action of actions) {
    assert.ok(sql.includes(`'${action}'`), `registry: ${action}`);
    assert.ok(service.includes(`action: '${action}'`), `service: ${action}`);
  }
});

test('audit payloads of the service never carry free text', () => {
  const service = readFileSync(new URL('../src/survey-service.mjs', import.meta.url), 'utf8');
  for (const match of service.matchAll(/payload: \{([^}]*)\}/gu)) {
    assert.doesNotMatch(match[1], /\b(note|reason|value|label|title|text)\b|\banswers:/u, match[1]);
  }
});

test('nothing in the survey code reads assessment tables: an answer cannot change a result', () => {
  const service = readFileSync(new URL('../src/survey-service.mjs', import.meta.url), 'utf8').split('\n').filter((line) => !/^\s*\/\//u.test(line)).join('\n');
  assert.doesNotMatch(service, /\b(assessments?|assessment_results|gaps|dossiers?|rule_packages|evidence_reviews)\b/u);
  assert.doesNotMatch(service, /markAssessmentStale|assessment_input/u);
});

test('the example template parses, covers every kind and names no customer or ERP concept', () => {
  const text = readFileSync(new URL('../../../docs/examples/survey-template-example.json', import.meta.url), 'utf8');
  const parsed = parseTemplateBody(JSON.parse(text), { withCode: true });
  assert.deepEqual([...new Set(parsed.questions.map((question) => question.kind))].sort(), ['date', 'evidence', 'multi_choice', 'number', 'single_choice', 'text', 'yes_no_unknown']);
  assert.doesNotMatch(text, /\b(SAP|ERP|TRACES|Kiel|MATVERIS)\b/u);
  const broken = JSON.parse(text);
  broken.questions[0].kind = 'formula';
  assert.throws(() => parseTemplateBody(broken, { withCode: true }));
});
