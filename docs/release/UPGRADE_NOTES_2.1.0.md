# Upgrade notes - 2.1.0

For an operator of a self-hosted deployment. Read `RELEASE_NOTES_2.1.0.md` first.

## The short version

- The path is 2.0.0 to 2.1.0 in one step. An installation at 1.4.0 passes the check as well and receives the changes of 2.0.0 and 2.1.0 together; read `UPGRADE_NOTES_2.0.0.md` for those. Neither path was rehearsed on an installation for 2.1.0.
- The schema moves from `119` to `129`. The migrations add tables, a column and database functions and delete no data.
- No new password and no new service.
- The `/v2` contract moves from `2.0.0` to `2.1.0`. It only adds: a client of `2.0.0` needs no change.
- After the upgrade: load the K1 rule package in format 2 of this release and run an assessment.
- Undo is `openppwr-installer rollback`: it restores the backup the upgrade took. There are no down-migrations.

## Steps

Work from the release tree of 2.1.0, not from the installed copy of the installer.

```sh
cd openppwr-2.1.0
sudo ./scripts/installer/openppwr-installer upgrade-check IMAGE
sudo ./scripts/installer/openppwr-installer upgrade IMAGE
```

From 2.0.0 the check reads B1 to B6; B7 and the notices I1 to I6 describe the change from 1.4.0 and are not asked. An installation between two releases, or one that already holds a
migration of 2.1.0, is refused.

`upgrade` replaces `docker-compose.yml`. If you wrote TLS settings into that file by hand, the upgrade refuses (exit code 99) and names them: move them to the overlay, see
the comments of `deploy/community/docker-compose.internal-tls.yml`.

## What answers differently

- **Claims recorded before 2.1.0 name no property.** The new rule of Article 14(a) answers UNKNOWN for them until each is corrected with `regulatedProperty`.
- **Article 39(2).** A recorded statement "yes" without recorded languages gives UNKNOWN where the earlier version gave PASS.
- **Article 15(8).** A failing result about a market or about a plant and year now calls for a corrective measure for the packaging. Expect new open results where such a FAIL exists.
- **Article 6(10).** A notification of innovative packaging without a recorded decision answers UNKNOWN from 1 January 2030.
- Rule versions released by 1.2.0 to 2.0.0 are not changed; the differences above come with the new versions in the package of format 2.

## After the upgrade

1. `GET /v2/version` reports `2.1.0` and migration level `129`.
2. `GET /v2/audit/verify` passes.
3. Every service is healthy (`openppwr-installer status`).
4. Load `docs/examples/ppwr-k1-rule-package-2.json` with `POST /v2/rule-packages` and start an assessment run.
