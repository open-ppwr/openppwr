// User-facing text of the stable error codes of the EPR registers, routes and import (`epr-registers.mjs`,
// `epr-service.mjs`, `epr-routes.mjs`). The codes themselves are never translated. `{field}` is filled from the English
// message the service raised, as in `error-messages.mjs`.
//
// Wiring: `error-messages.mjs` merges `EPR_MESSAGES` into its table and appends `EPR_REGISTER_PREFIXES` to
// `REGISTER_PREFIXES`; until then the error responder answers with the English message the service raised.
// German regulatory wording is part of the product's pending human review (`REQUIRES HUMAN DE REGULATORY REVIEW`).

export const EPR_REGISTER_PREFIXES = Object.freeze(['EPR_CATEGORY', 'EPR_QUANTITY', 'EPR_STATUS', 'EPR_MANDATE', 'EPR_TRANSFER', 'EPR_END_USER_INFO']);

const GENERIC = {
  en: {
    FIELD_REQUIRED: 'Field "{field}" is missing.',
    FIELD_INVALID: 'Field "{field}" has a value that is not accepted.',
    FIELD_UNKNOWN: 'Field "{field}" is not accepted by this endpoint.',
    FIELD_NOT_APPLICABLE: 'Field "{field}" does not apply to the other values of this record; it is recorded only together with the kind it belongs to.',
    DATE_INVALID: 'Field "{field}" is not a calendar date in the form YYYY-MM-DD within the accepted range.',
    DATE_IN_FUTURE: 'Field "{field}" is a date later than today. A record states what has happened, not what is planned.',
    PERIOD_INVALID: 'Field "{field}" is earlier than the start of the period it ends.',
    SUPERSEDES_MISMATCH: 'Field "{field}" names a record that does not exist or that concerns another packaging, operator or subject than this record.',
    ALREADY_SUPERSEDED: 'That record has already been corrected; correct the record that replaced it.',
    ALREADY_RECORDED: 'A record for this subject already exists. Correct it by naming it in "supersedesId" instead of adding a second one.',
    REFERENCE_NOT_FOUND: 'Field "{field}" names a record that does not exist.',
    RECORD_SHAPE_INVALID: 'The values of the request do not form a record this register accepts.',
    RECORD_IMMUTABLE: 'This record cannot be changed or removed. A correction is a new record naming the one it replaces.',
  },
  pl: {
    FIELD_REQUIRED: 'Brakuje pola „{field}”.',
    FIELD_INVALID: 'Pole „{field}” ma wartość, która nie jest przyjmowana.',
    FIELD_UNKNOWN: 'Pole „{field}” nie jest przyjmowane przez ten punkt końcowy.',
    FIELD_NOT_APPLICABLE: 'Pole „{field}” nie dotyczy pozostałych wartości tego zapisu; zapisuje się je tylko razem z rodzajem, do którego należy.',
    DATE_INVALID: 'Pole „{field}” nie jest datą kalendarzową w postaci RRRR-MM-DD z dozwolonego zakresu.',
    DATE_IN_FUTURE: 'Pole „{field}” jest datą późniejszą niż dziś. Zapis mówi o tym, co się wydarzyło, nie o tym, co zaplanowano.',
    PERIOD_INVALID: 'Pole „{field}” jest wcześniejsze niż początek okresu, który kończy.',
    SUPERSEDES_MISMATCH: 'Pole „{field}” wskazuje zapis, który nie istnieje albo dotyczy innego opakowania, podmiotu lub przedmiotu niż ten zapis.',
    ALREADY_SUPERSEDED: 'Ten zapis został już poprawiony; popraw zapis, który go zastąpił.',
    ALREADY_RECORDED: 'Zapis dla tego przedmiotu już istnieje. Popraw go, wskazując w „supersedesId”, zamiast dodawać drugi.',
    REFERENCE_NOT_FOUND: 'Pole „{field}” wskazuje zapis, który nie istnieje.',
    RECORD_SHAPE_INVALID: 'Wartości żądania nie tworzą zapisu, który ten rejestr przyjmuje.',
    RECORD_IMMUTABLE: 'Tego zapisu nie można zmienić ani usunąć. Poprawka jest nowym zapisem wskazującym ten, który zastępuje.',
  },
  de: {
    FIELD_REQUIRED: 'Das Feld „{field}” fehlt.',
    FIELD_INVALID: 'Das Feld „{field}” enthält einen Wert, der nicht angenommen wird.',
    FIELD_UNKNOWN: 'Das Feld „{field}” wird von diesem Endpunkt nicht angenommen.',
    FIELD_NOT_APPLICABLE: 'Das Feld „{field}” passt nicht zu den übrigen Werten dieses Eintrags; es wird nur zusammen mit der Art erfasst, zu der es gehört.',
    DATE_INVALID: 'Das Feld „{field}” ist kein Kalenderdatum in der Form JJJJ-MM-TT im zulässigen Bereich.',
    DATE_IN_FUTURE: 'Das Feld „{field}” enthält ein Datum nach dem heutigen Tag. Ein Eintrag hält fest, was geschehen ist, nicht was geplant ist.',
    PERIOD_INVALID: 'Das Feld „{field}” liegt vor dem Beginn des Zeitraums, den es beendet.',
    SUPERSEDES_MISMATCH: 'Das Feld „{field}” nennt einen Eintrag, der nicht vorhanden ist oder zu einer anderen Verpackung, einem anderen Akteur oder einem anderen Gegenstand gehört als dieser Eintrag.',
    ALREADY_SUPERSEDED: 'Dieser Eintrag wurde bereits korrigiert; der Eintrag, der ihn ersetzt hat, wird korrigiert.',
    ALREADY_RECORDED: 'Für diesen Gegenstand ist bereits ein Eintrag erfasst. Er wird korrigiert, indem er in „supersedesId” genannt wird, statt einen zweiten anzulegen.',
    REFERENCE_NOT_FOUND: 'Das Feld „{field}” nennt einen Eintrag, der nicht vorhanden ist.',
    RECORD_SHAPE_INVALID: 'Die Werte der Anfrage bilden keinen Eintrag, den dieses Register annimmt.',
    RECORD_IMMUTABLE: 'Dieser Eintrag kann weder geändert noch entfernt werden. Eine Korrektur ist ein neuer Eintrag, der den ersetzten benennt.',
  },
};

const SPECIFIC = {
  en: {
    EPR_QUANTITY_PERIOD_CROSSES_YEAR: 'Field "{field}" lies in another calendar year than the start of the period. The reports are annual, so a period lies within one calendar year.',
    EPR_QUANTITY_PERIOD_OVERLAP: 'The period overlaps a standing quantity of the same packaging and Member State. That quantity is corrected with "supersedesId"; adding another would count the same units twice.',
    EPR_MANDATE_REPRESENTATIVE_IS_PRODUCER: 'Field "{field}" names the producer itself. The authorised representative is another operator.',
    EPR_MANDATE_REPRESENTATIVE_COUNTRY_MISMATCH: 'Field "{field}" differs from the recorded country of the representative. Article 3(1), point (20) requires the representative to be established in the Member State of the mandate.',
    EPR_TRANSFER_NOTHING_STATED: 'A transfer states a registration reference, a self-certification or both; this one states neither.',
    EPR_TRANSFER_RECIPIENT_IS_PRODUCER: 'Field "{field}" names the producer itself. The recipient is another operator.',
    EPR_IMPORT_REJECTED: 'The import was rejected as a whole; no row was recorded. The rows with errors are listed with their codes.',
    EPR_IMPORT_INVALID: 'The import file is not accepted: it is not valid CSV, or its header does not match the expected columns.',
    EPR_IMPORT_TOO_LARGE: 'The import file is too large or has too many rows.',
    EPR_IMPORT_ROW_WIDTH_INVALID: 'The row has a different number of values than the header has columns.',
    EPR_YEAR_INVALID: 'Field "{field}" is not a calendar year between 2000 and 2100.',
    EPR_FORMAT_INVALID: 'The requested format is not one of csv or json.',
    EPR_PRODUCER_NOT_FOUND: 'The producer named in the request is not an operator of this tenant.',
  },
  pl: {
    EPR_QUANTITY_PERIOD_CROSSES_YEAR: 'Pole „{field}” leży w innym roku kalendarzowym niż początek okresu. Sprawozdania są roczne, więc okres mieści się w jednym roku kalendarzowym.',
    EPR_QUANTITY_PERIOD_OVERLAP: 'Okres nakłada się na obowiązującą ilość tego samego opakowania i państwa członkowskiego. Tę ilość poprawia się przez „supersedesId”; dodanie drugiej policzyłoby te same sztuki dwa razy.',
    EPR_MANDATE_REPRESENTATIVE_IS_PRODUCER: 'Pole „{field}” wskazuje samego producenta. Upoważnionym przedstawicielem jest inny podmiot.',
    EPR_MANDATE_REPRESENTATIVE_COUNTRY_MISMATCH: 'Pole „{field}” różni się od zapisanego kraju przedstawiciela. Art. 3 ust. 1 pkt 20 wymaga, by przedstawiciel miał siedzibę w państwie członkowskim pełnomocnictwa.',
    EPR_TRANSFER_NOTHING_STATED: 'Przekazanie podaje numer rejestracyjny, samocertyfikację albo jedno i drugie; to nie podaje żadnego z nich.',
    EPR_TRANSFER_RECIPIENT_IS_PRODUCER: 'Pole „{field}” wskazuje samego producenta. Odbiorcą jest inny podmiot.',
    EPR_IMPORT_REJECTED: 'Import został odrzucony w całości; żaden wiersz nie został zapisany. Wiersze z błędami są wymienione wraz z kodami.',
    EPR_IMPORT_INVALID: 'Plik importu nie został przyjęty: nie jest poprawnym CSV albo jego nagłówek nie odpowiada oczekiwanym kolumnom.',
    EPR_IMPORT_TOO_LARGE: 'Plik importu jest za duży albo ma zbyt wiele wierszy.',
    EPR_IMPORT_ROW_WIDTH_INVALID: 'Wiersz ma inną liczbę wartości niż nagłówek kolumn.',
    EPR_YEAR_INVALID: 'Pole „{field}” nie jest rokiem kalendarzowym z zakresu 2000-2100.',
    EPR_FORMAT_INVALID: 'Żądany format nie jest ani csv, ani json.',
    EPR_PRODUCER_NOT_FOUND: 'Producent wskazany w żądaniu nie jest podmiotem tego najemcy.',
  },
  de: {
    EPR_QUANTITY_PERIOD_CROSSES_YEAR: 'Das Feld „{field}” liegt in einem anderen Kalenderjahr als der Beginn des Zeitraums. Die Meldungen sind jährlich, daher liegt ein Zeitraum innerhalb eines Kalenderjahres.',
    EPR_QUANTITY_PERIOD_OVERLAP: 'Der Zeitraum überschneidet sich mit einer geltenden Menge derselben Verpackung und desselben Mitgliedstaats. Diese Menge wird mit „supersedesId” korrigiert; eine weitere würde dieselben Stücke doppelt zählen.',
    EPR_MANDATE_REPRESENTATIVE_IS_PRODUCER: 'Das Feld „{field}” nennt den Hersteller selbst. Bevollmächtigter Vertreter ist ein anderer Akteur.',
    EPR_MANDATE_REPRESENTATIVE_COUNTRY_MISMATCH: 'Das Feld „{field}” weicht vom erfassten Land des Vertreters ab. Artikel 3 Absatz 1 Nummer 20 verlangt, dass der Vertreter im Mitgliedstaat des Mandats niedergelassen ist.',
    EPR_TRANSFER_NOTHING_STATED: 'Eine Übermittlung nennt eine Registrierungsnummer, eine Selbstzertifizierung oder beides; diese nennt keines von beiden.',
    EPR_TRANSFER_RECIPIENT_IS_PRODUCER: 'Das Feld „{field}” nennt den Hersteller selbst. Empfänger ist ein anderer Akteur.',
    EPR_IMPORT_REJECTED: 'Der Import wurde insgesamt abgelehnt; keine Zeile wurde erfasst. Die fehlerhaften Zeilen sind mit ihren Codes aufgeführt.',
    EPR_IMPORT_INVALID: 'Die Importdatei wird nicht angenommen: Sie ist kein gültiges CSV, oder ihre Kopfzeile entspricht nicht den erwarteten Spalten.',
    EPR_IMPORT_TOO_LARGE: 'Die Importdatei ist zu groß oder hat zu viele Zeilen.',
    EPR_IMPORT_ROW_WIDTH_INVALID: 'Die Zeile hat eine andere Anzahl von Werten als die Kopfzeile Spalten hat.',
    EPR_YEAR_INVALID: 'Das Feld „{field}” ist kein Kalenderjahr zwischen 2000 und 2100.',
    EPR_FORMAT_INVALID: 'Das angeforderte Format ist weder csv noch json.',
    EPR_PRODUCER_NOT_FOUND: 'Der in der Anfrage genannte Hersteller ist kein Akteur dieses Mandanten.',
  },
};

function build() {
  const result = { en: {}, pl: {}, de: {} };
  for (const locale of Object.keys(result)) {
    for (const prefix of EPR_REGISTER_PREFIXES) {
      for (const [suffix, text] of Object.entries(GENERIC[locale])) result[locale][`${prefix}_${suffix}`] = text;
    }
    Object.assign(result[locale], SPECIFIC[locale]);
  }
  return result;
}

export const EPR_MESSAGES = Object.freeze(build());
export const eprMessageTemplate = (locale, code) => EPR_MESSAGES[locale]?.[code];
