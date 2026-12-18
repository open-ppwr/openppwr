// Which request paths can be a client route, and which cannot.
//
// Extracted from `server.mjs` rather than exported from it: importing that module starts a listener, so a
// test that imported it to reach one function would hang instead of finishing — the same "importing
// someone else's script runs it" trap this project has already been bitten by once.
//
// The rule exists because every unknown path used to fall through to `index.html` with 200. A penetration
// test against the deployment on 2026-08-29 recorded `/.env`, `/.git/config`, `/admin` and `/metrics` all
// answering 200 with the same 924 bytes, and the follow-up run had to hash the bodies to establish that
// all four were the document shell and nothing had leaked. Nothing had — but a server whose answer to
// `/.git/config` is indistinguishable from a leak except by checksum is a poor property to ship, and it
// teaches every future reader of a scan report to skip the line.
//
// Two shapes are refused, and only two, because a client route in this application is always an
// extension-less path:
//   * any segment beginning with a dot — `.env`, `.git/config`, `.htaccess`, `.aws/credentials`;
//   * any path whose last segment carries a file extension and resolved to no file — `/backup.sql`.
// Everything else still receives the shell, so deep links into the client keep working.
export function notAClientRoute(relative) {
  if (!relative) return false;
  const segments = String(relative).split('/').filter(Boolean);
  if (segments.some((segment) => segment.startsWith('.'))) return true;
  const last = segments.at(-1) || '';
  const dot = last.lastIndexOf('.');
  return dot > 0 && dot < last.length - 1;
}
