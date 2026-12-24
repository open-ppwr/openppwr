// SPDX-License-Identifier: Apache-2.0
//
// The logic of the survey screens, kept out of the components: request paths, the body of every request, the draft of the
// answers a supplier is filling in, and the key of the sentence that explains a refusal. The API decides; nothing here does.

export const SURVEY_MANAGE_PERMISSION = 'survey:manage';
export const SURVEY_REVIEW_PERMISSION = 'survey:review';
export const SURVEY_ANSWER_PERMISSION = 'survey:answer';
export const STAFF_ROLES_MANAGING = Object.freeze(['tenant_admin', 'compliance_manager']);
export const STAFF_ROLES_REVIEWING = Object.freeze(['tenant_admin', 'compliance_manager', 'evidence_reviewer']);

export const canManageSurveys = (identity) => Boolean(identity) && STAFF_ROLES_MANAGING.includes(identity.role);
export const canReviewSurveys = (identity) => Boolean(identity) && STAFF_ROLES_REVIEWING.includes(identity.role);
export const isSupplierAccount = (identity) => Boolean(identity) && identity.role === 'supplier_user';
export const canReadSurveys = (identity) => Boolean(identity) && !isSupplierAccount(identity);

const query = (parts) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(parts)) if (value !== null && value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

export const requestsPath = ({ status = '', cursor = null, own = false } = {}) => `/v2/${own ? 'my/' : ''}survey-requests${query({ status, cursor, limit: 50 })}`;
export const requestPath = (id, { own = false } = {}) => `/v2/${own ? 'my/' : ''}survey-requests/${encodeURIComponent(id)}`;
export const requestActionPath = (id, action) => `/v2/survey-requests/${encodeURIComponent(id)}/${action}`;
export const templatesPath = (cursor = null) => `/v2/survey-templates${query({ cursor, limit: 50 })}`;
export const templateActionPath = (id, action) => `/v2/survey-templates/${encodeURIComponent(id)}/${action}`;
export const answersPath = (id) => `/v2/my/survey-requests/${encodeURIComponent(id)}/answers`;
export const submitPath = (id) => `/v2/my/survey-requests/${encodeURIComponent(id)}/submit`;
export const exportPath = (id, format) => `/v2/survey-requests/${encodeURIComponent(id)}/export${format === 'csv' ? '.csv' : ''}`;

export const appendPage = (held, items) => {
  const seen = new Set(held.map((item) => item.id));
  return [...held, ...items.filter((item) => !seen.has(item.id))];
};

// What a staff person may do with a request in its present state; the server repeats every rule.
export function requestActions(request, identity) {
  const manage = canManageSurveys(identity);
  const review = canReviewSurveys(identity);
  return {
    send: manage && request.status === 'draft',
    cancel: manage && ['draft', 'sent', 'in_progress'].includes(request.status),
    accept: review && request.status === 'submitted',
    return: review && request.status === 'submitted',
  };
}

export const isOpenForAnswers = (request) => ['sent', 'in_progress'].includes(request.status);

// The sentence for a refusal: by the API's stable code, never by its text.
const FAILURE_KEYS = {
  SURVEY_TRANSITION_NOT_ALLOWED: 'svNotAllowed', SURVEY_NOT_OPEN: 'svNotAllowed', SURVEY_STATE_CONFLICT: 'svNotAllowed',
  SURVEY_ANSWERS_INCOMPLETE: 'svIncomplete', SURVEY_EVIDENCE_NOT_USABLE: 'svEvidenceNotUsable', SURVEY_LIMIT_EXCEEDED: 'svLimit',
  SURVEY_TEMPLATE_CODE_EXISTS: 'svDuplicateCode', SURVEY_TEMPLATE_DRAFT_EXISTS: 'svNotAllowed', SURVEY_RETURN_REASON_REQUIRED: 'svReturnReasonMissing',
};
export function surveyFailureKey(error) {
  const code = error?.code ?? error?.body?.code ?? '';
  if (FAILURE_KEYS[code]) return FAILURE_KEYS[code];
  if (/^SURVEY_(FIELD|ANSWER|QUESTION|SUBJECT|DUE)/u.test(code) || code === 'REQUEST_BODY_INVALID') return 'svInvalidInput';
  return 'svFailed';
}

export function parseTemplateJson(text) {
  try {
    const value = JSON.parse(String(text));
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? { body: value } : { problem: 'svJsonInvalid' };
  } catch {
    return { problem: 'svJsonInvalid' };
  }
}

export function createRequestBody({ templateId, scopeKind, supplierIds, dueOn, note }) {
  const ids = [...new Set(String(supplierIds ?? '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean))];
  const body = { templateId, scopeKind, items: ids.map((supplierId) => ({ supplierId })) };
  if (String(dueOn ?? '').trim()) body.dueOn = String(dueOn).trim();
  if (String(note ?? '').trim()) body.noteToSupplier = String(note).trim();
  return body;
}

export const returnRequestBody = (reason) => ({ reason: String(reason ?? '').trim() });

// ---------------------------------------------------------------------------------------------------------------------
// The draft of the answers
// ---------------------------------------------------------------------------------------------------------------------

export const cellKey = (questionCode, subjectId = '') => `${questionCode}\u0000${subjectId}`;

// The answers of the open round as text the inputs can hold: a list becomes a set of option codes, a number its text.
export function draftFromDetail(detail) {
  const round = detail.rounds.find((item) => item.round === detail.round);
  const draft = {};
  for (const answer of round?.answers ?? []) {
    draft[cellKey(answer.questionCode, answer.subjectId)] = Array.isArray(answer.value) ? [...answer.value] : String(answer.value);
  }
  return draft;
}

// One cell of the draft into the value the API takes for the kind of the question; `undefined` means nothing to send.
export function valueFromInput(question, raw) {
  if (raw === undefined || raw === null) return undefined;
  if (question.kind === 'multi_choice') return Array.isArray(raw) && raw.length > 0 ? raw : undefined;
  const text = String(raw);
  if (text.trim() === '') return undefined;
  if (question.kind === 'number') {
    const number = Number(text.replace(',', '.'));
    return Number.isFinite(number) ? number : text;
  }
  return question.kind === 'evidence' ? text.trim() : text;
}

// The body of `PUT /v2/my/survey-requests/:id/answers`: every filled cell of the draft.
export function answersBody(detail, draft) {
  const subjects = detail.scopeKind === 'supplier' ? [''] : detail.subjects.map((subject) => subject.id);
  const answers = [];
  for (const question of detail.questions) {
    for (const subjectId of subjects) {
      const value = valueFromInput(question, draft[cellKey(question.code, subjectId)]);
      if (value === undefined) continue;
      const entry = { questionCode: question.code, value };
      if (detail.scopeKind !== 'supplier') entry.subjectId = subjectId;
      answers.push(entry);
    }
  }
  return { answers };
}

export const requiredMissing = (detail, draft) => {
  const subjects = detail.scopeKind === 'supplier' ? [''] : detail.subjects.map((subject) => subject.id);
  let count = 0;
  for (const question of detail.questions) if (question.required) for (const subjectId of subjects) if (valueFromInput(question, draft[cellKey(question.code, subjectId)]) === undefined) count += 1;
  return count;
};

// A stored answer for display: the label of the chosen option, or the value as text.
export function displayAnswer(question, value, t) {
  if (value === undefined || value === null) return '';
  const optionLabel = (code) => question.options.find((option) => option.code === code)?.label ?? code;
  if (question.kind === 'yes_no_unknown') return t(value === 'yes' ? 'svYes' : value === 'no' ? 'svNo' : 'svUnknown');
  if (question.kind === 'single_choice') return optionLabel(value);
  if (question.kind === 'multi_choice') return value.map(optionLabel).join(', ');
  return String(value);
}
