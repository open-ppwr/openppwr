// SPDX-License-Identifier: Apache-2.0
//
// The words of the supplier surveys on the API side: the text of the stable error codes in English, Polish and German, and
// the request text an operator copies to a supplier. The codes themselves are never translated. `{field}` is filled from the
// English message the service raised (`Field "answers[2].value" ...`); the name is an API identifier.
//
// The product sends nothing to a supplier. The request text is written for the operator to paste into a message of their own.
//
// Wiring: `error-messages.mjs` merges `SURVEY_MESSAGES` into its table, as it does for the other message files; until then the
// error responder answers with the English message the service raised.

export const SURVEY_MESSAGES = Object.freeze({
  en: Object.freeze({
    SURVEY_FIELD_REQUIRED: 'Field "{field}" is missing.',
    SURVEY_FIELD_INVALID: 'Field "{field}" has a value that is not accepted.',
    SURVEY_FIELD_UNKNOWN: 'Field "{field}" is not accepted by this endpoint.',
    SURVEY_LIMIT_EXCEEDED: 'Field "{field}" is over a limit of the survey: 100 questions, 50 options, 200 suppliers, 500 subjects and 5 000 answers in one request.',
    SURVEY_ANSWER_INVALID: 'Field "{field}" is not an answer the question accepts.',
    SURVEY_QUESTION_UNKNOWN: 'Field "{field}" is not a question of this survey.',
    SURVEY_SUBJECT_UNKNOWN: 'Field "{field}" is not a subject of this survey.',
    SURVEY_ANSWERS_INCOMPLETE: 'Required answers are missing: {field}. The survey cannot be submitted until they are given.',
    SURVEY_TEMPLATE_CODE_EXISTS: 'A survey template with this code exists. Add a new version of it instead.',
    SURVEY_TEMPLATE_NOT_DRAFT: 'Only a draft template can be changed. A published template is corrected by a new version.',
    SURVEY_TEMPLATE_NOT_PUBLISHED: 'The template is not published. A request names a published template.',
    SURVEY_TEMPLATE_EMPTY: 'A template with no question cannot be published.',
    SURVEY_TEMPLATE_DRAFT_EXISTS: 'This template code already has a draft. Finish or publish it before starting another version.',
    SURVEY_SUPPLIER_NOT_FOUND: 'Field "{field}" names a supplier that does not exist.',
    SURVEY_SUBJECT_NOT_OF_SUPPLIER: 'Field "{field}" names packaging or a component that does not belong to the supplier of the request. Nothing was created.',
    SURVEY_NO_SUBJECTS: 'Field "{field}" leaves the request without packaging or components to ask about.',
    SURVEY_TOO_MANY_OPEN_REQUESTS: 'The supplier already has 100 open survey requests.',
    SURVEY_TRANSITION_NOT_ALLOWED: 'The survey request is not in a state from which this step can be made.',
    SURVEY_NOT_OPEN: 'The survey is not open for answers: it is not sent yet, or it is submitted, closed or cancelled.',
    SURVEY_EVIDENCE_NOT_USABLE: 'Field "{field}" names a file that cannot be used: it does not exist, belongs to another supplier, has another evidence type than the question expects, or failed the scan.',
    SURVEY_RETURN_REASON_REQUIRED: 'A return needs a reason of 1 to 1000 characters for the supplier.',
    SURVEY_DUE_DATE_PAST: 'Field "{field}" is a date before today.',
    SURVEY_STATE_CONFLICT: 'The data changed while the request was being made. Read the survey again and repeat the step.',
  }),
  pl: Object.freeze({
    SURVEY_FIELD_REQUIRED: 'Brakuje pola „{field}”.',
    SURVEY_FIELD_INVALID: 'Pole „{field}” ma wartość, która nie jest przyjmowana.',
    SURVEY_FIELD_UNKNOWN: 'Pole „{field}” nie jest przyjmowane przez ten punkt końcowy.',
    SURVEY_LIMIT_EXCEEDED: 'Pole „{field}” przekracza limit ankiety: 100 pytań, 50 opcji, 200 dostawców, 500 przedmiotów i 5 000 odpowiedzi w jednym żądaniu.',
    SURVEY_ANSWER_INVALID: 'Pole „{field}” nie jest odpowiedzią, którą pytanie przyjmuje.',
    SURVEY_QUESTION_UNKNOWN: 'Pole „{field}” nie jest pytaniem tej ankiety.',
    SURVEY_SUBJECT_UNKNOWN: 'Pole „{field}” nie jest przedmiotem tej ankiety.',
    SURVEY_ANSWERS_INCOMPLETE: 'Brakuje wymaganych odpowiedzi: {field}. Ankiety nie można złożyć, dopóki ich nie ma.',
    SURVEY_TEMPLATE_CODE_EXISTS: 'Szablon ankiety o tym kodzie już istnieje. Dodaj jego nową wersję.',
    SURVEY_TEMPLATE_NOT_DRAFT: 'Zmienić można tylko szablon roboczy. Opublikowany szablon poprawia się nową wersją.',
    SURVEY_TEMPLATE_NOT_PUBLISHED: 'Szablon nie jest opublikowany. Żądanie wskazuje szablon opublikowany.',
    SURVEY_TEMPLATE_EMPTY: 'Szablonu bez pytań nie można opublikować.',
    SURVEY_TEMPLATE_DRAFT_EXISTS: 'Ten kod szablonu ma już wersję roboczą. Dokończ ją albo opublikuj, zanim zaczniesz kolejną wersję.',
    SURVEY_SUPPLIER_NOT_FOUND: 'Pole „{field}” wskazuje dostawcę, który nie istnieje.',
    SURVEY_SUBJECT_NOT_OF_SUPPLIER: 'Pole „{field}” wskazuje opakowanie lub komponent, który nie należy do dostawcy z żądania. Nic nie utworzono.',
    SURVEY_NO_SUBJECTS: 'Pole „{field}” zostawia żądanie bez opakowań lub komponentów, o które można pytać.',
    SURVEY_TOO_MANY_OPEN_REQUESTS: 'Dostawca ma już 100 otwartych żądań ankiet.',
    SURVEY_TRANSITION_NOT_ALLOWED: 'Żądanie ankiety nie jest w stanie, z którego można wykonać ten krok.',
    SURVEY_NOT_OPEN: 'Ankieta nie jest otwarta na odpowiedzi: nie została jeszcze wysłana albo jest złożona, zamknięta lub anulowana.',
    SURVEY_EVIDENCE_NOT_USABLE: 'Pole „{field}” wskazuje plik, którego nie można użyć: nie istnieje, należy do innego dostawcy, ma inny typ dowodu niż oczekuje pytanie albo nie przeszedł skanowania.',
    SURVEY_RETURN_REASON_REQUIRED: 'Zwrot wymaga powodu dla dostawcy, od 1 do 1000 znaków.',
    SURVEY_DUE_DATE_PAST: 'Pole „{field}” jest datą wcześniejszą niż dziś.',
    SURVEY_STATE_CONFLICT: 'Dane zmieniły się w trakcie żądania. Odczytaj ankietę ponownie i powtórz krok.',
  }),
  de: Object.freeze({
    SURVEY_FIELD_REQUIRED: 'Das Feld „{field}” fehlt.',
    SURVEY_FIELD_INVALID: 'Das Feld „{field}” hat einen Wert, der nicht angenommen wird.',
    SURVEY_FIELD_UNKNOWN: 'Das Feld „{field}” wird von diesem Endpunkt nicht angenommen.',
    SURVEY_LIMIT_EXCEEDED: 'Das Feld „{field}” überschreitet eine Grenze der Umfrage: 100 Fragen, 50 Optionen, 200 Lieferanten, 500 Gegenstände und 5 000 Antworten pro Anfrage.',
    SURVEY_ANSWER_INVALID: 'Das Feld „{field}” ist keine Antwort, die die Frage annimmt.',
    SURVEY_QUESTION_UNKNOWN: 'Das Feld „{field}” ist keine Frage dieser Umfrage.',
    SURVEY_SUBJECT_UNKNOWN: 'Das Feld „{field}” ist kein Gegenstand dieser Umfrage.',
    SURVEY_ANSWERS_INCOMPLETE: 'Pflichtantworten fehlen: {field}. Die Umfrage kann erst eingereicht werden, wenn sie gegeben sind.',
    SURVEY_TEMPLATE_CODE_EXISTS: 'Eine Umfragevorlage mit diesem Code besteht. Fügen Sie stattdessen eine neue Version hinzu.',
    SURVEY_TEMPLATE_NOT_DRAFT: 'Nur eine Vorlage im Entwurf kann geändert werden. Eine veröffentlichte Vorlage wird durch eine neue Version korrigiert.',
    SURVEY_TEMPLATE_NOT_PUBLISHED: 'Die Vorlage ist nicht veröffentlicht. Eine Anfrage nennt eine veröffentlichte Vorlage.',
    SURVEY_TEMPLATE_EMPTY: 'Eine Vorlage ohne Frage kann nicht veröffentlicht werden.',
    SURVEY_TEMPLATE_DRAFT_EXISTS: 'Dieser Vorlagencode hat bereits einen Entwurf. Beenden oder veröffentlichen Sie ihn, bevor Sie eine weitere Version beginnen.',
    SURVEY_SUPPLIER_NOT_FOUND: 'Das Feld „{field}” nennt einen Lieferanten, der nicht existiert.',
    SURVEY_SUBJECT_NOT_OF_SUPPLIER: 'Das Feld „{field}” nennt eine Verpackung oder Komponente, die nicht zum Lieferanten der Anfrage gehört. Es wurde nichts angelegt.',
    SURVEY_NO_SUBJECTS: 'Das Feld „{field}” lässt die Anfrage ohne Verpackungen oder Komponenten, nach denen gefragt werden kann.',
    SURVEY_TOO_MANY_OPEN_REQUESTS: 'Der Lieferant hat bereits 100 offene Umfrageanfragen.',
    SURVEY_TRANSITION_NOT_ALLOWED: 'Die Umfrageanfrage befindet sich nicht in einem Zustand, aus dem dieser Schritt möglich ist.',
    SURVEY_NOT_OPEN: 'Die Umfrage ist für Antworten nicht offen: Sie ist noch nicht gesendet oder bereits eingereicht, abgeschlossen oder storniert.',
    SURVEY_EVIDENCE_NOT_USABLE: 'Das Feld „{field}” nennt eine Datei, die nicht verwendet werden kann: Sie existiert nicht, gehört einem anderen Lieferanten, hat einen anderen Nachweistyp als die Frage erwartet oder hat die Prüfung nicht bestanden.',
    SURVEY_RETURN_REASON_REQUIRED: 'Eine Rückgabe braucht eine Begründung für den Lieferanten mit 1 bis 1000 Zeichen.',
    SURVEY_DUE_DATE_PAST: 'Das Feld „{field}” ist ein Datum vor heute.',
    SURVEY_STATE_CONFLICT: 'Die Daten haben sich während der Anfrage geändert. Lesen Sie die Umfrage erneut und wiederholen Sie den Schritt.',
  }),
});

export const SURVEY_MESSAGE_CODES = Object.freeze(Object.keys(SURVEY_MESSAGES.en));

// The text an operator pastes into a message to the supplier. It names the survey, the due date and where to answer; it does
// not state that anything is required by law or that an answer proves anything.
const REQUEST_TEXT = {
  en: {
    greeting: (name) => `Dear ${name},`,
    ask: (title) => `we ask you to answer the survey "${title}" in OpenPPWR.`,
    due: (date) => `Please answer by ${date}.`,
    how: 'Sign in with your supplier account, open "My surveys", fill in the answers (you can save and come back) and submit. After submission we read the answers and either accept them or return them to you with a reason.',
    attach: 'Where a question asks for a file, upload it first as evidence, then name it in the answer.',
    close: 'Thank you.',
  },
  pl: {
    greeting: (name) => `Dzień dobry, ${name},`,
    ask: (title) => `prosimy o odpowiedzi w ankiecie „${title}” w OpenPPWR.`,
    due: (date) => `Prosimy o odpowiedź do ${date}.`,
    how: 'Zaloguj się kontem dostawcy, otwórz „Moje ankiety”, uzupełnij odpowiedzi (można zapisać i wrócić) i złóż ankietę. Po złożeniu przeczytamy odpowiedzi i zaakceptujemy je albo zwrócimy z powodem.',
    attach: 'Jeśli pytanie wymaga pliku, najpierw prześlij go jako dowód, potem wskaż go w odpowiedzi.',
    close: 'Dziękujemy.',
  },
  de: {
    greeting: (name) => `Guten Tag, ${name},`,
    ask: (title) => `wir bitten Sie, die Umfrage „${title}” in OpenPPWR zu beantworten.`,
    due: (date) => `Bitte antworten Sie bis ${date}.`,
    how: 'Melden Sie sich mit Ihrem Lieferantenkonto an, öffnen Sie „Meine Umfragen”, füllen Sie die Antworten aus (Sie können speichern und später fortfahren) und reichen Sie die Umfrage ein. Nach dem Einreichen lesen wir die Antworten und nehmen sie an oder geben sie mit einer Begründung zurück.',
    attach: 'Verlangt eine Frage eine Datei, laden Sie sie zuerst als Nachweis hoch und nennen Sie sie dann in der Antwort.',
    close: 'Vielen Dank.',
  },
};

export function surveyRequestText(language, { supplierName, templateTitle, dueOn = null, note = '' }) {
  const words = REQUEST_TEXT[language] ?? REQUEST_TEXT.en;
  const lines = [words.greeting(supplierName), '', words.ask(templateTitle)];
  if (dueOn) lines.push(words.due(dueOn));
  if (note) lines.push('', note);
  lines.push('', words.how, words.attach, '', words.close);
  return lines.join('\n');
}
