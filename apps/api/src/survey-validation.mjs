// SPDX-License-Identifier: Apache-2.0
//
// Supplier surveys: the rules that need no database. Pure functions; `survey-service.mjs` calls them and the database holds
// the same limits again (migrations 101 to 103), so a request that bypasses this file still meets them.
//
// What is fixed here, in one place:
//   * the kinds of question and, for each, the form of an answer and the constraints that may be set. There is no language of
//     expressions: no question depends on another, and no rule is stored as data;
//   * the state matrix of a request (`TRANSITIONS`);
//   * the canonical form of the answers of a round and its SHA-256, the value that travels in the audit event of a
//     submission and in the export, so that anyone holding an export can recompute it;
//   * the CSV export, which goes through the writer that neutralises spreadsheet formulas (`toCsv`): an answer is text a
//     supplier typed, that is, external content.
//
// A survey answer is a supplier's statement. Nothing in this file, and no rule of the product, reads it as an input of an
// assessment.

import { createHash } from 'node:crypto';
import { toCsv } from '../../../packages/packaging-master/src/epr.mjs';

export const SURVEY_LIMITS = Object.freeze({
  questionsPerTemplate: 100,
  optionsPerQuestion: 50,
  labelChars: 500,
  helpChars: 2000,
  titleChars: 200,
  introChars: 2000,
  optionLabelChars: 200,
  templateBodyBytes: 256 * 1024,
  subjectsPerRequest: 500,
  cellsPerRequest: 5000,
  suppliersPerCreate: 200,
  openRequestsPerSupplier: 100,
  answerTextChars: 2000,
  answersBodyBytes: 512 * 1024,
  noteChars: 1000,
  reasonChars: 1000,
});

export const SURVEY_KINDS = Object.freeze(['text', 'number', 'yes_no_unknown', 'single_choice', 'multi_choice', 'date', 'evidence']);
export const SURVEY_SCOPES = Object.freeze(['supplier', 'packaging', 'component']);
export const SURVEY_LANGUAGES = Object.freeze(['en', 'pl', 'de']);
export const TEMPLATE_STATUSES = Object.freeze(['draft', 'published', 'retired']);
export const REQUEST_STATUSES = Object.freeze(['draft', 'sent', 'in_progress', 'submitted', 'accepted', 'returned', 'cancelled']);
// Open for the limit of requests per supplier: the ones that still wait for somebody.
export const OPEN_REQUEST_STATUSES = Object.freeze(['draft', 'sent', 'in_progress', 'submitted']);
// The transitions of the transition function of migration 103: [from, to]. `returned` is a decision; the request it leaves
// is in_progress, in the next round. The pairs are the whole matrix: 7 states by 7 targets, 9 of 49 allowed.
export const TRANSITIONS = Object.freeze([
  ['draft', 'sent'], ['sent', 'in_progress'], ['sent', 'submitted'], ['in_progress', 'submitted'],
  ['submitted', 'accepted'], ['submitted', 'returned'],
  ['draft', 'cancelled'], ['sent', 'cancelled'], ['in_progress', 'cancelled'],
]);
export const isTransitionAllowed = (from, to) => TRANSITIONS.some(([a, b]) => a === from && b === to);

export function surveyError(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

const CODE_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/u;
const QUESTION_CODE_PATTERN = /^[a-z][a-z0-9_]{0,62}$/u;
const OPTION_CODE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const EVIDENCE_TYPE_PATTERN = /^[A-Za-z0-9_.-]{1,80}$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;
// Control characters (tab and line feed are allowed in an answer, in no label) and the bidirectional overrides that make a
// text display as something it is not.
const CONTROL_ANYWHERE = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
const CONTROL_EXCEPT_LINES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => Object.hasOwn(object, key);

function unknownFields(object, allowed, where) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) throw surveyError('SURVEY_FIELD_UNKNOWN', `Field "${where}${key}" is not accepted by this endpoint.`);
  }
}

export function calendarDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return value >= '2000-01-01' && value <= '2100-12-31' ? value : null;
}

// {en, pl, de}: every present value is a string of 1..max characters after trimming, no control characters; with `required`
// at least one language.
export function parseTranslated(value, field, max, { required }) {
  if (value === undefined || value === null) {
    if (required) throw surveyError('SURVEY_FIELD_REQUIRED', `Field "${field}" is missing.`);
    return {};
  }
  if (!isObject(value)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}" is not an object with the keys en, pl and de.`);
  const result = {};
  for (const [language, text] of Object.entries(value)) {
    if (!SURVEY_LANGUAGES.includes(language)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}" has a key that is not en, pl or de.`);
    if (typeof text !== 'string' || CONTROL_ANYWHERE.test(text) || text.trim().length < 1 || text.trim().length > max) {
      throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}.${language}" is not a text of 1 to ${max} characters without control characters.`);
    }
    result[language] = text.trim();
  }
  if (required && Object.keys(result).length === 0) throw surveyError('SURVEY_FIELD_REQUIRED', `Field "${field}" needs a text in at least one language.`);
  return result;
}

function parseWholeNumber(value, field, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}" is not a whole number from ${min} to ${max}.`);
  }
  return value;
}

function parseConstraints(kind, value, field) {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}" is not an object.`);
  unknownFields(value, ['min', 'max', 'maxLength', 'unitLabel'], `${field}.`);
  const result = {};
  for (const key of ['min', 'max']) {
    if (!own(value, key)) continue;
    if (kind !== 'number' && kind !== 'multi_choice') throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}.${key}" does not apply to the kind "${kind}".`);
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || Math.abs(value[key]) > 1e15) throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}.${key}" is not a number.`);
    if (kind === 'multi_choice') parseWholeNumber(value[key], `${field}.${key}`, key === 'min' ? 0 : 1, 50);
    result[key] = value[key];
  }
  if (own(result, 'min') && own(result, 'max') && result.min > result.max) throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}.min" is larger than "${field}.max".`);
  if (own(value, 'maxLength')) {
    if (kind !== 'text') throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}.maxLength" applies to the kind "text" only.`);
    result.maxLength = parseWholeNumber(value.maxLength, `${field}.maxLength`, 1, SURVEY_LIMITS.answerTextChars);
  }
  if (own(value, 'unitLabel')) {
    if (kind !== 'number') throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}.unitLabel" applies to the kind "number" only.`);
    if (typeof value.unitLabel !== 'string' || CONTROL_ANYWHERE.test(value.unitLabel) || value.unitLabel.trim().length < 1 || value.unitLabel.trim().length > 30) {
      throw surveyError('SURVEY_FIELD_INVALID', `Field "${field}.unitLabel" is not a text of 1 to 30 characters.`);
    }
    result.unitLabel = value.unitLabel.trim();
  }
  return result;
}

function parseQuestion(raw, index) {
  const at = `questions[${index}]`;
  if (!isObject(raw)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}" is not an object.`);
  unknownFields(raw, ['code', 'kind', 'required', 'label', 'help', 'options', 'constraints', 'evidenceType'], `${at}.`);
  if (typeof raw.code !== 'string' || !QUESTION_CODE_PATTERN.test(raw.code)) {
    throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.code" is not a code of lower-case letters, digits and underscores that starts with a letter (at most 63 characters).`);
  }
  if (!SURVEY_KINDS.includes(raw.kind)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.kind" is not one of ${SURVEY_KINDS.join(', ')}.`);
  if (raw.required !== undefined && typeof raw.required !== 'boolean') throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.required" is not true or false.`);
  const label = parseTranslated(raw.label, `${at}.label`, SURVEY_LIMITS.labelChars, { required: true });
  const help = parseTranslated(raw.help, `${at}.help`, SURVEY_LIMITS.helpChars, { required: false });

  let options = [];
  const choice = raw.kind === 'single_choice' || raw.kind === 'multi_choice';
  if (raw.options !== undefined && raw.options !== null) {
    if (!Array.isArray(raw.options)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.options" is not a list.`);
    if (!choice && raw.options.length > 0) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.options" applies to the kinds single_choice and multi_choice only.`);
    if (raw.options.length > SURVEY_LIMITS.optionsPerQuestion) throw surveyError('SURVEY_LIMIT_EXCEEDED', `Field "${at}.options" has more than ${SURVEY_LIMITS.optionsPerQuestion} options.`);
    const seen = new Set();
    options = raw.options.map((option, position) => {
      const where = `${at}.options[${position}]`;
      if (!isObject(option)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${where}" is not an object.`);
      unknownFields(option, ['code', 'label'], `${where}.`);
      if (typeof option.code !== 'string' || !OPTION_CODE_PATTERN.test(option.code) || seen.has(option.code)) {
        throw surveyError('SURVEY_FIELD_INVALID', `Field "${where}.code" is not a code of lower-case letters, digits, hyphens and underscores, or it repeats another option.`);
      }
      seen.add(option.code);
      return { code: option.code, label: parseTranslated(option.label, `${where}.label`, SURVEY_LIMITS.optionLabelChars, { required: true }) };
    });
  }
  if (choice && options.length < 2) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.options" needs at least two options for the kind "${raw.kind}".`);

  let evidenceType = null;
  if (raw.evidenceType !== undefined && raw.evidenceType !== null) {
    if (raw.kind !== 'evidence') throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.evidenceType" applies to the kind "evidence" only.`);
    if (typeof raw.evidenceType !== 'string' || !EVIDENCE_TYPE_PATTERN.test(raw.evidenceType)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}.evidenceType" is not a type name (letters, digits, underscore, dot, hyphen; at most 80 characters).`);
    evidenceType = raw.evidenceType;
  }
  if (raw.kind === 'evidence' && evidenceType === null) throw surveyError('SURVEY_FIELD_REQUIRED', `Field "${at}.evidenceType" is missing: a question of the kind "evidence" names the evidence type it expects.`);

  return {
    code: raw.code, position: index + 1, kind: raw.kind, required: raw.required === true, label, help, options,
    constraints: parseConstraints(raw.kind, raw.constraints, `${at}.constraints`), evidenceType,
  };
}

// The body of a template (create, replace a draft). `withCode` is true for a new template.
export function parseTemplateBody(body, { withCode }) {
  if (!isObject(body)) throw surveyError('REQUEST_BODY_INVALID', 'The request body is not a JSON object.', 400);
  unknownFields(body, withCode ? ['code', 'title', 'intro', 'questions'] : ['title', 'intro', 'questions'], '');
  let code = null;
  if (withCode) {
    if (typeof body.code !== 'string' || !CODE_PATTERN.test(body.code)) throw surveyError('SURVEY_FIELD_INVALID', 'Field "code" is not a code of lower-case letters, digits and hyphens (2 to 63 characters, starting with a letter or digit).');
    code = body.code;
  }
  const title = parseTranslated(body.title, 'title', SURVEY_LIMITS.titleChars, { required: true });
  const intro = parseTranslated(body.intro, 'intro', SURVEY_LIMITS.introChars, { required: false });
  const rawQuestions = body.questions ?? [];
  if (!Array.isArray(rawQuestions)) throw surveyError('SURVEY_FIELD_INVALID', 'Field "questions" is not a list.');
  if (rawQuestions.length > SURVEY_LIMITS.questionsPerTemplate) throw surveyError('SURVEY_LIMIT_EXCEEDED', `Field "questions" has more than ${SURVEY_LIMITS.questionsPerTemplate} questions.`);
  const questions = rawQuestions.map(parseQuestion);
  const codes = new Set();
  for (const question of questions) {
    if (codes.has(question.code)) throw surveyError('SURVEY_FIELD_INVALID', `Field "questions" names the question code "${question.code}" twice.`);
    codes.add(question.code);
  }
  return { code, title, intro, questions };
}

// ---------------------------------------------------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------------------------------------------------

// Reads one answer against its question. Returns `{ value, evidenceId }`: `value` is what is stored (a JSON value, never
// null); `evidenceId` is set for the kind "evidence". The refusal names the field as the caller gives it.
export function parseAnswerValue(question, value, field) {
  const bad = (reason) => surveyError('SURVEY_ANSWER_INVALID', `Field "${field}" ${reason}`);
  switch (question.kind) {
    case 'text': {
      const max = Math.min(SURVEY_LIMITS.answerTextChars, question.constraints?.maxLength ?? SURVEY_LIMITS.answerTextChars);
      if (typeof value !== 'string' || CONTROL_EXCEPT_LINES.test(value) || value.trim().length < 1) throw bad('is not a text without control characters.');
      if (value.length > max) throw bad(`is longer than ${max} characters.`);
      return { value, evidenceId: null };
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e15) throw bad('is not a number.');
      const { min, max } = question.constraints ?? {};
      if (min !== undefined && value < min) throw bad(`is below the minimum ${min}.`);
      if (max !== undefined && value > max) throw bad(`is above the maximum ${max}.`);
      return { value, evidenceId: null };
    }
    case 'yes_no_unknown':
      if (value !== 'yes' && value !== 'no' && value !== 'unknown') throw bad('is not one of yes, no, unknown.');
      return { value, evidenceId: null };
    case 'single_choice':
      if (typeof value !== 'string' || !question.options.some((option) => option.code === value)) throw bad('is not one of the options of the question.');
      return { value, evidenceId: null };
    case 'multi_choice': {
      if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string') || new Set(value).size !== value.length) throw bad('is not a non-empty list of different option codes.');
      if (value.some((item) => !question.options.some((option) => option.code === item))) throw bad('names an option the question does not have.');
      const { min = 1, max = question.options.length } = question.constraints ?? {};
      if (value.length < min || value.length > max) throw bad(`selects ${value.length} options; the question accepts ${min} to ${max}.`);
      return { value: [...value].sort(), evidenceId: null };
    }
    case 'date': {
      const date = calendarDate(value);
      if (date === null) throw bad('is not a calendar date written YYYY-MM-DD between 2000-01-01 and 2100-12-31.');
      return { value: date, evidenceId: null };
    }
    case 'evidence': {
      if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw bad('is not the identifier of a stored file.');
      const id = value.toLowerCase();
      return { value: id, evidenceId: id };
    }
    default:
      throw bad('belongs to a question of an unknown kind.');
  }
}

// The cells a request asks for: every question of the template for every subject ('' for the scope "supplier").
export function requestCells(questions, scopeKind, subjectIds) {
  const subjects = scopeKind === 'supplier' ? [''] : subjectIds;
  return questions.flatMap((question) => subjects.map((subjectId) => ({ question, subjectId })));
}

// The required cells with no answer: `[{ questionCode, subjectId }]` in the order of the template, then of the subjects.
export function missingRequiredAnswers(questions, scopeKind, subjectIds, answers) {
  const answered = new Set(answers.map((answer) => `${answer.questionCode}\u0000${answer.subjectId ?? ''}`));
  return requestCells(questions.filter((question) => question.required), scopeKind, subjectIds)
    .filter(({ question, subjectId }) => !answered.has(`${question.code}\u0000${subjectId}`))
    .map(({ question, subjectId }) => ({ questionCode: question.code, subjectId }));
}

// The body of `PUT /v2/my/survey-requests/:id/answers`: `{ answers: [{ questionCode, subjectId?, value }] }`.
export function parseAnswersBody(body, { scopeKind, questions, subjectIds }) {
  if (!isObject(body)) throw surveyError('REQUEST_BODY_INVALID', 'The request body is not a JSON object.', 400);
  unknownFields(body, ['answers'], '');
  if (!Array.isArray(body.answers) || body.answers.length === 0) throw surveyError('SURVEY_FIELD_REQUIRED', 'Field "answers" is missing or empty: it is a list of answers.');
  if (body.answers.length > SURVEY_LIMITS.cellsPerRequest) throw surveyError('SURVEY_LIMIT_EXCEEDED', `Field "answers" has more than ${SURVEY_LIMITS.cellsPerRequest} answers.`);
  const byCode = new Map(questions.map((question) => [question.code, question]));
  const subjects = new Set(subjectIds);
  const seen = new Set();
  return body.answers.map((raw, index) => {
    const at = `answers[${index}]`;
    if (!isObject(raw)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}" is not an object.`);
    unknownFields(raw, ['questionCode', 'subjectId', 'value'], `${at}.`);
    const question = typeof raw.questionCode === 'string' ? byCode.get(raw.questionCode) : undefined;
    if (!question) throw surveyError('SURVEY_QUESTION_UNKNOWN', `Field "${at}.questionCode" is not a question of this survey.`);
    let subjectId = '';
    if (scopeKind === 'supplier') {
      if (raw.subjectId !== undefined && raw.subjectId !== null && raw.subjectId !== '') throw surveyError('SURVEY_SUBJECT_UNKNOWN', `Field "${at}.subjectId" is not accepted: this survey is about the supplier, not about packaging or components.`);
    } else {
      if (typeof raw.subjectId !== 'string' || !subjects.has(raw.subjectId)) throw surveyError('SURVEY_SUBJECT_UNKNOWN', `Field "${at}.subjectId" is not a subject of this survey.`);
      subjectId = raw.subjectId;
    }
    const key = `${question.code}\u0000${subjectId}`;
    if (seen.has(key)) throw surveyError('SURVEY_FIELD_INVALID', `Field "${at}" repeats an answer in the same request.`);
    seen.add(key);
    if (!own(raw, 'value')) throw surveyError('SURVEY_FIELD_REQUIRED', `Field "${at}.value" is missing.`);
    const parsed = parseAnswerValue(question, raw.value, `${at}.value`);
    return { index, questionCode: question.code, subjectId, value: parsed.value, evidenceId: parsed.evidenceId, kind: question.kind };
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// The canonical form of the answers of a round, and its hash
// ---------------------------------------------------------------------------------------------------------------------

// JSON with the keys of every object in code-point order and no white space. The same value always gives the same bytes.
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// `answers`: `[{ questionCode, subjectId, value, evidenceId }]` (other members are ignored). The canonical form is the list
// sorted by question code then subject, each entry reduced to those four members.
export function canonicalAnswers(answers) {
  return answers
    .map((answer) => ({ questionCode: answer.questionCode, subjectId: answer.subjectId ?? '', value: answer.value, evidenceId: answer.evidenceId ?? null }))
    .sort((a, b) => byCodePoint(a.questionCode, b.questionCode) || byCodePoint(a.subjectId, b.subjectId));
}

export const answersSha256 = (answers) => createHash('sha256').update(canonicalJson(canonicalAnswers(answers)), 'utf8').digest('hex');

// ---------------------------------------------------------------------------------------------------------------------
// Presentation
// ---------------------------------------------------------------------------------------------------------------------

// The text in the language asked for, then the first available in the order en, pl, de.
export function pickText(translated, language) {
  if (!isObject(translated)) return '';
  for (const key of [language, 'en', 'pl', 'de']) if (typeof translated[key] === 'string' && translated[key] !== '') return translated[key];
  return '';
}

export function requestLanguage(header) {
  const first = String(header ?? '').toLowerCase().split(',')[0].trim().split(/[-;]/u)[0];
  return SURVEY_LANGUAGES.includes(first) ? first : 'en';
}

// "After the due date" is a property computed when the request is read, never stored: no scheduler, no reminder.
export function isOverdue({ status, dueOn }, today = new Date()) {
  if (!dueOn || !['sent', 'in_progress'].includes(status)) return false;
  return dueOn < today.toISOString().slice(0, 10);
}

function answerText(answer) {
  if (Array.isArray(answer.value)) return answer.value.join(';');
  return typeof answer.value === 'string' ? answer.value : String(answer.value);
}

// The CSV of an export: one line per answer, the text neutralised for spreadsheets by `toCsv` (a cell that starts with
// =, +, - or @ gets a leading apostrophe). The question label is in the language of the export.
export function exportCsv(exported, language = 'en') {
  const questions = new Map(exported.template.questions.map((question) => [question.code, question]));
  const rows = exported.rounds.flatMap((round) => round.answers.map((answer) => ({
    round: round.round,
    roundState: round.submittedAt === null ? 'open' : round.decision ?? 'submitted',
    subjectId: answer.subjectId,
    questionCode: answer.questionCode,
    question: pickText(questions.get(answer.questionCode)?.labelByLanguage, language),
    kind: questions.get(answer.questionCode)?.kind ?? '',
    answer: answerText(answer),
    evidenceId: answer.evidenceId ?? '',
    answeredAt: answer.answeredAt,
    answersSha256: round.answersSha256 ?? '',
  })));
  return toCsv([
    { key: 'round', header: 'round', numeric: true }, { key: 'roundState', header: 'round_state' }, { key: 'subjectId', header: 'subject_id' },
    { key: 'questionCode', header: 'question_code' }, { key: 'question', header: 'question' }, { key: 'kind', header: 'kind' },
    { key: 'answer', header: 'answer' }, { key: 'evidenceId', header: 'evidence_id' }, { key: 'answeredAt', header: 'answered_at' },
    { key: 'answersSha256', header: 'answers_sha256' },
  ], rows);
}

// Recomputes the hash of every submitted round of an export and says which ones differ from what the export states.
export function exportHashProblems(exported) {
  return exported.rounds
    .filter((round) => round.answersSha256 !== null && answersSha256(round.answers) !== round.answersSha256)
    .map((round) => round.round);
}
