# Release notes - 2.6.2

| | |
|---|---|
| Version | `2.6.2` |
| Licence | Apache-2.0 |
| Schema | migration `137` (no new migration) |
| API contract | `/v2` `2.1.0`, unchanged |
| Dossier schema | `2.4.0`, unchanged |
| Upgrade from | `2.6.1` and every earlier published release from `2.0.0`; `1.4.0` is accepted by the check as well |

## New

- `OPENPPWR_WEB_ANALYTICS_SITE_ID`: with your own Umami behind your proxy under `/stats/`, the public pages ask the visitor and count the
  visit only after a yes. The application, the demonstration and the other hosts are not measured. Off when unset: nothing is asked or loaded.

## Changed and fixed

- The privacy and cookie notices of openppwr.eu describe the counting. Their date is 2027-01-01.
- The headline of the home page no longer breaks before its question mark on a phone.

## Checked and not checked

- Unit tests and content gates of the web application, the website browser check, the consent flow in a clean browser, the release gates and the
  public CI. The integration suite and the end-to-end suites against a deployment were not run for this state.
- The texts of the notices and of the question have had no legal review.

## Known limits

- As in 2.6.0.
