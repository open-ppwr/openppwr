// SPDX-License-Identifier: Apache-2.0
//
// The words of the refusals every `/v2` route can give, in English, Polish and German. The codes are never translated.
// `{field}` is filled from the English message the route raised (the name of the query parameter).

export const V2_MESSAGES = Object.freeze({
  en: Object.freeze({
    CURSOR_INVALID: 'The cursor is not valid. Pass back exactly the nextCursor of the previous page.',
    QUERY_PARAMETER_UNKNOWN: 'Query parameter "{field}" is not accepted by this endpoint.',
    REVIEW_FREEZE_RUN_NOT_CANCELLABLE: 'The review freeze has already started or ended; only a queued one can be cancelled.',
  }),
  pl: Object.freeze({
    CURSOR_INVALID: 'Kursor jest nieprawidłowy. Przekaż dokładnie nextCursor poprzedniej strony.',
    QUERY_PARAMETER_UNKNOWN: 'Parametr zapytania „{field}” nie jest przyjmowany przez ten punkt końcowy.',
    REVIEW_FREEZE_RUN_NOT_CANCELLABLE: 'Zamrożenie przeglądu już się rozpoczęło lub zakończyło; anulować można tylko to, które czeka w kolejce.',
  }),
  de: Object.freeze({
    CURSOR_INVALID: 'Der Cursor ist ungültig. Übergeben Sie genau den nextCursor der vorherigen Seite.',
    QUERY_PARAMETER_UNKNOWN: 'Der Abfrageparameter „{field}” wird von diesem Endpunkt nicht angenommen.',
    REVIEW_FREEZE_RUN_NOT_CANCELLABLE: 'Das Einfrieren der Prüfung hat bereits begonnen oder ist beendet; nur ein wartendes kann abgebrochen werden.',
  }),
});
