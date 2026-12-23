// User-facing text of the stable error codes of the bulk import and export (`bulk-csv.mjs`, `bulk-import-service.mjs`,
// `bulk-export-service.mjs`) and of supplier access (`supplier-access-service.mjs`). The codes are never translated.
// `{field}` is filled from the English message the service raised, as in `error-messages.mjs`.
//
// Wiring: `bulk-routes.mjs` already answers a refused import in the language of the request from this table. To have the
// shared error responder do the same for these codes on every route, `error-messages.mjs` merges `BULK_MESSAGES` into its
// table. German regulatory wording is part of the product's pending human review
// (`REQUIRES HUMAN DE REGULATORY REVIEW`); these texts carry none.

export const BULK_MESSAGES = Object.freeze({
  en: {
    BULK_IMPORT_INVALID: 'The import file is not accepted: it is not valid CSV, is empty, or is not sent as text/csv in UTF-8.',
    BULK_IMPORT_TOO_LARGE: 'The import file is too large: at most 5000 rows and 2 MiB.',
    BULK_IMPORT_REJECTED: 'The import was rejected as a whole: no row was recorded. Correct the rows listed and send the file again.',
    BULK_HEADER_INVALID: 'The header row does not match the register: it names an unknown column, names a column twice, or lacks a required column.',
    BULK_CSV_SYNTAX_INVALID: 'The CSV syntax is invalid at this record (quotes, separators or line breaks).',
    BULK_ROW_WIDTH_INVALID: 'The row has a different number of values than the header has columns.',
    BULK_ROW_CONFLICT: 'The row overlaps a record that already stands.',
    BULK_PACKAGING_NOT_FOUND: 'The packaging named in this row does not exist in this tenant.',
    BULK_REFERENCE_NOT_FOUND: 'The record named in this column does not exist in this tenant.',
    BULK_IDEMPOTENCY_KEY_REQUIRED: 'An Idempotency-Key header of 1 to 128 printable characters is required to import.',
    BULK_IDEMPOTENCY_CONFLICT: 'This Idempotency-Key was already used for a different file. Use a new key for a new file.',
    BULK_FORMAT_INVALID: 'A query value is not accepted: the format must be csv or json, "limit" a whole number from 1 to 50000, "offset" a whole number from 0.',
    BULK_EXPORT_TOO_LARGE: 'The export is too large to take in one piece; request it in pages with "limit" and "offset".',
    BULK_EXPORT_BUSY: 'Too many exports are running; retry in a moment.',
    BULK_EXPORT_CLIENT_TOO_SLOW: 'The export was stopped because the client did not read it in time.',
    SUPPLIER_ACCESS_FIELD_UNKNOWN: 'Field "{field}" is not accepted by this endpoint. The role of a supplier account is fixed and cannot be chosen.',
    SUPPLIER_ACCESS_FIELD_INVALID: 'Field "{field}" has a value that is not accepted.',
    SUPPLIER_ACCESS_FIELD_REQUIRED: 'Field "{field}" is missing.',
    SUPPLIER_ACCESS_LIMIT_REACHED: 'The supplier already has the maximum number of active accounts; block one before adding another.',
  },
  pl: {
    BULK_IMPORT_INVALID: 'Plik importu nie został przyjęty: nie jest poprawnym CSV, jest pusty albo nie został wysłany jako text/csv w UTF-8.',
    BULK_IMPORT_TOO_LARGE: 'Plik importu jest za duży: najwyżej 5000 wierszy i 2 MiB.',
    BULK_IMPORT_REJECTED: 'Import odrzucono w całości: żaden wiersz nie został zapisany. Popraw wymienione wiersze i wyślij plik ponownie.',
    BULK_HEADER_INVALID: 'Wiersz nagłówka nie odpowiada rejestrowi: zawiera nieznaną kolumnę, powtarza kolumnę albo nie ma wymaganej kolumny.',
    BULK_CSV_SYNTAX_INVALID: 'Składnia CSV jest błędna w tym rekordzie (cudzysłowy, separatory lub łamanie wierszy).',
    BULK_ROW_WIDTH_INVALID: 'Wiersz ma inną liczbę wartości niż nagłówek kolumn.',
    BULK_ROW_CONFLICT: 'Wiersz nakłada się na zapis, który już obowiązuje.',
    BULK_PACKAGING_NOT_FOUND: 'Opakowanie wskazane w tym wierszu nie istnieje u tego najemcy.',
    BULK_REFERENCE_NOT_FOUND: 'Zapis wskazany w tej kolumnie nie istnieje u tego najemcy.',
    BULK_IDEMPOTENCY_KEY_REQUIRED: 'Do importu wymagany jest nagłówek Idempotency-Key z 1 do 128 znaków drukowalnych.',
    BULK_IDEMPOTENCY_CONFLICT: 'Ten Idempotency-Key był już użyty dla innego pliku. Dla nowego pliku użyj nowego klucza.',
    BULK_FORMAT_INVALID: 'Wartość w zapytaniu nie jest przyjmowana: format to csv lub json, „limit” to liczba całkowita od 1 do 50000, „offset” to liczba całkowita od 0.',
    BULK_EXPORT_TOO_LARGE: 'Eksport jest za duży, by pobrać go w jednej części; pobierz go stronami z „limit” i „offset”.',
    BULK_EXPORT_BUSY: 'Trwa zbyt wiele eksportów; spróbuj za chwilę.',
    BULK_EXPORT_CLIENT_TOO_SLOW: 'Eksport przerwano, bo klient nie odebrał danych na czas.',
    SUPPLIER_ACCESS_FIELD_UNKNOWN: 'Pole „{field}” nie jest przyjmowane przez ten punkt końcowy. Rola konta dostawcy jest stała i nie można jej wybrać.',
    SUPPLIER_ACCESS_FIELD_INVALID: 'Pole „{field}” ma wartość, która nie jest przyjmowana.',
    SUPPLIER_ACCESS_FIELD_REQUIRED: 'Brakuje pola „{field}”.',
    SUPPLIER_ACCESS_LIMIT_REACHED: 'Dostawca ma już maksymalną liczbę aktywnych kont; zablokuj jedno, zanim dodasz kolejne.',
  },
  de: {
    BULK_IMPORT_INVALID: 'Die Importdatei wird nicht angenommen: Sie ist kein gültiges CSV, leer oder nicht als text/csv in UTF-8 gesendet.',
    BULK_IMPORT_TOO_LARGE: 'Die Importdatei ist zu groß: höchstens 5000 Zeilen und 2 MiB.',
    BULK_IMPORT_REJECTED: 'Der Import wurde als Ganzes abgelehnt: Keine Zeile wurde gespeichert. Korrigieren Sie die genannten Zeilen und senden Sie die Datei erneut.',
    BULK_HEADER_INVALID: 'Die Kopfzeile passt nicht zum Register: Sie nennt eine unbekannte Spalte, nennt eine Spalte doppelt oder es fehlt eine Pflichtspalte.',
    BULK_CSV_SYNTAX_INVALID: 'Die CSV-Syntax ist in diesem Datensatz ungültig (Anführungszeichen, Trennzeichen oder Zeilenumbrüche).',
    BULK_ROW_WIDTH_INVALID: 'Die Zeile hat eine andere Anzahl von Werten als die Kopfzeile Spalten hat.',
    BULK_ROW_CONFLICT: 'Die Zeile überschneidet sich mit einem Eintrag, der bereits gilt.',
    BULK_PACKAGING_NOT_FOUND: 'Die in dieser Zeile genannte Verpackung gibt es bei diesem Mandanten nicht.',
    BULK_REFERENCE_NOT_FOUND: 'Der in dieser Spalte genannte Eintrag existiert bei diesem Mandanten nicht.',
    BULK_IDEMPOTENCY_KEY_REQUIRED: 'Für den Import ist ein Idempotency-Key-Header mit 1 bis 128 druckbaren Zeichen erforderlich.',
    BULK_IDEMPOTENCY_CONFLICT: 'Dieser Idempotency-Key wurde bereits für eine andere Datei verwendet. Verwenden Sie für eine neue Datei einen neuen Schlüssel.',
    BULK_FORMAT_INVALID: 'Ein Abfragewert wird nicht angenommen: Das Format ist csv oder json, „limit“ eine ganze Zahl von 1 bis 50000, „offset“ eine ganze Zahl ab 0.',
    BULK_EXPORT_TOO_LARGE: 'Der Export ist zu groß für einen Abruf in einem Stück; rufen Sie ihn seitenweise mit „limit“ und „offset“ ab.',
    BULK_EXPORT_BUSY: 'Es laufen zu viele Exporte; versuchen Sie es gleich erneut.',
    BULK_EXPORT_CLIENT_TOO_SLOW: 'Der Export wurde abgebrochen, weil der Client die Daten nicht rechtzeitig abgeholt hat.',
    SUPPLIER_ACCESS_FIELD_UNKNOWN: 'Das Feld „{field}“ wird von diesem Endpunkt nicht angenommen. Die Rolle eines Lieferantenkontos ist fest und nicht wählbar.',
    SUPPLIER_ACCESS_FIELD_INVALID: 'Das Feld „{field}“ hat einen Wert, der nicht angenommen wird.',
    SUPPLIER_ACCESS_FIELD_REQUIRED: 'Das Feld „{field}“ fehlt.',
    SUPPLIER_ACCESS_LIMIT_REACHED: 'Der Lieferant hat bereits die höchstzulässige Zahl aktiver Konten; sperren Sie eines, bevor Sie ein weiteres anlegen.',
  },
});

export const bulkMessageTemplate = (locale, code) => BULK_MESSAGES[locale]?.[code];
