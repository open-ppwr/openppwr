// SPDX-License-Identifier: Apache-2.0
//
// The words of the accounts screen, in English, Polish and German. One row is one string in three languages,
// `key: [en, pl, de]`. The role names and their one-line uses are the ones the sign-in panel already carries
// (`role_*`, `roleUse_*` in `i18n.js`) and are not repeated here. Nothing here states conformity with any regulation.
//
// `{name}`, `{role}`, `{date}` and `{count}` are filled by the screen from values the server returned.

const ROWS = {
  accTitle: ['Accounts', 'Konta', 'Konten'],
  accNavLabel: ['Accounts', 'Konta', 'Konten'],
  accIntro: [
    'Every person who works in this installation gets an account of their own, in one of six roles. What a person does is then recorded under their name in the audit trail, and one lost credential can be withdrawn without cutting everybody else off.',
    'Każda osoba pracująca w tej instalacji ma własne konto w jednej z sześciu ról. To, co robi, zapisuje się wtedy w śladzie audytu pod jej nazwiskiem, a jedno zgubione poświadczenie można unieważnić bez odcinania pozostałych osób.',
    'Jede Person, die in dieser Installation arbeitet, erhält ein eigenes Konto in einer von sechs Rollen. Was die Person tut, wird dann unter ihrem Namen im Audit-Protokoll festgehalten, und ein verlorenes Zugangsdatum lässt sich sperren, ohne alle anderen auszuschließen.',
  ],
  accNoRights: [
    'Accounts are managed by the tenant administrator. Your role does not include this.',
    'Kontami zarządza administrator organizacji. Twoja rola tego nie obejmuje.',
    'Konten verwaltet die Administration der Organisation. Ihre Rolle umfasst das nicht.',
  ],
  accNewTitle: ['New account', 'Nowe konto', 'Neues Konto'],
  accNewName: ['Name of the person', 'Imię i nazwisko osoby', 'Name der Person'],
  accNewRole: ['Role', 'Rola', 'Rolle'],
  accNewDays: ['Credential valid for (days)', 'Poświadczenie ważne przez (dni)', 'Zugangsdaten gültig für (Tage)'],
  accNewHelp: [
    'The account has a credential, not a password. It is shown once, right after you create the account, and cannot be shown again; if it is lost, renew the account to get a new one. Between 1 and 365 days; 90 if left empty.',
    'Konto ma poświadczenie, a nie hasło. Pokazuje się je raz, zaraz po utworzeniu konta, i nie da się go pokazać ponownie; po zgubieniu odnów konto, aby dostać nowe. Od 1 do 365 dni; 90, gdy pole jest puste.',
    'Das Konto hat ein Zugangsdatum, kein Passwort. Es wird einmal angezeigt, direkt nach dem Anlegen des Kontos, und lässt sich nicht erneut anzeigen; bei Verlust das Konto erneuern. Zwischen 1 und 365 Tagen; 90, wenn das Feld leer bleibt.',
  ],
  accCreate: ['Create account', 'Utwórz konto', 'Konto anlegen'],
  accCreating: ['Creating the account.', 'Trwa tworzenie konta.', 'Das Konto wird angelegt.'],
  accLoad: ['Load accounts', 'Wczytaj konta', 'Konten laden'],
  accReload: ['Reload accounts', 'Wczytaj konta ponownie', 'Konten neu laden'],
  accLoadMore: ['Load more accounts', 'Wczytaj kolejne konta', 'Weitere Konten laden'],
  accLoading: ['Loading the accounts.', 'Trwa wczytywanie kont.', 'Die Konten werden geladen.'],
  accEmpty: ['No accounts loaded yet.', 'Nie wczytano jeszcze kont.', 'Noch keine Konten geladen.'],
  accColName: ['Name', 'Nazwa', 'Name'],
  accColRole: ['Role', 'Rola', 'Rolle'],
  accColStatus: ['State', 'Stan', 'Status'],
  accColExpires: ['Credential valid until', 'Poświadczenie ważne do', 'Zugangsdaten gültig bis'],
  accColCreated: ['Created', 'Utworzone', 'Angelegt'],
  accColActions: ['Actions', 'Działania', 'Aktionen'],
  accStatusActive: ['Active', 'Aktywne', 'Aktiv'],
  accStatusBlocked: ['Blocked', 'Zablokowane', 'Gesperrt'],
  accStatusExpired: ['Credential expired', 'Poświadczenie wygasło', 'Zugangsdaten abgelaufen'],
  accYou: ['you', 'Ty', 'Sie'],
  accBlock: ['Block', 'Zablokuj', 'Sperren'],
  accRenew: ['Renew credential', 'Odnów poświadczenie', 'Zugangsdaten erneuern'],
  accBlockConfirm: [
    'Block the account of {name}? The person is signed out at once and cannot sign in until the account is renewed.',
    'Zablokować konto osoby {name}? Osoba zostanie od razu wylogowana i nie zaloguje się, dopóki konto nie zostanie odnowione.',
    'Das Konto von {name} sperren? Die Person wird sofort abgemeldet und kann sich erst nach einer Erneuerung des Kontos wieder anmelden.',
  ],
  accBlockOwnConfirm: [
    'This is your own account. Blocking it ends your session here and you will need a new credential from another administrator. Block it anyway?',
    'To jest Twoje własne konto. Zablokowanie kończy Twoją sesję tutaj, a nowe poświadczenie musisz dostać od innego administratora. Zablokować mimo to?',
    'Das ist Ihr eigenes Konto. Das Sperren beendet Ihre Sitzung hier, und Sie brauchen neue Zugangsdaten von einer anderen Administration. Trotzdem sperren?',
  ],
  accRenewConfirm: [
    'Replace the credential of {name}? The old credential stops working at once and the person is signed out.',
    'Wymienić poświadczenie osoby {name}? Stare poświadczenie przestanie działać od razu, a osoba zostanie wylogowana.',
    'Die Zugangsdaten von {name} ersetzen? Die alten Zugangsdaten funktionieren sofort nicht mehr, und die Person wird abgemeldet.',
  ],
  accBlockedResult: [
    'The account of {name} is blocked. Sessions ended: {count}.',
    'Konto osoby {name} jest zablokowane. Zakończone sesje: {count}.',
    'Das Konto von {name} ist gesperrt. Beendete Sitzungen: {count}.',
  ],
  accAlreadyBlocked: [
    'The account of {name} was already blocked; nothing changed.',
    'Konto osoby {name} było już zablokowane; nic się nie zmieniło.',
    'Das Konto von {name} war bereits gesperrt; es hat sich nichts geändert.',
  ],
  accIssuedTitle: ['Credential for {name}', 'Poświadczenie dla osoby {name}', 'Zugangsdaten für {name}'],
  accIssuedCreated: ['The account was created.', 'Konto zostało utworzone.', 'Das Konto wurde angelegt.'],
  accIssuedRenewed: ['The credential was replaced.', 'Poświadczenie zostało wymienione.', 'Die Zugangsdaten wurden ersetzt.'],
  accIssuedRenewedBlocked: [
    'The credential was replaced and the account is switched on again.',
    'Poświadczenie zostało wymienione, a konto jest znowu włączone.',
    'Die Zugangsdaten wurden ersetzt, und das Konto ist wieder aktiv.',
  ],
  accIssuedOnce: [
    'This credential is shown once and cannot be shown again. Copy it now and pass it to the person over a channel you trust. Anyone who holds it can act as that person.',
    'To poświadczenie pokazuje się raz i nie da się go pokazać ponownie. Skopiuj je teraz i przekaż osobie zaufanym kanałem. Kto je ma, może działać jako ta osoba.',
    'Diese Zugangsdaten werden einmal angezeigt und lassen sich nicht erneut anzeigen. Jetzt kopieren und der Person über einen vertrauenswürdigen Kanal übergeben. Wer sie besitzt, kann als diese Person handeln.',
  ],
  accIssuedHow: [
    'The person signs in by pasting it into the field under',
    'Osoba loguje się, wklejając je w polu pod pozycją',
    'Die Person meldet sich an, indem sie es in das Feld unter',
  ],
  accIssuedHowEnd: ['on the sign-in panel.', 'w panelu logowania.', 'im Anmeldebereich einträgt.'],
  accIssuedExpires: ['Valid until {date} (UTC).', 'Ważne do {date} (UTC).', 'Gültig bis {date} (UTC).'],
  accIssuedRole: ['Role: {role}.', 'Rola: {role}.', 'Rolle: {role}.'],
  accCopy: ['Copy credential', 'Skopiuj poświadczenie', 'Zugangsdaten kopieren'],
  accCopied: ['Copied.', 'Skopiowano.', 'Kopiert.'],
  accCopyFailed: ['Copying was not possible; select the text and copy it by hand.', 'Kopiowanie się nie udało; zaznacz tekst i skopiuj go ręcznie.', 'Kopieren war nicht möglich; den Text markieren und von Hand kopieren.'],
  accIssuedDone: ['I have copied it, hide it', 'Skopiowałem, ukryj je', 'Ich habe es kopiert, ausblenden'],
  accFailed: [
    'The request failed. Try again in a moment.',
    'Żądanie się nie powiodło. Spróbuj za chwilę.',
    'Die Anfrage ist fehlgeschlagen. Versuchen Sie es gleich erneut.',
  ],
  accNotFound: [
    'The server does not offer this. Either the account does not exist, or this installation was set up without named accounts (the database credential for them is not configured), or your role does not allow it.',
    'Serwer tego nie oferuje. Albo konto nie istnieje, albo instalację skonfigurowano bez kont imiennych (brak poświadczenia bazy dla nich), albo Twoja rola tego nie dopuszcza.',
    'Der Server bietet das nicht an. Entweder gibt es das Konto nicht, oder die Installation wurde ohne persönliche Konten eingerichtet (die Datenbank-Zugangsdaten dafür fehlen), oder Ihre Rolle erlaubt es nicht.',
  ],
  accLimit: [
    'The installation already holds the most active accounts it allows (500). Block an account that is no longer needed first.',
    'Instalacja ma już największą dozwoloną liczbę aktywnych kont (500). Najpierw zablokuj konto, które nie jest już potrzebne.',
    'Die Installation hat bereits die höchstzulässige Zahl aktiver Konten (500). Sperren Sie zuerst ein nicht mehr benötigtes Konto.',
  ],
  accLastAdmin: [
    'The last tenant administrator cannot be blocked. Create another administrator first.',
    'Ostatniego administratora organizacji nie można zablokować. Najpierw utwórz innego administratora.',
    'Die letzte Administration der Organisation kann nicht gesperrt werden. Legen Sie zuerst eine weitere an.',
  ],
  accRate: [
    'Too many account changes in a short time. Wait a while and try again.',
    'Zbyt wiele zmian kont w krótkim czasie. Poczekaj chwilę i spróbuj ponownie.',
    'Zu viele Kontoänderungen in kurzer Zeit. Warten Sie etwas und versuchen Sie es erneut.',
  ],
  accInvalid: ['A value of the request is not accepted.', 'Wartość w żądaniu nie jest przyjmowana.', 'Ein Wert der Anfrage wird nicht angenommen.'],
  accInvalidName: [
    'Enter the name of the person: 1 to 120 characters, without control characters.',
    'Wpisz imię i nazwisko osoby: od 1 do 120 znaków, bez znaków sterujących.',
    'Geben Sie den Namen der Person ein: 1 bis 120 Zeichen, ohne Steuerzeichen.',
  ],
  accInvalidRole: ['Choose one of the six roles.', 'Wybierz jedną z sześciu ról.', 'Wählen Sie eine der sechs Rollen.'],
  accInvalidDays: [
    'Enter a whole number of days between 1 and 365, or leave the field empty for 90.',
    'Wpisz całkowitą liczbę dni od 1 do 365 albo zostaw pole puste (90).',
    'Geben Sie eine ganze Zahl von Tagen zwischen 1 und 365 ein oder lassen Sie das Feld für 90 leer.',
  ],
};

const INDEX = { en: 0, pl: 1, de: 2 };

export const accountsCopy = Object.fromEntries(
  Object.keys(INDEX).map((locale) => [
    locale,
    Object.fromEntries(Object.entries(ROWS).map(([key, texts]) => [key, texts[INDEX[locale]]])),
  ]),
);

export const accountsCopyKeys = Object.freeze(Object.keys(ROWS));

// The one place the placeholders are filled, so a name returned by the server is never read as markup or as another placeholder.
export function fill(text, values) {
  return String(text).replace(/\{(name|role|date|count)\}/gu, (_match, key) => String(values[key] ?? ''));
}
