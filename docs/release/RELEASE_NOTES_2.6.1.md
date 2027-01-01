# Release notes - 2.6.1

| | |
|---|---|
| Version | `2.6.1` |
| Licence | Apache-2.0 |
| Schema | migration `137` (no new migration) |
| API contract | `/v2` `2.1.0`, unchanged |
| Dossier schema | `2.4.0`, unchanged |
| Upgrade from | `2.6.0` and every earlier published release from `2.0.0`; `1.4.0` is accepted by the check as well |

## Changed

- The home page of the site speaks about the task of the buyer: what is there, what is missing and who has to provide it. It offers a contact
  about setup and an example on fictional data. The ten steps of the reference process stay on the Product and Community pages.

## Checked and not checked

- Unit tests and content gates of the web application, the release gates and the public CI. The integration suite was not run again: no code of
  the API, the worker or the database changed, except the list of releases the upgrade check accepts.
- The end-to-end suites against a deployment were not run for this state.
- The German and Polish words of the home page have not been reviewed by a second person.

## Known limits

- As in 2.6.0.
