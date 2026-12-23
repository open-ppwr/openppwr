// Texts of the master data update, EN / PL / DE. A code is stable and is what a program reads; the text is for a person.
// German legal wording is not asserted here: these are interface messages, and the product's German regulatory content keeps
// its own review marker elsewhere.

const MESSAGES = Object.freeze({
  en: Object.freeze({
    MASTER_DATA_VALIDATION_FAILED: 'The data is not valid; nothing was written. Each problem names the file, the row and the column.',
    MASTER_DATA_DECISION_REQUIRED: 'A decision on whether conformity could be affected (Article 15(4)) is needed for every changed packaging; nothing was written.',
    MASTER_DATA_DECISION_INVALID: 'A decision is not valid.',
    MASTER_DATA_PAYLOAD_INVALID: 'The payload is not valid.',
    MASTER_DATA_PAYLOAD_EMPTY: 'The payload carries no record.',
    MASTER_DATA_TOO_MANY_ROWS: 'The payload has too many rows.',
    MASTER_DATA_FILES_INVALID: 'The files are not valid.',
    MASTER_DATA_REQUEST_INVALID: 'The request is not valid.',
    MASTER_DATA_BOM_VERSION_EXISTS: 'This bill of materials version already exists with other lines; give the changed bill a higher version.',
    MASTER_DATA_BOM_VERSION_NOT_NEWER: 'The version of the bill of materials must be higher than the latest approved version.',
    MASTER_DATA_BOM_ID_EXISTS: 'A bill of materials with this identifier already exists.',
    MASTER_DATA_CSV_NUMBER_INVALID: 'The value is not a plain decimal number.',
    MASTER_DATA_CSV_BOOLEAN_INVALID: 'The value must be true or false.',
    MASTER_DATA_CSV_PAIR_INCOMPLETE: 'A value and its unit are stated together or not at all.',
    MASTER_DATA_CSV_COMPOSITION_INVALID: 'The composition is a list of child:quantity pairs separated by a vertical bar.',
    MASTER_DATA_CSV_DUPLICATE_ID: 'The identifier is stated twice in this file.',
    MASTER_DATA_CSV_BOM_INCONSISTENT: 'The lines of one packaging name more than one bill of materials identifier or version.',
    IMPORT_MODE_INVALID: 'The import mode is not valid.',
    IMPORT_CSV_SYNTAX_INVALID: 'The CSV syntax is invalid.',
  }),
  pl: Object.freeze({
    MASTER_DATA_VALIDATION_FAILED: 'Dane są niepoprawne; nic nie zapisano. Każdy problem wskazuje plik, wiersz i kolumnę.',
    MASTER_DATA_DECISION_REQUIRED: 'Dla każdego zmienionego opakowania potrzebna jest decyzja, czy zmiana mogła wpłynąć na spełnianie wymogów (art. 15 ust. 4); nic nie zapisano.',
    MASTER_DATA_DECISION_INVALID: 'Decyzja jest niepoprawna.',
    MASTER_DATA_PAYLOAD_INVALID: 'Dane żądania są niepoprawne.',
    MASTER_DATA_PAYLOAD_EMPTY: 'Żądanie nie zawiera żadnego rekordu.',
    MASTER_DATA_TOO_MANY_ROWS: 'Żądanie zawiera zbyt wiele wierszy.',
    MASTER_DATA_FILES_INVALID: 'Pliki są niepoprawne.',
    MASTER_DATA_REQUEST_INVALID: 'Żądanie jest niepoprawne.',
    MASTER_DATA_BOM_VERSION_EXISTS: 'Ta wersja BOM już istnieje z innymi liniami; zmieniony BOM musi mieć wyższą wersję.',
    MASTER_DATA_BOM_VERSION_NOT_NEWER: 'Wersja BOM musi być wyższa niż ostatnia zatwierdzona wersja.',
    MASTER_DATA_BOM_ID_EXISTS: 'BOM o tym identyfikatorze już istnieje.',
    MASTER_DATA_CSV_NUMBER_INVALID: 'Wartość nie jest zwykłą liczbą dziesiętną.',
    MASTER_DATA_CSV_BOOLEAN_INVALID: 'Wartość musi być równa true albo false.',
    MASTER_DATA_CSV_PAIR_INCOMPLETE: 'Wartość i jednostkę podaje się razem albo wcale.',
    MASTER_DATA_CSV_COMPOSITION_INVALID: 'Skład to lista par podrzędne:ilość rozdzielonych pionową kreską.',
    MASTER_DATA_CSV_DUPLICATE_ID: 'Identyfikator występuje w pliku dwa razy.',
    MASTER_DATA_CSV_BOM_INCONSISTENT: 'Linie jednego opakowania wskazują więcej niż jeden identyfikator lub wersję BOM.',
    IMPORT_MODE_INVALID: 'Tryb importu jest niepoprawny.',
    IMPORT_CSV_SYNTAX_INVALID: 'Składnia CSV jest niepoprawna.',
  }),
  de: Object.freeze({
    MASTER_DATA_VALIDATION_FAILED: 'Die Daten sind ungültig; es wurde nichts gespeichert. Jedes Problem nennt Datei, Zeile und Spalte.',
    MASTER_DATA_DECISION_REQUIRED: 'Für jede geänderte Verpackung wird eine Entscheidung benötigt, ob die Konformität beeinträchtigt sein könnte (Art. 15 Abs. 4); es wurde nichts gespeichert.',
    MASTER_DATA_DECISION_INVALID: 'Eine Entscheidung ist ungültig.',
    MASTER_DATA_PAYLOAD_INVALID: 'Die Anfragedaten sind ungültig.',
    MASTER_DATA_PAYLOAD_EMPTY: 'Die Anfrage enthält keinen Datensatz.',
    MASTER_DATA_TOO_MANY_ROWS: 'Die Anfrage enthält zu viele Zeilen.',
    MASTER_DATA_FILES_INVALID: 'Die Dateien sind ungültig.',
    MASTER_DATA_REQUEST_INVALID: 'Die Anfrage ist ungültig.',
    MASTER_DATA_BOM_VERSION_EXISTS: 'Diese Stücklistenversion existiert bereits mit anderen Positionen; die geänderte Stückliste braucht eine höhere Version.',
    MASTER_DATA_BOM_VERSION_NOT_NEWER: 'Die Version der Stückliste muss höher sein als die letzte freigegebene Version.',
    MASTER_DATA_BOM_ID_EXISTS: 'Eine Stückliste mit dieser Kennung existiert bereits.',
    MASTER_DATA_CSV_NUMBER_INVALID: 'Der Wert ist keine einfache Dezimalzahl.',
    MASTER_DATA_CSV_BOOLEAN_INVALID: 'Der Wert muss true oder false sein.',
    MASTER_DATA_CSV_PAIR_INCOMPLETE: 'Wert und Einheit werden zusammen oder gar nicht angegeben.',
    MASTER_DATA_CSV_COMPOSITION_INVALID: 'Die Zusammensetzung ist eine Liste von Paaren untergeordnet:Menge, getrennt durch einen senkrechten Strich.',
    MASTER_DATA_CSV_DUPLICATE_ID: 'Die Kennung kommt in dieser Datei zweimal vor.',
    MASTER_DATA_CSV_BOM_INCONSISTENT: 'Die Positionen einer Verpackung nennen mehr als eine Stücklistenkennung oder -version.',
    IMPORT_MODE_INVALID: 'Der Importmodus ist ungültig.',
    IMPORT_CSV_SYNTAX_INVALID: 'Die CSV-Syntax ist ungültig.',
  }),
});

export function masterDataMessage(locale, code, fallback) {
  return MESSAGES[locale]?.[code] ?? MESSAGES.en[code] ?? fallback;
}

export function masterDataMessageCodes() {
  return Object.keys(MESSAGES.en);
}

export function masterDataMessageLocales() {
  return Object.keys(MESSAGES);
}
